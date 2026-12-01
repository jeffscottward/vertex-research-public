import { and, asc, eq, notInArray, sql } from "drizzle-orm";

import {
  type SectorBreadthAttemptStatus,
  type SectorBreadthBasis,
  type SectorBreadthCollectStatus,
  type SectorBreadthSectorKey,
  sectorBreadthMemberDays,
  sectorBreadthMembers,
  sectorBreadthStatus,
} from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";

// Sector breadth rows (sectorBreadth.*): the S&P 500 member list, one insert-once row per member and
// NYSE session, and one status row. Counts per sector and session are computed by one grouped query
// over the members that were on the list that session (the population rule of
// docs/vertex-rebuild/designs/sector-breadth-heat-calendar/design.md). Inputs are validated by the
// oRPC contract; the table checks enforce the same rules. Research only: no order path.

export type {
  SectorBreadthAttemptStatus,
  SectorBreadthBasis,
  SectorBreadthCollectStatus,
  SectorBreadthSectorKey,
} from "../schema/index.ts";

/** Rows one insert statement may hold (keeps each statement well under the parameter limit). */
export const SECTOR_BREADTH_INSERT_BATCH = 500;
const STATUS_ID = 1;

export type SectorBreadthMemberRecord = Readonly<{
  symbol: string;
  sector: SectorBreadthSectorKey;
  active: boolean;
  firstSeenOn: string;
  lastSeenOn: string;
}>;

export type SectorBreadthMemberDayRecord = Readonly<{
  symbol: string;
  session: string;
  sector: SectorBreadthSectorKey;
  close: number;
  sma20: number;
  above: boolean;
  basis: SectorBreadthBasis;
  fetchedAt: Date;
}>;

export type SectorBreadthStatusRecord = Readonly<{
  revisionId: number | null;
  sha256: string | null;
  memberCount: number | null;
  acceptedAt: Date | null;
  launchSession: string | null;
  lastAttemptAt: Date | null;
  lastAttemptStatus: SectorBreadthAttemptStatus | null;
  lastAttemptReason: string | null;
  lastCollectAt: Date | null;
  lastCollectStatus: SectorBreadthCollectStatus | null;
  lastCollectSummary: string | null;
}>;

export type SectorBreadthCountRecord = Readonly<{
  sector: SectorBreadthSectorKey;
  session: string;
  members: number;
  eligible: number;
  above: number;
}>;

export type SectorBreadthRepository = Readonly<{
  getStatus: () => Promise<SectorBreadthStatusRecord | null>;
  /** Every stored member, symbol order. */
  listMembers: () => Promise<SectorBreadthMemberRecord[]>;
  /**
   * One transaction: upserts the listed members (active, last seen `day`; a new member is first
   * seen `day`), marks the others inactive and records the list's provenance. The first accepted
   * list sets the launch session.
   */
  acceptMembership: (
    input: Readonly<{
      rows: readonly Readonly<{
        symbol: string;
        sector: SectorBreadthSectorKey;
      }>[];
      revisionId: number;
      sha256: string;
      day: string;
      at: Date;
    }>
  ) => Promise<void>;
  recordMembershipAttempt: (
    input: Readonly<{
      status: Exclude<SectorBreadthAttemptStatus, "accepted">;
      reason: string;
      at: Date;
    }>
  ) => Promise<void>;
  recordCollect: (
    input: Readonly<{
      status: SectorBreadthCollectStatus;
      summary: string;
      at: Date;
    }>
  ) => Promise<void>;
  /** Symbols that have a row for `session`. */
  symbolsWithRow: (session: string) => Promise<Set<string>>;
  /** Insert-once in batches; returns the number of rows this call created. */
  insertMemberDays: (
    rows: readonly SectorBreadthMemberDayRecord[]
  ) => Promise<number>;
  /** Counts per sector and session for the given sessions (population rule). */
  countCells: (
    input: Readonly<{ sessions: readonly string[]; launchSession: string }>
  ) => Promise<SectorBreadthCountRecord[]>;
}>;

const statusUpsert = (
  database: DatabaseExecutor,
  values: Partial<typeof sectorBreadthStatus.$inferInsert>
) =>
  database
    .insert(sectorBreadthStatus)
    .values({ id: STATUS_ID, ...values })
    .onConflictDoUpdate({ set: values, target: sectorBreadthStatus.id });

