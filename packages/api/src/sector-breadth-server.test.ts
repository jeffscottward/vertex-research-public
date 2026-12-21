import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  CollectorJobsRepository,
  Repositories,
  SectorBreadthCountRecord,
  SectorBreadthMemberDayRecord,
  SectorBreadthMemberRecord,
  SectorBreadthRepository,
  SectorBreadthSectorKey,
  SectorBreadthStatusRecord,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { SECTOR_ROTATION_SECTORS } from "./contracts/sector-rotation.ts";
import { calendarSessions } from "./sector-breadth.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import {
  executeSectorBreadthCollect,
  setSectorBreadthOptionsForTesting,
} from "./server/sector-breadth.ts";

// Monday 2026-11-30, 17:00 New York time: the target session is that day.
const NOW = new Date("2026-11-30T22:00:00.000Z");
const TARGET = "2026-11-30";
const PLAINTEXT = "dfk_sector_breadth_test_key";
const KEYS = SECTOR_ROTATION_SECTORS.map((sector) => sector.symbol);
const GICS = SECTOR_ROTATION_SECTORS.map((sector) => sector.gics);
/** 130 sessions ending at TARGET: enough for 65 columns plus the 20-day warm-up. */
const SESSIONS = calendarSessions(TARGET, 130);

// --- Fake repository (the population rule of the design, in memory) -------------------------

