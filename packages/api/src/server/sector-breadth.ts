import { createHash } from "node:crypto";
import type {
  SectorBreadthCountRecord,
  SectorBreadthMemberDayRecord,
  SectorBreadthMemberRecord,
  SectorBreadthRepository,
  SectorBreadthStatusRecord,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";
import { z } from "zod";

import { appContract } from "../contract.ts";
import {
  SECTOR_BREADTH_CALENDAR_SESSIONS,
  SECTOR_BREADTH_MAX_FAILURES,
  type SectorBreadthCalendar,
  type SectorBreadthCollectOutput,
} from "../contracts/sector-breadth.ts";
import { SECTOR_ROTATION_SECTORS } from "../contracts/sector-rotation.ts";
import {
  calendarSessions,
  cellOf,
  checkMembership,
  freshnessOf,
  memberDays,
  membershipSha256Input,
  parseSp500Wikitext,
  targetSession,
} from "../sector-breadth.ts";
import { newYorkClock } from "../signal-alerts.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusFetch } from "./deploy-status.ts";
import { requireOperator } from "./operator-access.ts";
import { researchUserAgent } from "./research-contact.ts";
import { fetchBoundedJson, type ResearchLensError } from "./research-lenses.ts";
import { fetchDailyBars } from "./yahoo-daily-closes.ts";

// Sector breadth procedures (sectorBreadth.*). Operator-only. collect (scheduler, operator agent
// write key) refreshes the S&P 500 member list from Wikipedia at most once a New York day behind
// gates, then reads six months of Yahoo daily closes for each member without a row for the target
// session and stores insert-once rows (close, 20-day average, above). calendar counts the stored
// rows per sector and session over the members that were on the list that session. Research only:
// a cell describes past closes; no order path.
// See: docs/vertex-rebuild/designs/sector-breadth-heat-calendar/design.md.

const api = implement(appContract).$context<ApiContext>();

const WIKIPEDIA_URL =
  "https://en.wikipedia.org/w/api.php?action=parse&page=List_of_S%26P_500_companies&prop=wikitext%7Crevid&section=1&format=json&formatversion=2";
const WIKIPEDIA_MAX_BYTES = 4 * 1024 * 1024;
const WIKIPEDIA_TIMEOUT_MS = 10_000;
const FETCH_RANGE = "6mo";
const FETCH_CONCURRENCY = 4;
/** No Yahoo request starts later than this before the budget ends (the request timeout is 10 s). */
const BUDGET_MARGIN_MS = 15_000;
/** Consecutive timeouts or 5xx answers that stop the run like a throttle answer. */
const MAX_FAILURES_IN_ROW = 3;
/** Finished members between two row inserts. */
const INSERT_EVERY_MEMBERS = 20;

const WikipediaParseSchema = z.object({
  parse: z.object({
    revid: z.number().int().positive(),
    wikitext: z.string(),
  }),
});

export type SectorBreadthOptions = Readonly<{
  /** Wikipedia and Yahoo fetch. */
  fetch?: DeployStatusFetch;
  now?: () => Date;
}>;

let options: SectorBreadthOptions = {};

/** Replaces the fetch and clock seams. */
export const setSectorBreadthOptionsForTesting = (
  next: SectorBreadthOptions
): void => {
  options = next;
};

const clock = (): Date => (options.now ?? (() => new Date()))();
const fetchSeam = () =>
  options.fetch === undefined ? {} : { fetch: options.fetch };

type Failures = Readonly<{
  FORBIDDEN: (options?: { message?: string }) => Error;
  NOT_FOUND: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
  UNAVAILABLE: (options?: { message?: string }) => Error;
}>;

const repositoryFor = (
  context: ApiContext,
  failures: Failures
): SectorBreadthRepository => {
  const repository = context.repositories.sectorBreadth;
  if (repository === undefined)
    throw failures.STORAGE_ERROR({
      message:
        "Sector breadth storage is not configured on this server; ask the operator",
    });
  return repository;
};

type MembershipOutcome = SectorBreadthCollectOutput["membership"];

/** Read the list when no list is stored, the last read failed, or the last check was on an earlier day. */
const membershipDue = (
  status: SectorBreadthStatusRecord | null,
  today: string,
  override: boolean
): boolean =>
  override ||
  status === null ||
  status.revisionId === null ||
  status.lastAttemptStatus === "failed" ||
  status.lastAttemptAt === null ||
  newYorkClock(status.lastAttemptAt).day < today;

const refreshMembership = async (
  repository: SectorBreadthRepository,
  status: SectorBreadthStatusRecord | null,
  members: readonly SectorBreadthMemberRecord[],
  now: Date,
  override: Readonly<{ revisionId: number }> | undefined
): Promise<MembershipOutcome> => {
  const today = newYorkClock(now).day;
  const active = members.filter((member) => member.active);
  if (!membershipDue(status, today, override !== undefined))
    return { memberCount: active.length, reason: null, status: "kept" };
  const refuse = async (
    kind: "rejected" | "failed",
    reason: string
  ): Promise<MembershipOutcome> => {
    // The response field holds at most 300 characters, like the stored copy.
    const short = reason.slice(0, 300);
    await repository.recordMembershipAttempt({
      at: now,
      reason: short,
      status: kind,
    });
    return { memberCount: active.length, reason: short, status: kind };
  };
  let raw: unknown;
  try {
    raw = await fetchBoundedJson(
      {
        headers: { "user-agent": researchUserAgent("sector-breadth") },
        label: "Wikipedia S&P 500 list",
        maxBytes: WIKIPEDIA_MAX_BYTES,
        url: WIKIPEDIA_URL,
      },
      { ...fetchSeam(), timeoutMs: WIKIPEDIA_TIMEOUT_MS }
    );
  } catch (error) {
    // fetchBoundedJson reports every failure as a ResearchLensError without the URL.
    return await refuse("failed", (error as ResearchLensError).message);
  }
  const document = WikipediaParseSchema.safeParse(raw);
  if (!document.success)
    return await refuse("failed", "Wikipedia returned an unexpected document");
  const parsed = parseSp500Wikitext(document.data.parse.wikitext);
  if (!parsed.ok) return await refuse("rejected", parsed.reason);
  const revisionId = document.data.parse.revid;
  const checked = checkMembership(parsed.rows, active, {
    skipChangeBudget: override?.revisionId === revisionId,
  });
  if (!checked.ok) return await refuse("rejected", checked.reason);
  await repository.acceptMembership({
    at: now,
    day: today,
    revisionId,
    rows: parsed.rows,
    sha256: createHash("sha256")
      .update(membershipSha256Input(parsed.rows), "utf8")
      .digest("hex"),
  });
  return {
    memberCount: parsed.rows.length,
    reason: null,
    status: "accepted",
  };
};

interface FetchTally {
  requested: number;
  fetched: number;
  failed: number;
  timeouts: number;
  throttled: boolean;
  failuresInRow: number;
  failures: { symbol: string; reason: string }[];
}

/** oldest: the oldest calendar column; older rows are never shown, so they are not built. */
type MemberWindow = Readonly<{
  launchSession: string;
  oldest: string;
  target: string;
}>;

/** Counts one failed member and trips the breaker on a throttle answer or 3 outages in a row. */
const recordFailure = (
  tally: FetchTally,
  symbol: string,
  failure: Readonly<{ reason: string; kind: string }>
): void => {
  tally.failed += 1;
  if (tally.failures.length < SECTOR_BREADTH_MAX_FAILURES)
    tally.failures.push({ reason: failure.reason.slice(0, 300), symbol });
  if (failure.kind === "timeout") tally.timeouts += 1;
  const outage = failure.kind === "timeout" || failure.kind === "server-error";
  tally.failuresInRow = outage ? tally.failuresInRow + 1 : 0;
  if (failure.kind === "throttle" || tally.failuresInRow >= MAX_FAILURES_IN_ROW)
    tally.throttled = true;
};

/**
 * Reads one member and returns its rows: sessions from the later of its first day on the list and
 * the oldest calendar column (the oldest column for a member of the first accepted list) to the target. Null when the read failed (counted in `tally`).
 */
const readMember = async (
  member: SectorBreadthMemberRecord,
  window: MemberWindow,
  tally: FetchTally
): Promise<SectorBreadthMemberDayRecord[] | null> => {
  tally.requested += 1;
  const result = await fetchDailyBars(member.symbol, FETCH_RANGE, {
    ...fetchSeam(),
    fillFromQuote: false,
    userAgent: researchUserAgent("sector-breadth"),
  });
  if (!result.ok) {
    recordFailure(tally, member.symbol, result);
    return null;
  }
  tally.fetched += 1;
  tally.failuresInRow = 0;
  const fetchedAt = clock();
  return memberDays(result.bars.closes, {
    from:
      member.firstSeenOn === window.launchSession ||
      member.firstSeenOn < window.oldest
        ? window.oldest
        : member.firstSeenOn,
    to: window.target,
  }).map((day) => ({
    ...day,
    basis: result.bars.basis,
    fetchedAt,
    sector: member.sector,
    symbol: member.symbol,
  }));
};

/**
 * Reads the due members, `FETCH_CONCURRENCY` at a time, until the budget's last start time, the
 * breaker or the end of the list; stores the rows in batches as members finish.
 */
const fetchMembers = async (
  repository: SectorBreadthRepository,
  due: readonly SectorBreadthMemberRecord[],
  window: MemberWindow,
  lastStartAt: number,
  signal?: AbortSignal | undefined
): Promise<FetchTally & { rowsInserted: number }> => {
  const tally: FetchTally = {
    failed: 0,
    failures: [],
    failuresInRow: 0,
    fetched: 0,
    requested: 0,
    throttled: false,
    timeouts: 0,
  };
  let rowsInserted = 0;
  let pending: SectorBreadthMemberDayRecord[] = [];
  let pendingMembers = 0;
  const flush = async () => {
    const rows = pending;
    pending = [];
    pendingMembers = 0;
    rowsInserted += await repository.insertMemberDays(rows);
  };
  let next = 0;
  // A failed insert stops the other workers too, so none keeps reading after the call failed.
  let stopped = false;
  const step = async (): Promise<void> => {
    const member = due[next] as SectorBreadthMemberRecord;
    next += 1;
    const rows = await readMember(member, window, tally);
    if (rows === null) return;
    pending.push(...rows);
    pendingMembers += 1;
    if (pendingMembers >= INSERT_EVERY_MEMBERS) await flush();
  };
  const worker = async (): Promise<void> => {
    while (
      !(stopped || signal?.aborted) &&
      next < due.length &&
      !tally.throttled &&
      clock().getTime() < lastStartAt
    ) {
      try {
        await step();
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: FETCH_CONCURRENCY }, () => worker()));
  if (signal?.aborted) {
    throw new SectorBreadthCollectError("Collection aborted");
  }
  await flush();
  return { ...tally, rowsInserted };
};

/** The 11 sectors in workspace order with one cell per session; a session without counts is a gap. */
const sectorCells = (
  counts: readonly SectorBreadthCountRecord[],
  sessions: readonly string[]
) => {
  const byKey = new Map(
    counts.map((row) => [`${row.sector} ${row.session}`, row])
  );
  return SECTOR_ROTATION_SECTORS.map((sector) => ({
    cells: sessions.map((session) => {
      const row = byKey.get(`${sector.symbol} ${session}`);
      const count = {
        above: row?.above ?? 0,
        eligible: row?.eligible ?? 0,
        members: row?.members ?? 0,
      };
      return { ...count, ...cellOf(count), session };
    }),
    name: sector.name,
    symbol: sector.symbol,
  }));
};

export class SectorBreadthCollectError extends Error {
  override readonly name = "SectorBreadthCollectError";
}

export type ExecuteSectorBreadthCollectInput = Readonly<{
  acceptMembershipChanges?: Readonly<{ revisionId: number }> | undefined;
  budgetMs: number;
  repository: SectorBreadthRepository;
  signal?: AbortSignal | undefined;
}>;

/** Direct-Postgres sector breadth collector service (used by background worker and legacy RPC). */
export const executeSectorBreadthCollect = async (
  input: ExecuteSectorBreadthCollectInput
): Promise<SectorBreadthCollectOutput> => {
  const now = clock();
  const lastStartAt = now.getTime() + input.budgetMs - BUDGET_MARGIN_MS;
  const membership = await refreshMembership(
    input.repository,
    await input.repository.getStatus(),
    await input.repository.listMembers(),
    now,
    input.acceptMembershipChanges
  );
  if (input.signal?.aborted) {
    throw new SectorBreadthCollectError("Collection aborted");
  }
  const status = await input.repository.getStatus();
  const launchSession = status?.launchSession ?? null;
  if (launchSession === null)
    throw new SectorBreadthCollectError(
      `No S&P 500 member list is stored and none was accepted: ${String(membership.reason)}`
    );
  const target = targetSession(now);
  const have = await input.repository.symbolsWithRow(target);
  const due = (await input.repository.listMembers()).filter(
    (member) => member.active && !have.has(member.symbol)
  );
  const tally = await fetchMembers(
    input.repository,
    due,
    {
      launchSession,
      oldest: calendarSessions(
        target,
        SECTOR_BREADTH_CALENDAR_SESSIONS
      )[0] as string,
      target,
    },
    lastStartAt,
    input.signal
  );
  const notReached = due.length - tally.requested;
  const counts = await input.repository.countCells({
    launchSession,
    sessions: [target],
  });
  const lowCoverageSectors = sectorCells(counts, [target])
    .filter((sector) => sector.cells[0]?.status !== "ok")
    .map((sector) => sector.symbol);
  const runStatus = tally.throttled
    ? "throttled"
    : notReached > 0
      ? "partial"
      : "complete";
  await input.repository.recordCollect({
    at: clock(),
    status: runStatus,
    summary: `${target}: ${tally.fetched} of ${due.length} due members read, ${tally.failed} failed, ${notReached} not reached; ${lowCoverageSectors.length} sectors under 90%`,
  });
  return {
    failed: tally.failed,
    failures: tally.failures,
    fetched: tally.fetched,
    lowCoverageSectors,
    membership,
    notReached,
    requested: tally.requested,
    rowsInserted: tally.rowsInserted,
    status: runStatus,
    targetSession: target,
    throttled: tally.throttled,
    timeouts: tally.timeouts,
  };
};

const collect = api.sectorBreadth.collect
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    // Scheduler only: one run fetches for the whole deployment.
    if (context.agentApiKeyPresented !== true)
      throw failures.FORBIDDEN({
        message: "sectorBreadth.collect needs an agent API key",
      });
    const repository = repositoryFor(context, failures);
    const leaseOwner = `web:${context.requestId}`.slice(0, 128);
    const lease =
      context.collectorJobs === undefined
        ? null
        : await context.collectorJobs.acquireDirectLease({
            collector: "sector_breadth",
            leaseOwner,
            leaseTtlMs: Math.max(60_000, input.budgetMs + 60_000),
            payload: { budgetMs: input.budgetMs },
            requestedBy:
              context.session?.user.email ?? context.principal.userId,
            trigger: "api",
          });
    if (lease !== null && !lease.acquired) {
      throw failures.UNAVAILABLE({
        message: "Sector breadth collection is already running",
      });
    }
    try {
      const output = await executeSectorBreadthCollect({
        acceptMembershipChanges: input.acceptMembershipChanges,
        budgetMs: input.budgetMs,
        repository,
      });
      if (lease !== null && context.collectorJobs !== undefined) {
        await context.collectorJobs.complete({
          jobId: lease.job.id,
          leaseOwner,
          result: {
            failed: output.failed,
            fetched: output.fetched,
            rowsInserted: output.rowsInserted,
            status: output.status,
            targetSession: output.targetSession,
          },
        });
      }
      return output;
    } catch (error) {
      if (lease !== null && context.collectorJobs !== undefined) {
        await context.collectorJobs.fail({
          error: error instanceof Error ? error.message : String(error),
          jobId: lease.job.id,
          leaseOwner,
        });
      }
      if (error instanceof SectorBreadthCollectError)
        throw failures.UNAVAILABLE({ message: error.message });
      throw error;
    }
  });

