import type {
  FinvizAcquireResult,
  FinvizPause,
  FinvizProblem,
  FinvizRepository,
} from "@darkfactory/db/server";
import { createLogger } from "@darkfactory/observability/logger";
import type { z } from "zod";

import {
  FINVIZ_READ_TIMEOUT_MS,
  type FinvizReadResult,
  type FinvizSource,
} from "./finviz-source.ts";

// The one way to read a Finviz page (stock detail, list or industry table). A fresh stored copy is
// returned without a request; else one read runs at a time behind the Postgres gate. The server never
// waits for the gate, because a waiting request would hold a database slot: the answer is "busy" and
// the page asks again. Research only: no order path.
// See: docs/vertex-rebuild/designs/finviz-source/design.md.

const logger = createLogger({ module: "finviz", op: "read" });

export const HOUR_MS = 3_600_000;
/** No new read of a page for this long after its last problem. */
const PROBLEM_MS: Readonly<Record<FinvizProblem, number>> = {
  not_covered: 6 * HOUR_MS,
  unreadable: HOUR_MS,
};
/** Time between the end of a read and the start of the next one. */
const FINVIZ_GAP_MS = 3000;
/**
 * The lease outlasts one read with room for a slow database before and after it, so a second read
 * cannot start beside the first. It only runs out when the process stops during a read.
 */
const LEASE_MS = 3 * FINVIZ_READ_TIMEOUT_MS;

/** The columns that both snapshot tables have. */
type SnapshotRow = Readonly<{
  checkedAt: Date;
  fetchedAt: Date | null;
  payload: unknown;
  problem: FinvizProblem | null;
  source: string | null;
}>;

/** One Finviz page: how it is found, read and stored. */
export type FinvizDocument<T> = Readonly<{
  /** The contract shape of the payload. */
  schema: z.ZodType<T>;
  freshMs: number;
  problemText: Readonly<Record<FinvizProblem, string>>;
  find: () => Promise<SnapshotRow | null>;
  read: () => Promise<FinvizReadResult<T>>;
  save: (
    input: Readonly<{ at: Date; payload: T; source: string }>
  ) => Promise<void>;
  saveProblem: (
    input: Readonly<{ at: Date; problem: FinvizProblem }>
  ) => Promise<void>;
}>;

/** A stored payload of the current source in the current contract shape. */
type Stored<T> = Readonly<{ detail: T; fetchedAt: Date }>;

export type FinvizAnswer<T> =
  /** `staleReason`: why an old copy is given. null: the copy is fresh. */
  | Readonly<{
      type: "detail";
      detail: T;
      fetchedAt: Date;
      staleReason: string | null;
    }>
  | Readonly<{ type: "busy" }>
  /** There is no copy to show. */
  | Readonly<{ type: "not_covered"; reason: string }>
  | Readonly<{ type: "refused"; reason: string }>;

type Outcome<T> =
  | Readonly<{ type: "detail"; stored: Stored<T> }>
  | Exclude<FinvizAnswer<T>, Readonly<{ type: "detail" }>>;

const storedOf = <T>(
  row: SnapshotRow | null,
  source: string,
  schema: z.ZodType<T>
): Stored<T> | null => {
  if (row === null || row.fetchedAt === null || row.source !== source)
    return null;
  const parsed = schema.safeParse(row.payload);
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

const problemOutcome = <T>(
  document: FinvizDocument<T>,
  problem: FinvizProblem,
  checkedAt: Date
): Outcome<T> => ({
  reason: nextTry(
    document.problemText[problem],
    new Date(checkedAt.getTime() + PROBLEM_MS[problem])
  ),
  type: problem === "not_covered" ? "not_covered" : "refused",
});

type Reading<T> = Readonly<{
  /** Reads that this caller may start on one New York day. */
  dayLimit: number;
  document: FinvizDocument<T>;
  repository: FinvizRepository;
  source: Pick<FinvizSource, "id">;
}>;

/** Runs one read under the gate. The result is stored before the lease ends. */
const readNow = async <T>({
  dayLimit,
  document,
  repository,
  source,
}: Reading<T>): Promise<Outcome<T>> => {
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
    const result = await document.read();
    const at = new Date();
    if (result.type === "refused") {
      const until = new Date(at.getTime() + result.pauseMs);
      pause = { reason: result.reason, until };
      return { reason: nextTry(result.reason, until), type: "refused" };
    }
    if (result.type === "detail") {
      await document.save({ at, payload: result.detail, source: source.id });
      return {
        stored: { detail: result.detail, fetchedAt: at },
        type: "detail",
      };
    }
    await document.saveProblem({ at, problem: result.type });
    return problemOutcome(document, result.type, at);
  } finally {
    await endRead(repository, {
      lease: gate.lease,
      nextAt: new Date(Date.now() + FINVIZ_GAP_MS),
      pause,
      source: source.id,
    });
  }
};

/** The answer that the stored row gives without a read, or null when a read is due. */
const storedOutcome = <T>(
  document: FinvizDocument<T>,
  row: SnapshotRow | null,
  stored: Stored<T> | null,
  now: number
): Outcome<T> | null => {
  if (row === null) return null;
  if (row.problem !== null)
    return now - row.checkedAt.getTime() < PROBLEM_MS[row.problem]
      ? problemOutcome(document, row.problem, row.checkedAt)
      : null;
  return stored !== null && now - stored.fetchedAt.getTime() < document.freshMs
    ? { stored, type: "detail" }
    : null;
};

/** The page from its stored copy or from Finviz; an old copy with the reason when no read is possible. */
export const readFinvizDocument = async <T>(
  reading: Reading<T>
): Promise<FinvizAnswer<T>> => {
  const { document, source } = reading;
  const row = await document.find();
  const stored = storedOf(row, source.id, document.schema);
  const outcome =
    storedOutcome(document, row, stored, Date.now()) ??
    (await readNow(reading));
  if (outcome.type === "detail")
    return { ...outcome.stored, staleReason: null, type: "detail" };
  if (outcome.type === "busy" || stored === null) return outcome;
  return {
    ...stored,
    staleReason:
      outcome.type === "not_covered"
        ? document.problemText.not_covered
        : outcome.reason,
    type: "detail",
  };
};