const fakeRepository = () => {
  const members = new Map<string, SectorBreadthMemberRecord>();
  const days = new Map<string, SectorBreadthMemberDayRecord>();
  let status: SectorBreadthStatusRecord | null = null;
  const emptyStatus: SectorBreadthStatusRecord = {
    acceptedAt: null,
    lastAttemptAt: null,
    lastAttemptReason: null,
    lastAttemptStatus: null,
    lastCollectAt: null,
    lastCollectStatus: null,
    lastCollectSummary: null,
    launchSession: null,
    memberCount: null,
    revisionId: null,
    sha256: null,
  };
  const repository: SectorBreadthRepository = {
    acceptMembership: async (input) => {
      const listed = new Set(input.rows.map((row) => row.symbol));
      for (const row of input.rows) {
        const known = members.get(row.symbol);
        members.set(row.symbol, {
          active: true,
          firstSeenOn: known?.firstSeenOn ?? input.day,
          lastSeenOn: input.day,
          sector: row.sector,
          symbol: row.symbol,
        });
      }
      for (const [symbol, member] of members)
        if (!listed.has(symbol))
          members.set(symbol, { ...member, active: false });
      status = {
        ...(status ?? emptyStatus),
        acceptedAt: input.at,
        lastAttemptAt: input.at,
        lastAttemptReason: null,
        lastAttemptStatus: "accepted",
        launchSession: status?.launchSession ?? input.day,
        memberCount: input.rows.length,
        revisionId: input.revisionId,
        sha256: input.sha256,
      };
    },
    countCells: async (input) => {
      const out: SectorBreadthCountRecord[] = [];
      for (const sector of KEYS)
        for (const session of input.sessions) {
          const population = [...members.values()].filter(
            (member) =>
              member.sector === sector &&
              (member.firstSeenOn <= session ||
                member.firstSeenOn === input.launchSession) &&
              (member.active || member.lastSeenOn >= session)
          );
          if (population.length === 0) continue;
          const rows = population.flatMap((member) => {
            const day = days.get(`${member.symbol} ${session}`);
            return day === undefined ? [] : [day];
          });
          out.push({
            above: rows.filter((row) => row.above).length,
            eligible: rows.length,
            members: population.length,
            sector,
            session,
          });
        }
      return out;
    },
    getStatus: async () => status,
    insertMemberDays: async (rows) => {
      let inserted = 0;
      for (const row of rows) {
        const key = `${row.symbol} ${row.session}`;
        if (days.has(key)) continue;
        days.set(key, row);
        inserted += 1;
      }
      return inserted;
    },
    listMembers: async () =>
      [...members.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    recordCollect: async (input) => {
      status = {
        ...(status ?? emptyStatus),
        lastCollectAt: input.at,
        lastCollectStatus: input.status,
        lastCollectSummary: input.summary,
      };
    },
    recordMembershipAttempt: async (input) => {
      status = {
        ...(status ?? emptyStatus),
        lastAttemptAt: input.at,
        lastAttemptReason: input.reason,
        lastAttemptStatus: input.status,
      };
    },
    symbolsWithRow: async (session) =>
      new Set(
        [...days.values()]
          .filter((day) => day.session === session)
          .map((day) => day.symbol)
      ),
  };
  return { days, members, repository };
};

// --- Fake Wikipedia and Yahoo -------------------------------------------------------------

/** `count` members, sector by index; symbol A0000 … */
const memberList = (count: number, rename: Record<string, string> = {}) =>
  Array.from({ length: count }, (_, index) => {
    const symbol = `A${String(index).padStart(4, "0")}`;
    return {
      gics: GICS[index % 11] as string,
      symbol: rename[symbol] ?? symbol,
    };
  });

const wikitext = (rows: readonly { symbol: string; gics: string }[]) =>
  [
    '{| class="wikitable sortable" id="constituents"',
    "|-",
    "! Symbol !! Security !! GICS Sector",
    ...rows.flatMap((row) => [
      "|-",
      `|| {{NyseSymbol|${row.symbol}}} || ${row.symbol} Inc. || ${row.gics}`,
    ]),
    "|}",
  ].join("\n");

const etTimestamp = (date: string, hour: number, minute = 0) =>
  Date.parse(`${date}T00:00:00Z`) / 1000 + ((hour + 5) * 60 + minute) * 60;

/** Even members rise (close above the 20-day average), odd members fall. */
const chart = (symbol: string, sessions: readonly string[] = SESSIONS) => {
  const index = Number(symbol.slice(1)) || 0;
  const step = index % 2 === 0 ? 1 : -1;
  const closes = sessions.map((_, at) => 500 + step * at);
  return {
    chart: {
      result: [
        {
          indicators: {
            adjclose: [{ adjclose: closes }],
            quote: [{ close: closes }],
          },
          meta: { regularMarketTime: etTimestamp(TARGET, 16, 5) },
          timestamp: sessions.map((date) => etTimestamp(date, 9, 30)),
        },
      ],
    },
  };
};

interface World {
  wiki: () => Response;
  yahoo: (symbol: string) => Response;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const wikiOf =
  (rows = memberList(500), revid = 100) =>
  () =>
    json({ parse: { revid, title: "List", wikitext: wikitext(rows) } });

const fetchFor = (world: World) =>
  vi.fn(async (url: string) => {
    if (url.startsWith("https://en.wikipedia.org/")) return world.wiki();
    const symbol = /chart\/([^?]+)/u.exec(url)?.[1] ?? "";
    return world.yahoo(symbol);
  });

const useWorld = (world: Partial<World> = {}, now: () => Date = () => NOW) => {
  const fetch = fetchFor({
    wiki: world.wiki ?? wikiOf(),
    yahoo: world.yahoo ?? ((symbol) => json(chart(symbol))),
  });
  setSectorBreadthOptionsForTesting({ fetch: fetch as never, now });
  return fetch;
};

// --- Client -------------------------------------------------------------------------------

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-12-01T22:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: NOW,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const denied = () =>
  new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);

const clientFor = (
  options: Readonly<{
    repository?: SectorBreadthRepository;
    collectorJobs?: CollectorJobsRepository;
    apiKey?: string;
    keyAccess?: "read" | "write";
  }>
) => {
  const repositories: Repositories = {
    addresses: {} as Repositories["addresses"],
    adminUsers: {} as Repositories["adminUsers"],
    dashboard: {} as Repositories["dashboard"],
    featureItems: {} as Repositories["featureItems"],
    profiles: {} as Repositories["profiles"],
    userPreferences: {} as Repositories["userPreferences"],
    ...(options.repository === undefined
      ? {}
      : { sectorBreadth: options.repository }),
  };
  const agentApiKeys = {
    authenticate: vi.fn(async (headers: Headers) => {
      if (headers.get("x-api-key") !== PLAINTEXT) throw denied();
      return {
        access: options.keyAccess ?? "write",
        apiKeyId: "key-1",
        email: "owner@domain.test",
        emailVerified: true,
        role: "member" as const,
        status: "active" as const,
        userId: "owner",
      };
    }),
  };
  return createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request) => {
      if (options.apiKey !== undefined)
        request.headers.set("x-api-key", options.apiKey);
      const context = createApiContext(request, {
        agentApiKeys: agentApiKeys as never,
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        ...(options.collectorJobs === undefined
          ? {}
          : { collectorJobs: options.collectorJobs }),
        operatorEmails: ["owner@domain.test"],
        repositories,
        requestId: "request-1",
        requireRole: async () => {
          throw denied();
        },
        requireSession: async () => session("owner"),
      });
      return handleApiRequest(request, context);
    },
  });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  status: number
): Promise<void> => {
  try {
    await promise;
    throw new Error("Expected the oRPC call to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    expect(error).toMatchObject({ code, status });
  }
};

const scheduler = (repository: SectorBreadthRepository) =>
  clientFor({ apiKey: PLAINTEXT, repository });

afterEach(() => {
  setSectorBreadthOptionsForTesting({});
  vi.clearAllMocks();
});

describe("sectorBreadth.collect", () => {
  it("is for the scheduler's write key only and needs storage", async () => {
    useWorld();
    const { repository } = fakeRepository();
    await expectCode(
      clientFor({ repository }).sectorBreadth.collect({}),
      "FORBIDDEN",
      403
    );
    await expectCode(
      clientFor({
        apiKey: PLAINTEXT,
        keyAccess: "read",
        repository,
      }).sectorBreadth.collect({}),
      "FORBIDDEN",
      403
    );
    await expectCode(
      clientFor({ apiKey: PLAINTEXT }).sectorBreadth.collect({}),
      "STORAGE_ERROR",
      503
    );
  });

  it("accepts the first list, backfills every member and fills the calendar", async () => {
    const fetch = useWorld();
    const fake = fakeRepository();
    const result = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(result).toMatchObject({
      failed: 0,
      fetched: 500,
      lowCoverageSectors: [],
      membership: { memberCount: 500, reason: null, status: "accepted" },
      notReached: 0,
      requested: 500,
      status: "complete",
      targetSession: TARGET,
      throttled: false,
      timeouts: 0,
    });
    // Only the 65 calendar sessions are built (130 closes would give 111 with a 20-day average).
    expect(result.rowsInserted).toBe(500 * 65);
    const wikiCall = fetch.mock.calls.find(([url]) =>
      url.startsWith("https://en.wikipedia.org/")
    );
    expect(wikiCall?.[0]).toContain("prop=wikitext%7Crevid&section=1");

    const calendar = await clientFor({
      repository: fake.repository,
    }).sectorBreadth.calendar({});
    expect(calendar.sessions).toHaveLength(65);
    expect(calendar.sessions.at(-1)).toBe(TARGET);
    expect(calendar).toMatchObject({
      asOf: TARGET,
      expectedSession: TARGET,
      freshness: "current",
      lastRun: { status: "complete" },
      launchSession: TARGET,
      membership: { memberCount: 500, revisionId: 100 },
    });
    // Technology has members A0005, A0016, …: 45 or 46 members, alternating rising and falling.
    const technology = calendar.sectors.find(
      (sector) => sector.symbol === "XLK"
    );
    expect(technology?.name).toBe("Technology");
    const cell = technology?.cells.at(-1);
    expect(cell?.status).toBe("ok");
    expect(cell?.eligible).toBe(cell?.members);
    expect(cell?.value).toBe(
      Math.round((100 * (cell?.above ?? 0)) / (cell?.eligible ?? 1))
    );
  });

  it("builds a later member's rows from the oldest calendar column at most", async () => {
    useWorld();
    const fake = fakeRepository();
    await scheduler(fake.repository).sectorBreadth.collect({});
    const member = fake.members.get("A0001") as SectorBreadthMemberRecord;
    fake.members.set("A0001", { ...member, firstSeenOn: "2026-01-02" });
    for (const key of [...fake.days.keys()])
      if (key.startsWith("A0001 ")) fake.days.delete(key);
    const again = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(again).toMatchObject({ requested: 1, rowsInserted: 65 });
  });

  it("stops every reader when an insert fails", async () => {
    const fetch = useWorld();
    const fake = fakeRepository();
    const failing = {
      ...fake.repository,
      insertMemberDays: async () => {
        throw new Error("database down");
      },
    };
    await expect(
      scheduler(failing).sectorBreadth.collect({})
    ).rejects.toBeDefined();
    const yahooCalls = fetch.mock.calls.filter(([url]) =>
      url.includes("/chart/")
    ).length;
    expect(yahooCalls).toBeLessThan(40);
  });

  it("reads nothing again on the evening's second run", async () => {
    const fetch = useWorld();
    const fake = fakeRepository();
    await scheduler(fake.repository).sectorBreadth.collect({});
    fetch.mockClear();
    const second = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(second).toMatchObject({
      membership: { status: "kept" },
      requested: 0,
      rowsInserted: 0,
      status: "complete",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a list over the change budget unless the reviewed revision is pinned", async () => {
    useWorld();
    const fake = fakeRepository();
    await scheduler(fake.repository).sectorBreadth.collect({});
    const rename = Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [`A000${index}`, `B000${index}`])
    );
    const tomorrow = () => new Date("2026-12-01T22:00:00.000Z");
    const nextSessions = calendarSessions("2026-12-01", 130);
    useWorld(
      {
        wiki: wikiOf(memberList(500, rename), 101),
        yahoo: (symbol) => json(chart(symbol, nextSessions)),
      },
      tomorrow
    );
    const rejected = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(rejected.membership).toMatchObject({
      reason: expect.stringContaining("12 changes (budget 10)"),
      status: "rejected",
    });
    const other = await scheduler(fake.repository).sectorBreadth.collect({
      acceptMembershipChanges: { revisionId: 99 },
    });
    expect(other.membership.status).toBe("rejected");
    const pinned = await scheduler(fake.repository).sectorBreadth.collect({
      acceptMembershipChanges: { revisionId: 101 },
    });
    expect(pinned.membership).toEqual({
      memberCount: 500,
      reason: null,
      status: "accepted",
    });
    // New members count from their first day only; the removed ones stay for past sessions.
    expect(fake.members.get("B0000")?.firstSeenOn).toBe("2026-12-01");
    expect(fake.members.get("A0000")?.active).toBe(false);
    expect(
      [...fake.days.values()]
        .filter((day) => day.symbol === "B0000")
        .map((day) => day.session)
    ).toEqual(["2026-12-01"]);
  });

  it("keeps the stored list when Wikipedia fails, and fails without one", async () => {
    const fake = fakeRepository();
    useWorld({ wiki: () => json({}, 503) });
    await expectCode(
      scheduler(fake.repository).sectorBreadth.collect({}),
      "UNAVAILABLE",
      503
    );
    useWorld();
    await scheduler(fake.repository).sectorBreadth.collect({});
    const tomorrow = () => new Date("2026-12-01T22:00:00.000Z");
    for (const wiki of [
      () => json({}, 503),
      () => json({ error: { code: "missingtitle" } }),
    ]) {
      useWorld({ wiki }, tomorrow);
      const result = await scheduler(fake.repository).sectorBreadth.collect({});
      expect(result.membership.status).toBe("failed");
      expect(result.status).toBe("complete");
    }
    useWorld(
      { wiki: () => json({ parse: { revid: 5, wikitext: "x" } }) },
      tomorrow
    );
    const garbled = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(garbled.membership).toMatchObject({
      reason: "no table in the section",
      status: "rejected",
    });
    // A rejected list is read again only on the next New York day.
    useWorld({}, tomorrow);
    expect(
      (await scheduler(fake.repository).sectorBreadth.collect({})).membership
        .status
    ).toBe("kept");
  });

  it("stops on a throttle answer and on three outages in a row", async () => {
    const fake = fakeRepository();
    useWorld({ yahoo: () => json({}, 429) });
    const throttled = await scheduler(fake.repository).sectorBreadth.collect(
      {}
    );
    expect(throttled).toMatchObject({
      fetched: 0,
      status: "throttled",
      throttled: true,
    });
    expect(throttled.requested).toBeLessThanOrEqual(4);
    expect(throttled.notReached).toBe(500 - throttled.requested);
    expect(throttled.lowCoverageSectors).toHaveLength(11);

    const flaky = fakeRepository();
    useWorld({ yahoo: () => json({}, 500) });
    const outage = await scheduler(flaky.repository).sectorBreadth.collect({});
    expect(outage).toMatchObject({ status: "throttled", throttled: true });
    expect(outage.failures[0]?.reason).toBe("Yahoo chart returned HTTP 500");
  });

  it("counts timeouts and lists at most 50 failed members", async () => {
    const fake = fakeRepository();
    let call = 0;
    // Alternate a 404 (no data) with a good answer, so the breaker never trips.
    useWorld({
      yahoo: (symbol) => {
        call += 1;
        return call % 2 === 0 ? json(chart(symbol)) : json({}, 404);
      },
    });
    const result = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(result.failed).toBe(250);
    expect(result.failures).toHaveLength(50);
    expect(result.status).toBe("complete");
    expect(result.lowCoverageSectors).toHaveLength(11);
  });

  it("counts three timeouts in a row as an outage", async () => {
    const fake = fakeRepository();
    await fake.repository.acceptMembership({
      at: NOW,
      day: TARGET,
      revisionId: 100,
      rows: memberList(500).map((row, index) => ({
        sector: KEYS[index % 11] as SectorBreadthSectorKey,
        symbol: row.symbol,
      })),
      sha256: "d".repeat(64),
    });
    // The list was checked today, so only Yahoo is read; every read hangs until its timeout.
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted"))
          );
        })
    );
    setSectorBreadthOptionsForTesting({
      fetch: hanging as never,
      now: () => NOW,
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const pending = scheduler(fake.repository)
        .sectorBreadth.collect({})
        .finally(() => {
          settled = true;
        });
      while (!settled) await vi.advanceTimersByTimeAsync(10_001);
      const result = await pending;
      expect(result).toMatchObject({ status: "throttled", throttled: true });
      expect(result.timeouts).toBeGreaterThanOrEqual(3);
      expect(result.timeouts).toBe(result.failed);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the real clock and the global fetch when no seam is set", async () => {
    const fake = fakeRepository();
    const fetch = fetchFor({
      wiki: wikiOf(),
      yahoo: (symbol) => json(chart(symbol)),
    });
    vi.stubGlobal("fetch", fetch);
    setSectorBreadthOptionsForTesting({});
    try {
      const result = await scheduler(fake.repository).sectorBreadth.collect({});
      expect(result.membership.status).toBe("accepted");
      expect(fetch).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ends the call when the budget is used and leaves the rest for the next run", async () => {
    const fake = fakeRepository();
    let now = NOW.getTime();
    useWorld({}, () => {
      now += 1000;
      return new Date(now);
    });
    const result = await scheduler(fake.repository).sectorBreadth.collect({
      budgetMs: 30_000,
    });
    expect(result.status).toBe("partial");
    expect(result.notReached).toBeGreaterThan(0);
    expect(result.requested + result.notReached).toBe(500);
  });

  it("keeps a member due while Yahoo has no final bar for the target session", async () => {
    const fake = fakeRepository();
    useWorld({ yahoo: (symbol) => json(chart(symbol, SESSIONS.slice(0, -1))) });
    const first = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(first.fetched).toBe(500);
    expect(first.lowCoverageSectors).toHaveLength(11);
    useWorld();
    const second = await scheduler(fake.repository).sectorBreadth.collect({});
    expect(second.requested).toBe(500);
    expect(second.lowCoverageSectors).toEqual([]);
  });
});