export const createSectorBreadthRepository = (
  database: DatabaseExecutor
): SectorBreadthRepository => ({
  acceptMembership: async (input) => {
    const symbols = input.rows.map((row) => row.symbol);
    await database.transaction(async (transaction) => {
      await transaction
        .insert(sectorBreadthMembers)
        .values(
          input.rows.map((row) => ({
            active: true,
            firstSeenOn: input.day,
            lastSeenOn: input.day,
            sector: row.sector,
            symbol: row.symbol,
            updatedAt: input.at,
          }))
        )
        .onConflictDoUpdate({
          set: {
            active: true,
            lastSeenOn: sql`excluded.last_seen_on`,
            sector: sql`excluded.sector`,
            updatedAt: sql`excluded.updated_at`,
          },
          target: sectorBreadthMembers.symbol,
        });
      await transaction
        .update(sectorBreadthMembers)
        .set({ active: false, updatedAt: input.at })
        .where(
          and(
            eq(sectorBreadthMembers.active, true),
            notInArray(sectorBreadthMembers.symbol, symbols)
          )
        );
      const values = {
        acceptedAt: input.at,
        lastAttemptAt: input.at,
        lastAttemptReason: null,
        lastAttemptStatus: "accepted" as const,
        memberCount: input.rows.length,
        revisionId: input.revisionId,
        sha256: input.sha256,
      };
      await transaction
        .insert(sectorBreadthStatus)
        .values({ id: STATUS_ID, launchSession: input.day, ...values })
        .onConflictDoUpdate({
          set: {
            ...values,
            launchSession: sql`coalesce(${sectorBreadthStatus.launchSession}, excluded.launch_session)`,
          },
          target: sectorBreadthStatus.id,
        });
    });
  },
  countCells: async (input) => {
    if (input.sessions.length === 0) return [];
    // One parameter: a Postgres array literal of contract-validated YYYY-MM-DD dates.
    const sessions = `{${input.sessions.join(",")}}`;
    const result = await database.execute(sql`
      with sessions as (
        select unnest(${sessions}::date[]) as session
      ),
      population as (
        select m.symbol, m.sector, s.session
        from ${sectorBreadthMembers} m
        join sessions s
          on (m.first_seen_on <= s.session or m.first_seen_on = ${input.launchSession}::date)
          and (m.active or m.last_seen_on >= s.session)
      )
      select
        p.sector as sector,
        to_char(p.session, 'YYYY-MM-DD') as session,
        count(*)::int as members,
        count(d.symbol)::int as eligible,
        (count(*) filter (where d.above))::int as above
      from population p
      left join ${sectorBreadthMemberDays} d
        on d.symbol = p.symbol and d.session = p.session
      group by p.sector, p.session
      order by p.sector, p.session
    `);
    return (
      result.rows as {
        sector: SectorBreadthSectorKey;
        session: string;
        members: number;
        eligible: number;
        above: number;
      }[]
    ).map((row) => ({
      above: Number(row.above),
      eligible: Number(row.eligible),
      members: Number(row.members),
      sector: row.sector,
      session: row.session,
    }));
  },
  getStatus: async () => {
    const [row] = await database
      .select()
      .from(sectorBreadthStatus)
      .where(eq(sectorBreadthStatus.id, STATUS_ID));
    if (row === undefined) return null;
    return {
      acceptedAt: row.acceptedAt,
      lastAttemptAt: row.lastAttemptAt,
      lastAttemptReason: row.lastAttemptReason,
      lastAttemptStatus: row.lastAttemptStatus,
      lastCollectAt: row.lastCollectAt,
      lastCollectStatus: row.lastCollectStatus,
      lastCollectSummary: row.lastCollectSummary,
      launchSession: row.launchSession,
      memberCount: row.memberCount,
      revisionId: row.revisionId,
      sha256: row.sha256,
    };
  },
  insertMemberDays: async (rows) => {
    let inserted = 0;
    for (
      let start = 0;
      start < rows.length;
      start += SECTOR_BREADTH_INSERT_BATCH
    ) {
      const created = await database
        .insert(sectorBreadthMemberDays)
        .values(
          rows.slice(start, start + SECTOR_BREADTH_INSERT_BATCH).map((row) => ({
            above: row.above,
            basis: row.basis,
            close: row.close,
            fetchedAt: row.fetchedAt,
            sector: row.sector,
            session: row.session,
            sma20: row.sma20,
            symbol: row.symbol,
          }))
        )
        .onConflictDoNothing()
        .returning({ symbol: sectorBreadthMemberDays.symbol });
      inserted += created.length;
    }
    return inserted;
  },
  listMembers: async () => {
    const rows = await database
      .select()
      .from(sectorBreadthMembers)
      .orderBy(asc(sectorBreadthMembers.symbol));
    return rows.map((row) => ({
      active: row.active,
      firstSeenOn: row.firstSeenOn,
      lastSeenOn: row.lastSeenOn,
      sector: row.sector,
      symbol: row.symbol,
    }));
  },
  recordCollect: async (input) => {
    await statusUpsert(database, {
      lastCollectAt: input.at,
      lastCollectStatus: input.status,
      lastCollectSummary: input.summary.slice(0, 300),
    });
  },
  recordMembershipAttempt: async (input) => {
    await statusUpsert(database, {
      lastAttemptAt: input.at,
      lastAttemptReason: input.reason.slice(0, 300),
      lastAttemptStatus: input.status,
    });
  },
  symbolsWithRow: async (session) => {
    const rows = await database
      .select({ symbol: sectorBreadthMemberDays.symbol })
      .from(sectorBreadthMemberDays)
      .where(eq(sectorBreadthMemberDays.session, session));
    return new Set(rows.map((row) => row.symbol));
  },
});
