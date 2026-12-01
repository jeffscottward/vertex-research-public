import { oc } from "@orpc/contract";
import { z } from "zod";

import { SECTOR_ROTATION_SECTORS } from "./sector-rotation.ts";

// Sector breadth heat calendar (sectorBreadth.*): for each of the 11 GICS sectors and each of the
// newest 65 NYSE sessions, the share of the sector's S&P 500 members whose adjusted close is above
// their own 20-day average. Counts come from stored per-member rows (Yahoo closes, Wikipedia
// member list). Research only: a cell describes past closes and is never an instruction to trade.
// See docs/vertex-rebuild/sector-rotation.md (Sector breadth).

/** Columns of the calendar: the NYSE sessions that end at the target session. */
export const SECTOR_BREADTH_CALENDAR_SESSIONS = 65;

/** Eligible members a cell needs for a value: 90% of the sector's members, rounded up. */
export const sectorBreadthMinEligible = (members: number): number =>
  Math.ceil((9 * members) / 10);
/** Failed members one collect run lists by name. */
export const SECTOR_BREADTH_MAX_FAILURES = 50;
export const SECTOR_BREADTH_BUDGET_MS = {
  default: 240_000,
  max: 300_000,
  min: 30_000,
} as const;
export const SECTOR_BREADTH_CELL_STATUSES = [
  "ok",
  "low-coverage",
  "no-data",
] as const;
export const SECTOR_BREADTH_FRESHNESS = [
  "current",
  "pending",
  "stale",
] as const;
export const SECTOR_BREADTH_RUN_STATUSES = [
  "complete",
  "partial",
  "throttled",
] as const;
export const SECTOR_BREADTH_MEMBERSHIP_ATTEMPTS = [
  "accepted",
  "rejected",
  "failed",
] as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const count = z.number().int().min(0);
const text = z.string().max(300);
const sectorKey = z.enum(
  SECTOR_ROTATION_SECTORS.map((sector) => sector.symbol) as [
    (typeof SECTOR_ROTATION_SECTORS)[number]["symbol"],
    ...(typeof SECTOR_ROTATION_SECTORS)[number]["symbol"][],
  ]
);

export const SectorBreadthCellSchema = z
  .object({
    above: count,
    eligible: count,
    members: count,
    session: date,
    status: z.enum(SECTOR_BREADTH_CELL_STATUSES),
    /** Whole percent of eligible members above their 20-day average; null unless status is ok. */
    value: z.number().int().min(0).max(100).nullable(),
  })
  .refine((cell) => cell.above <= cell.eligible, {
    message: "above exceeds eligible",
  })
  .refine((cell) => cell.eligible <= cell.members, {
    message: "eligible exceeds members",
  })
  .refine((cell) => (cell.status === "ok") === (cell.value !== null), {
    message: "a value is present exactly when the status is ok",
  });

export const SectorBreadthSectorSchema = z.object({
  cells: z
    .array(SectorBreadthCellSchema)
    .length(SECTOR_BREADTH_CALENDAR_SESSIONS),
  name: z.string().max(80),
  symbol: sectorKey,
});

export const SectorBreadthCalendarInputSchema = z.object({}).strict();

export const SectorBreadthCalendarSchema = z.object({
  /** Newest session of the window whose 11 cells are all ok; null when none is. */
  asOf: date.nullable(),
  /** The target session (T) at request time. */
  expectedSession: date,
  freshness: z.enum(SECTOR_BREADTH_FRESHNESS),
  lastRun: z
    .object({
      at: z.string().datetime(),
      status: z.enum(SECTOR_BREADTH_RUN_STATUSES),
      summary: text,
    })
    .nullable(),
  /** Sessions before it are backfilled with the first accepted member list. */
  launchSession: date,
  membership: z.object({
    acceptedAt: z.string().datetime(),
    lastAttempt: z.object({
      at: z.string().datetime(),
      reason: text.nullable(),
      status: z.enum(SECTOR_BREADTH_MEMBERSHIP_ATTEMPTS),
    }),
    memberCount: count,
    revisionId: z.number().int().positive(),
  }),
  sectors: z
    .array(SectorBreadthSectorSchema)
    .length(SECTOR_ROTATION_SECTORS.length),
  /** The 65 NYSE sessions that end at expectedSession, oldest first. */
  sessions: z.array(date).length(SECTOR_BREADTH_CALENDAR_SESSIONS),
});

export const SectorBreadthCollectInputSchema = z
  .object({
    /** Operator override after review: accept this exact Wikipedia revision above the change budget. */
    acceptMembershipChanges: z
      .object({ revisionId: z.number().int().positive() })
      .strict()
      .optional(),
    budgetMs: z
      .number()
      .int()
      .min(SECTOR_BREADTH_BUDGET_MS.min)
      .max(SECTOR_BREADTH_BUDGET_MS.max)
      .default(SECTOR_BREADTH_BUDGET_MS.default),
  })
  .strict();

export const SectorBreadthCollectOutputSchema = z.object({
  failed: count,
  failures: z
    .array(z.object({ reason: text, symbol: z.string().max(16) }))
    .max(SECTOR_BREADTH_MAX_FAILURES),
  fetched: count,
  /** Sector keys below the coverage rule for the target session after this run. */
  lowCoverageSectors: z.array(sectorKey),
  membership: z.object({
    memberCount: count,
    reason: text.nullable(),
    status: z.enum(["kept", ...SECTOR_BREADTH_MEMBERSHIP_ATTEMPTS]),
  }),
  /** Due members that this call did not reach before its budget ended or the breaker tripped. */
  notReached: count,
  requested: count,
  rowsInserted: count,
  status: z.enum(SECTOR_BREADTH_RUN_STATUSES),
  targetSession: date,
  throttled: z.boolean(),
  timeouts: count,
});

export const SECTOR_BREADTH_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: { message: "Sector breadth not yet collected", status: 404 },
  STORAGE_ERROR: {
    message: "Sector breadth storage request failed; retry",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
  UNAVAILABLE: {
    message: "S&P 500 member list could not be read; retry",
    status: 503,
  },
} as const;

const sectorBreadth = oc.errors(SECTOR_BREADTH_API_ERRORS);
const tags = ["Sector breadth"];

const calendar = sectorBreadth
  .route({
    method: "GET",
    operationId: "sectorBreadth.calendar",
    path: "/sector-breadth/calendar",
    summary:
      "Share of each sector's S&P 500 members above their 20-day average, 11 sectors by 65 sessions",
    tags,
  })
  .input(SectorBreadthCalendarInputSchema)
  .output(SectorBreadthCalendarSchema);

const collect = sectorBreadth
  .route({
    method: "POST",
    operationId: "sectorBreadth.collect",
    path: "/sector-breadth/collect",
    summary:
      "Scheduler: refresh the S&P 500 member list and store the members' 20-day average rows",
    tags,
  })
  .input(SectorBreadthCollectInputSchema)
  .output(SectorBreadthCollectOutputSchema);

export const sectorBreadthContract = { calendar, collect };

export type SectorBreadthCell = z.infer<typeof SectorBreadthCellSchema>;
export type SectorBreadthSector = z.infer<typeof SectorBreadthSectorSchema>;
export type SectorBreadthCalendar = z.infer<typeof SectorBreadthCalendarSchema>;
export type SectorBreadthCollectInput = z.input<
  typeof SectorBreadthCollectInputSchema
>;
export type SectorBreadthCollectOutput = z.infer<
  typeof SectorBreadthCollectOutputSchema
>;