describe("sectorBreadth.calendar", () => {
  it("is not found before the first list and needs storage", async () => {
    useWorld();
    await expectCode(
      clientFor({
        repository: fakeRepository().repository,
      }).sectorBreadth.calendar({}),
      "NOT_FOUND",
      404
    );
    await expectCode(
      clientFor({}).sectorBreadth.calendar({}),
      "STORAGE_ERROR",
      503
    );
  });

  it("answers a read key and marks gaps, pending and stale days", async () => {
    const fake = fakeRepository();
    // Only the first 300 members have prices: every sector is under 90%.
    useWorld({
      yahoo: (symbol) =>
        Number(symbol.slice(1)) < 300 ? json(chart(symbol)) : json({}, 404),
    });
    await scheduler(fake.repository).sectorBreadth.collect({});
    const read = clientFor({
      apiKey: PLAINTEXT,
      keyAccess: "read",
      repository: fake.repository,
    });
    const pending = await read.sectorBreadth.calendar({});
    expect(pending).toMatchObject({ asOf: null, freshness: "pending" });
    expect(pending.sectors[0]?.cells.at(-1)).toMatchObject({
      status: "low-coverage",
      value: null,
    });
    // At 20:00 the evening runs are over: stale. A day later T moves on and its column is empty.
    setSectorBreadthOptionsForTesting({
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    });
    expect((await read.sectorBreadth.calendar({})).freshness).toBe("stale");
    setSectorBreadthOptionsForTesting({
      now: () => new Date("2026-12-01T22:00:00.000Z"),
    });
    const nextDay = await read.sectorBreadth.calendar({});
    expect(nextDay.expectedSession).toBe("2026-12-01");
    expect(nextDay.sectors[0]?.cells.at(-1)).toMatchObject({
      above: 0,
      eligible: 0,
      status: "no-data",
    });
  });

  it("fills absent status fields with the accepted list's values", async () => {
    const fake = fakeRepository();
    const repository: SectorBreadthRepository = {
      ...fake.repository,
      getStatus: async () => ({
        acceptedAt: NOW,
        lastAttemptAt: null,
        lastAttemptReason: null,
        lastAttemptStatus: null,
        lastCollectAt: NOW,
        lastCollectStatus: "partial",
        lastCollectSummary: null,
        launchSession: TARGET,
        memberCount: null,
        revisionId: 9,
        sha256: null,
      }),
    };
    setSectorBreadthOptionsForTesting({ now: () => NOW });
    const calendar = await clientFor({ repository }).sectorBreadth.calendar({});
    expect(calendar.lastRun).toEqual({
      at: NOW.toISOString(),
      status: "partial",
      summary: "",
    });
    expect(calendar.membership).toEqual({
      acceptedAt: NOW.toISOString(),
      lastAttempt: { at: NOW.toISOString(), reason: null, status: "accepted" },
      memberCount: 0,
      revisionId: 9,
    });
  });

  it("reports no last run before the first collect and the attempt time of the list", async () => {
    const fake = fakeRepository();
    await fake.repository.acceptMembership({
      at: NOW,
      day: TARGET,
      revisionId: 7,
      rows: [{ sector: "XLK" as SectorBreadthSectorKey, symbol: "AAPL" }],
      sha256: "c".repeat(64),
    });
    setSectorBreadthOptionsForTesting({ now: () => NOW });
    const calendar = await clientFor({
      repository: fake.repository,
    }).sectorBreadth.calendar({});
    expect(calendar.lastRun).toBeNull();
    expect(calendar.membership.lastAttempt).toEqual({
      at: NOW.toISOString(),
      reason: null,
      status: "accepted",
    });
    // Sectors without members are gaps with zero members.
    expect(calendar.sectors[0]?.cells[0]).toMatchObject({
      members: 0,
      status: "no-data",
    });
  });

  it("guards legacy sectorBreadth.collect with collectorJobs direct lease and honors AbortSignal", async () => {
    const fake = fakeRepository();
    useWorld({ wiki: wikiOf(memberList(500)) });
    const makeJob = (id: string) => ({
      collector: "sector_breadth" as const,
      createdAt: NOW,
      error: null,
      finishedAt: null,
      id,
      leaseExpiresAt: new Date(NOW.getTime() + 120_000),
      leaseOwner: "web:request-1",
      payload: {},
      prunedAt: null,
      requestedBy: "owner",
      result: null,
      startedAt: NOW,
      status: "running" as const,
      trigger: "api" as const,
      updatedAt: NOW,
    });
    const busyRepo: CollectorJobsRepository = {
      acquireDirectLease: vi.fn(async () => ({
        acquired: false as const,
        activeJob: makeJob("busy-sb"),
      })),
      claimNext: vi.fn(),
      complete: vi.fn(),
      enqueue: vi.fn(),
      fail: vi.fn(),
      lastPruneAt: vi.fn(),
      latestByCollector: vi.fn(),
      pruneTerminalJobs: vi.fn(),
      renewLease: vi.fn(),
    };
    await expect(
      clientFor({
        apiKey: PLAINTEXT,
        collectorJobs: busyRepo,
        repository: fake.repository,
      }).sectorBreadth.collect({})
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });

    const okRepo: CollectorJobsRepository = {
      ...busyRepo,
      acquireDirectLease: vi.fn(async () => ({
        acquired: true as const,
        job: makeJob("sb-1"),
      })),
      complete: vi.fn(async () => makeJob("sb-1")),
      fail: vi.fn(async () => makeJob("sb-1")),
    };
    const res = await clientFor({
      apiKey: PLAINTEXT,
      collectorJobs: okRepo,
      repository: fake.repository,
    }).sectorBreadth.collect({});
    expect(res.status).toBe("complete");
    expect(okRepo.complete).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "sb-1", leaseOwner: "web:request-1" })
    );

    // Failure calls fail on lease (both Error and non-Error)
    const errFake = fakeRepository();
    useWorld({ wiki: () => json({}, 500) });
    await expect(
      clientFor({
        apiKey: PLAINTEXT,
        collectorJobs: okRepo,
        repository: errFake.repository,
      }).sectorBreadth.collect({})
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(okRepo.fail).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "sb-1" })
    );

    const nonErrRepo: SectorBreadthRepository = {
      ...fake.repository,
      getStatus: vi.fn(async () => {
        throw "non-error-breadth";
      }),
    };
    await expect(
      clientFor({
        apiKey: PLAINTEXT,
        collectorJobs: okRepo,
        repository: nonErrRepo,
      }).sectorBreadth.collect({})
    ).rejects.toThrow("Internal server error");
    expect(okRepo.fail).toHaveBeenLastCalledWith(
      expect.objectContaining({ error: "non-error-breadth", jobId: "sb-1" })
    );

    // AbortSignal stops after membership and mid-fetchMembers
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      executeSectorBreadthCollect({
        budgetMs: 60_000,
        repository: fake.repository,
        signal: preAborted.signal,
      })
    ).rejects.toThrow("Collection aborted");

    const midController = new AbortController();
    const midFake = fakeRepository();
    await midFake.repository.acceptMembership({
      at: NOW,
      day: TARGET,
      revisionId: 100,
      rows: memberList(500).map((row, index) => ({
        sector: KEYS[index % 11] as SectorBreadthSectorKey,
        symbol: row.symbol,
      })),
      sha256: "e".repeat(64),
    });
    useWorld({
      yahoo: (symbol) => {
        midController.abort();
        return json(chart(symbol));
      },
    });
    await expect(
      executeSectorBreadthCollect({
        budgetMs: 60_000,
        repository: midFake.repository,
        signal: midController.signal,
      })
    ).rejects.toThrow("Collection aborted");
  });
});
