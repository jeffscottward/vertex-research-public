import {
  DatabasePersistenceError,
  type FinvizAcquireResult,
  type FinvizPause,
  type FinvizProblem,
  type FinvizRepository,
  type FinvizStockSnapshotRow,
} from "@darkfactory/db/server";
import { createLogger } from "@darkfactory/observability/logger";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  FINVIZ_FRESH_HOURS,
  type FinvizStockDetail,
  FinvizStockDetailSchema,
  type FinvizStockOutput,
} from "../contracts/finviz.ts";
import { finvizTicker } from "../finviz/finviz-page.ts";
import type { ApiContext } from "./context.ts";
import {
  createFinvizPageSource,
  FINVIZ_READ_TIMEOUT_MS,
  type FinvizStockSource,
  finvizStockUrl,
} from "./finviz-source.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// finviz.stock: the Finviz detail of one symbol for research. Operator sessions and the read-only
// agent viewer only (personal-use data): guests and API keys never reach it. A stored copy under 6
// hours is returned without a request; else one read runs at a time behind the Postgres gate.
// The server never waits for the gate, because a waiting request would hold a database slot: it
// answers BUSY and the page asks again. Research only: no order path.
// See: docs/vertex-rebuild/designs/finviz-source/design.md.

const api = implement(appContract).$context<ApiContext>();

const logger = createLogger({ module: "finviz", op: "stock" });

const HOUR_MS = 3_600_000;
const FRESH_MS = FINVIZ_FRESH_HOURS * HOUR_MS;
/** No new read of a symbol for this long after its last problem. */
const PROBLEM_MS: Readonly<Record<FinvizProblem, number>> = {
  not_covered: FRESH_MS,
  unreadable: HOUR_MS,
};
const PROBLEM_TEXT: Readonly<Record<FinvizProblem, string>> = {
  not_covered: "Finviz has no page for this symbol now",
  unreadable: "The Finviz page of this symbol is not in the known form",
};
/** Reads per New York day. Page checks by an agent viewer stop earlier, so they never use up the owner's reads. */
export const FINVIZ_DAY_LIMIT = 200;
export const FINVIZ_VIEWER_DAY_LIMIT = 50;
/** Time between the end of a read and the start of the next one. */
const FINVIZ_GAP_MS = 3000;
/**
 * The lease outlasts one read with room for a slow database before and after it, so a second read
 * cannot start beside the first. It only runs out when the process stops during a read.
 */
const LEASE_MS = 3 * FINVIZ_READ_TIMEOUT_MS;

type Failure = (options?: { message?: string }) => Error;
type Failures = Readonly<{
  BUSY: Failure;
  NOT_FOUND: Failure;
  STORAGE_ERROR: Failure;
  UNAVAILABLE: Failure;
}>;

/** A stored payload of the current source in the current contract shape. */
type Stored = Readonly<{ detail: FinvizStockDetail; fetchedAt: Date }>;

const storedOf = (
  row: FinvizStockSnapshotRow | null,
  source: string
): Stored | null => {
  if (row === null || row.fetchedAt === null || row.source !== source)
    return null;
  const parsed = FinvizStockDetailSchema.safeParse(row.payload);
  return parsed.success
    ? { detail: parsed.data, fetchedAt: row.fetchedAt }
    : null;
};