/** Reads the sector breadth calendar directly from storage; returns null when uninitialized. */
export const readSectorBreadthCalendar = async (
  repository: Pick<SectorBreadthRepository, "countCells" | "getStatus">,
  now: Date,
  sessionCount: number = SECTOR_BREADTH_CALENDAR_SESSIONS
): Promise<SectorBreadthCalendar | null> => {
  const status = await repository.getStatus();
  if (
    status === null ||
    status.launchSession === null ||
    status.revisionId === null ||
    status.acceptedAt === null
  )
    return null;
  const target = targetSession(now);
  const sessions = calendarSessions(target, sessionCount);
  const counts = await repository.countCells({
    launchSession: status.launchSession,
    sessions,
  });
  const sectors = sectorCells(counts, sessions);
  let asOf: string | null = null;
  for (let index = sessions.length - 1; index >= 0 && asOf === null; index -= 1)
    if (sectors.every((sector) => sector.cells[index]?.status === "ok"))
      asOf = sessions[index] as string;
  return {
    asOf,
    expectedSession: target,
    freshness: freshnessOf(asOf, target, now),
    lastRun:
      status.lastCollectAt === null || status.lastCollectStatus === null
        ? null
        : {
            at: status.lastCollectAt.toISOString(),
            status: status.lastCollectStatus,
            summary: status.lastCollectSummary ?? "",
          },
    launchSession: status.launchSession,
    membership: {
      acceptedAt: status.acceptedAt.toISOString(),
      lastAttempt: {
        at: (status.lastAttemptAt ?? status.acceptedAt).toISOString(),
        reason: status.lastAttemptReason,
        status: status.lastAttemptStatus ?? "accepted",
      },
      memberCount: status.memberCount ?? 0,
      revisionId: status.revisionId,
    },
    sectors,
    sessions,
  };
};

const calendar = api.sectorBreadth.calendar
  .use(requireOperator)
  .handler(async ({ context, errors }): Promise<SectorBreadthCalendar> => {
    const failures = errors as unknown as Failures;
    const result = await readSectorBreadthCalendar(
      repositoryFor(context, failures),
      clock()
    );
    if (result === null) throw failures.NOT_FOUND();
    return result;
  });

export const sectorBreadthRouter = { calendar, collect };