const utcText = (date: Date): string =>
  `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;

const nextTry = (reason: string, until: Date): string =>
  `${reason}. Next try after ${utcText(until)}`;

const refusalText = (
  gate: Extract<FinvizAcquireResult, { status: "day_limit" | "paused" }>
): string =>
  gate.status === "paused"
    ? nextTry(gate.reason, gate.until)
    : "The daily limit of Finviz reads is reached. Next try after midnight in New York";

type Reading = Readonly<{
  repository: FinvizRepository;
  source: FinvizStockSource;
  ticker: string;
  dayLimit: number;
}>;

type Outcome =
  | Readonly<{ type: "detail"; stored: Stored }>
  | Readonly<{ type: "busy" }>
  | Readonly<{ type: "not_covered" }>
  | Readonly<{ type: "refused"; reason: string }>;

/**
 * Pauses that Postgres did not store, by source. They hold in this process, so a database failure
 * right after a refusal cannot let the next read through.
 */
const unsavedPauses = new Map<string, FinvizPause>();

/** Ends the lease and stores the pause. A failure here never replaces the result of the read. */
const endRead = async (
  repository: FinvizRepository,
  input: Parameters<FinvizRepository["release"]>[0]
): Promise<void> => {
  try {
    await repository.release(input);
  } catch (error) {
    // The lease ends by itself.
    if (input.pause !== null) unsavedPauses.set(input.source, input.pause);
    logger.error("The Finviz request gate was not updated", { error });
  }
};

/** Runs one read under the gate. The result is stored before the lease ends. */
const readNow = async ({
  repository,
  source,
  ticker,
  dayLimit,
}: Reading): Promise<Outcome> => {
  const now = new Date();
  const unsaved = unsavedPauses.get(source.id);
  if (unsaved !== undefined && unsaved.until > now)
    return { reason: nextTry(unsaved.reason, unsaved.until), type: "refused" };
  unsavedPauses.delete(source.id);
  const gate = await repository.acquire({
    dayLimit,
    leaseMs: LEASE_MS,
    now,
    source: source.id,
  });
  if (gate.status === "busy") return { type: "busy" };
  if (gate.status !== "acquired")
    return { reason: refusalText(gate), type: "refused" };
  let pause: FinvizPause | null = null;
  try {
    const result = await source.read(ticker);
    const at = new Date();
    if (result.type === "refused") {
      const until = new Date(at.getTime() + result.pauseMs);
      pause = { reason: result.reason, until };
      return { reason: nextTry(result.reason, until), type: "refused" };
    }
    if (result.type === "detail") {
      await repository.saveDetail({
        at,
        payload: result.detail,
        source: source.id,
        ticker,
      });
      return {
        stored: { detail: result.detail, fetchedAt: at },
        type: "detail",
      };
    }
    await repository.saveProblem({ at, problem: result.type, ticker });
    return problemOutcome(result.type, at);
  } finally {
    await endRead(repository, {
      lease: gate.lease,
      nextAt: new Date(Date.now() + FINVIZ_GAP_MS),
      pause,
      source: source.id,
    });
  }
};

const problemOutcome = (problem: FinvizProblem, checkedAt: Date): Outcome =>
  problem === "not_covered"
    ? { type: "not_covered" }
    : {
        reason: nextTry(
          PROBLEM_TEXT[problem],
          new Date(checkedAt.getTime() + PROBLEM_MS[problem])
        ),
        type: "refused",
      };

/** The answer that the stored row gives without a read, or null when a read is due. */
const storedOutcome = (
  row: FinvizStockSnapshotRow | null,
  stored: Stored | null,
  now: number
): Outcome | null => {
  if (row === null) return null;
  if (row.problem !== null)
    return now - row.checkedAt.getTime() < PROBLEM_MS[row.problem]
      ? problemOutcome(row.problem, row.checkedAt)
      : null;
  return stored !== null && now - stored.fetchedAt.getTime() < FRESH_MS
    ? { stored, type: "detail" }
    : null;
};

/** Reads one symbol from the stored copy or from `source`. */
const readFinvizStock = async (
  symbol: string,
  options: Readonly<{
    repository: FinvizRepository;
    source: FinvizStockSource;
    dayLimit: number;
    failures: Failures;
  }>
): Promise<FinvizStockOutput> => {
  const { repository, source, dayLimit, failures } = options;
  const ticker = finvizTicker(symbol);
  if (ticker === null) throw failures.NOT_FOUND();
  const row = await repository.find(ticker);
  const stored = storedOf(row, source.id);
  const outcome =
    storedOutcome(row, stored, Date.now()) ??
    (await readNow({ dayLimit, repository, source, ticker }));
  const output = (
    { detail, fetchedAt }: Stored,
    staleReason: string | null
  ): FinvizStockOutput => ({
    detail,
    fetchedAt: fetchedAt.toISOString(),
    sourceLabel: source.label,
    staleReason,
    symbol,
    url: finvizStockUrl(ticker),
  });
  if (outcome.type === "detail") return output(outcome.stored, null);
  if (outcome.type === "busy") throw failures.BUSY();
  if (stored !== null)
    return output(
      stored,
      outcome.type === "refused" ? outcome.reason : PROBLEM_TEXT.not_covered
    );
  throw outcome.type === "refused"
    ? failures.UNAVAILABLE({ message: outcome.reason })
    : failures.NOT_FOUND();
};

const pageSource = createFinvizPageSource();

const stock = api.finviz.stock
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = context.repositories.finviz;
    if (repository === undefined)
      throw failures.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Finviz"),
      });
    try {
      return await readFinvizStock(input.symbol, {
        dayLimit:
          context.callerIsAgentViewer === true
            ? FINVIZ_VIEWER_DAY_LIMIT
            : FINVIZ_DAY_LIMIT,
        failures,
        repository,
        source: pageSource,
      });
    } catch (error) {
      if (error instanceof DatabasePersistenceError)
        throw failures.STORAGE_ERROR();
      throw error;
    }
  });

export const finvizRouter = { stock };
