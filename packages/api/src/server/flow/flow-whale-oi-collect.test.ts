import type {
  FlowOptionGapRecord,
  FlowRepository,
  FlowWhaleCandidateRecord,
  FlowWhaleContractRecord,
} from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import type { QuantDataClient, QuantDataResult } from "../quantdata-client.ts";
import {
  collectWhaleOpenInterest,
  WHALE_PRINT_WAIT_DAYS,
  WHALE_OI_GIVE_UP_DAYS,
  WHALE_OI_RETRY_SECONDS,
  type WhaleOpenInterestDeps,
} from "./flow-whale-oi-collect.ts";

// December 2026 is EST (UTC-5). The trade day is Thursday 2026-12-10, the check day Friday.
const FRI_1000 = new Date("2026-12-11T15:00:00.000Z");
const GIVE_UP = new Date("2026-12-21T15:00:00.000Z");

const candidate = (
  overrides: Partial<FlowWhaleCandidateRecord> = {}
): FlowWhaleCandidateRecord => ({
  bearishPremium: 200_000,
  bullishPremium: 1_800_000,
  expiry: "2027-03-19",
  openInterest: 5000,
  otherPremium: 0,
  right: "call",
  strike: 700,
  sweepPremium: 2_000_000,
  sweepSize: 10_000,
  sweeps: 3,
  tradeDay: "2026-12-10",
  ...overrides,
});

const waitingRow = (
  overrides: Partial<FlowWhaleContractRecord> = {}
): FlowWhaleContractRecord => ({
  ...candidate(),
  attempts: 0,
  checkDay: "2026-12-11",
  foundAt: FRI_1000,
  gradedAt: null,
  historyNextOpenInterest: null,
  historyOpenInterest: null,
  lastAttemptAt: null,
  lastMessage: null,
  nextOpenInterest: null,
  nextSource: null,
  openInterest: 5000,
  rulesVersion: "flow-whale-rules.v1",
  state: "waiting",
  ticker: "SPY",
  ...overrides,
});

const answer = (sessions: Record<string, number>): QuantDataResult => {
  const data = Object.fromEntries(
    Object.entries(sessions).map(([day, callOpenInterest]) => [
      day,
      { callOpenInterest, putOpenInterest: 1 },
    ])
  );
  return { body: { data }, data, ok: true };
};
const GOOD = answer({ "2026-12-10": 5000, "2026-12-11": 14_000 });
const failure = (
  reason: Extract<QuantDataResult, { ok: false }>["reason"],
  httpStatus?: number
): QuantDataResult => ({
  message: `QuantData failed: ${reason}`,
  ok: false,
  reason,
  retryAfterSeconds: null,
  ...(httpStatus === undefined ? {} : { httpStatus }),
});

const setup = (
  options: Partial<WhaleOpenInterestDeps> & {
    candidates?: FlowWhaleCandidateRecord[];
    days?: string[];
    gaps?: FlowOptionGapRecord[];
    /** The newest stored NVDA print; the other tickers always have a print of the present day. */
    newestNvda?: Date | null;
    print?: number;
    result?: QuantDataResult;
    waiting?: FlowWhaleContractRecord[];
  } = {}
) => {
  const {
    candidates,
    days,
    gaps,
    newestNvda,
    print,
    result,
    waiting,
    ...overrides
  } = options;
  const now = overrides.now ?? FRI_1000;
  const request = vi.fn<QuantDataClient["request"]>(async () => result ?? GOOD);
  const repository = {
    insertWhaleContracts: vi.fn<FlowRepository["insertWhaleContracts"]>(
      async (rows) => rows.length
    ),
    newestOptionPrintAt: vi.fn<FlowRepository["newestOptionPrintAt"]>(
      async (symbol) =>
        symbol === "NVDA" && newestNvda !== undefined ? newestNvda : now
    ),
    optionGaps: vi.fn<FlowRepository["optionGaps"]>(async (symbol) =>
      symbol === "SPY" ? (gaps ?? []) : []
    ),
    readOptionDayOpenInterest: vi.fn<
      FlowRepository["readOptionDayOpenInterest"]
    >(async () =>
      print === undefined
        ? []
        : [
            {
              day: "2026-12-11",
              expiry: "2027-03-19",
              openInterest: 1,
              right: "put",
              strike: 700,
            },
            {
              day: "2026-12-11",
              expiry: "2027-03-19",
              openInterest: print,
              right: "call",
              strike: 700,
            },
          ]
    ),
    readWhaleCandidates: vi.fn<FlowRepository["readWhaleCandidates"]>(
      async ({ symbol }) => (symbol === "SPY" ? (candidates ?? []) : [])
    ),
    recordWhaleAttempt: vi.fn<FlowRepository["recordWhaleAttempt"]>(
      async () => undefined
    ),
    waitingWhaleContracts: vi.fn<FlowRepository["waitingWhaleContracts"]>(
      async () => waiting ?? []
    ),
    whaleContractDays: vi.fn<FlowRepository["whaleContractDays"]>(
      async () => days ?? []
    ),
  };
  const run = () =>
    collectWhaleOpenInterest({
      client: { cooldownSeconds: () => 0, freeStarts: () => 24, request },
      dryRun: false,
      now: FRI_1000,
      repository: repository as unknown as FlowRepository,
      ...overrides,
    });
  const attempt = () => repository.recordWhaleAttempt.mock.calls[0]?.[0];
  return { attempt, repository, request, run };
};

describe("collectWhaleOpenInterest: finding whales", () => {
  it("stores the whales of finished days that hold none yet", async () => {
    const { repository, run } = setup({
      candidates: [
        candidate(),
        // Inside the open interest, without a base, a day that is stored, and an unfinished day.
        candidate({ strike: 701, sweepSize: 5000 }),
        candidate({ openInterest: null, strike: 702 }),
        candidate({ strike: 703, tradeDay: "2026-12-09" }),
      ],
      days: ["2026-12-09"],
    });
    await expect(run()).resolves.toMatchObject({
      events: 0,
      items: 1,
      message: "1 whale contracts found, 0 asked, 0 graded",
      record: true,
      status: "ok",
    });
    expect(repository.insertWhaleContracts).toHaveBeenCalledWith([
      waitingRow(),
    ]);
    // 13 days back from Friday is a Saturday; the first trading day is Monday 2026-11-30.
    expect(repository.whaleContractDays).toHaveBeenCalledWith("2026-11-28");
    expect(
      repository.readWhaleCandidates.mock.calls.map(([query]) => query.symbol)
    ).toEqual(["SPY", "ES", "QQQ", "NQ", "IWM", "NVDA"]);
    expect(repository.readWhaleCandidates.mock.calls[0]?.[0]).toMatchObject({
      from: new Date("2026-11-30T05:00:00.000Z"),
      to: new Date("2026-12-11T05:00:00.000Z"),
    });
  });

  it("reads no prints when every finished trading day is stored", async () => {
    const { repository, run } = setup({
      days: [
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
        "2026-12-04",
        "2026-12-07",
        "2026-12-08",
        "2026-12-09",
        "2026-12-10",
      ],
    });
    await expect(run()).resolves.toMatchObject({ items: 0, status: "empty" });
    expect(repository.readWhaleCandidates).not.toHaveBeenCalled();
  });

  // The last prints of Thursday are read at the start of the Friday session.
  const range: FlowOptionGapRecord = {
    createdAt: FRI_1000,
    endTime: new Date("2026-12-10T19:00:00.000Z"),
    startTime: new Date("2026-12-10T18:00:00.000Z"),
    symbol: "SPY",
  };
  it.each([
    ["a print range is unread", { gaps: [range] }],
    [
      "one ticker has no later print yet",
      { newestNvda: new Date("2026-12-10T20:58:00.000Z") },
    ],
    ["one ticker has no print at all", { newestNvda: null }],
  ])("holds a day back while %s, but not for ever", async (_why, state) => {
    const held = setup({ candidates: [candidate()], ...state });
    await held.run();
    expect(held.repository.insertWhaleContracts).toHaveBeenCalledWith([]);
    const late = setup({
      candidates: [candidate()],
      ...state,
      now: new Date(
        Date.parse("2026-12-10T17:00:00.000Z") +
          WHALE_PRINT_WAIT_DAYS * 86_400_000
      ),
    });
    await late.run();
    expect(
      late.repository.insertWhaleContracts.mock.calls[0]?.[0]
    ).toHaveLength(1);
  });
});

describe("collectWhaleOpenInterest: next-day open interest", () => {
  it("asks for one contract and stores the result of the history", async () => {
    const { attempt, repository, request, run } = setup({
      waiting: [waitingRow()],
    });
    await expect(run()).resolves.toMatchObject({
      items: 1,
      message: "0 whale contracts found, 1 asked, 1 graded",
      status: "ok",
    });
    expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
      "openInterestOverTime",
      {
        filter: {
          expirationDate: "2027-03-19",
          strikePrice: 700,
          ticker: "SPY",
        },
      },
    ]);
    expect(repository.waitingWhaleContracts).toHaveBeenCalledWith({
      checkDayTo: "2026-12-11",
      limit: 4,
      triedBefore: new Date(FRI_1000.getTime() - WHALE_OI_RETRY_SECONDS * 1000),
    });
    expect(attempt()).toEqual({
      expiry: "2027-03-19",
      gradedAt: FRI_1000,
      historyNextOpenInterest: 14_000,
      historyOpenInterest: 5000,
      lastAttemptAt: FRI_1000,
      lastMessage:
        "history: 5000 on 2026-12-10 (prints 5000), 14000 on 2026-12-11 (prints no count)",
      nextOpenInterest: 14_000,
      nextSource: "history",
      right: "call",
      state: "partly_open",
      strike: 700,
      ticker: "SPY",
      tradeDay: "2026-12-10",
    });
  });

  it("does not ask for today's count before the session opens", async () => {
    const { repository, run } = setup({
      now: new Date("2026-12-11T14:29:00.000Z"),
    });
    await run();
    expect(repository.waitingWhaleContracts.mock.calls[0]?.[0].checkDayTo).toBe(
      "2026-12-10"
    );
  });

  it("prefers the prints, and keeps waiting while only they have a count", async () => {
    const both = setup({ print: 15_000, waiting: [waitingRow()] });
    await both.run();
    expect(both.attempt()).toMatchObject({
      historyNextOpenInterest: 14_000,
      nextOpenInterest: 15_000,
      nextSource: "prints",
      state: "still_open",
    });
    const early = setup({
      print: 15_000,
      result: answer({ "2026-12-10": 5000 }),
      waiting: [waitingRow()],
    });
    await expect(early.run()).resolves.toMatchObject({ status: "empty" });
    expect(early.attempt()).toMatchObject({
      gradedAt: null,
      historyOpenInterest: 5000,
      nextOpenInterest: null,
      nextSource: null,
      state: "waiting",
    });
  });

  it("keeps the counts of an earlier answer when a later one has no session", async () => {
    const { attempt, run } = setup({
      result: answer({}),
      waiting: [waitingRow({ historyOpenInterest: 5000 })],
    });
    await run();
    expect(attempt()).toMatchObject({
      historyOpenInterest: 5000,
      state: "waiting",
    });
  });

  it("does not take back a count that it held back before", async () => {
    // First answer: no trade-day count, and the check day can still show the old one.
    const first = setup({
      result: answer({ "2026-12-10": 0, "2026-12-11": 5000 }),
      waiting: [waitingRow()],
    });
    await first.run();
    const stored = first.attempt();
    expect(stored).toMatchObject({
      historyNextOpenInterest: null,
      state: "waiting",
    });
    const second = setup({
      result: answer({ "2026-12-10": 5000, "2026-12-11": 5000 }),
      waiting: [waitingRow(stored)],
    });
    await second.run();
    expect(second.attempt()).toMatchObject({
      historyNextOpenInterest: null,
      state: "waiting",
    });
  });

  it("does not end the wait on a history count of 0", async () => {
    const { attempt, run } = setup({
      print: 15_000,
      result: answer({ "2026-12-10": 5000, "2026-12-11": 0 }),
      waiting: [waitingRow()],
    });
    await run();
    expect(attempt()).toMatchObject({
      historyNextOpenInterest: null,
      state: "waiting",
    });
  });

  it("keeps waiting while the history counts another base", async () => {
    const { attempt, run } = setup({
      result: answer({ "2026-12-10": 4000, "2026-12-11": 14_000 }),
      waiting: [waitingRow()],
    });
    await run();
    expect(attempt()).toMatchObject({
      historyOpenInterest: 4000,
      state: "waiting",
    });
  });

  it.each([
    ["no count", undefined, null, null, "no_data"],
    ["a count on the prints only", 15_000, 15_000, "prints", "still_open"],
  ] as const)(
    "ends the wait after some days with %s",
    async (_what, print, nextOpenInterest, nextSource, state) => {
      const { attempt, run } = setup({
        ...(print === undefined ? {} : { print }),
        now: GIVE_UP,
        result: failure("http", 422),
        waiting: [waitingRow()],
      });
      await run();
      expect(WHALE_OI_GIVE_UP_DAYS).toBe(10);
      expect(attempt()).toMatchObject({
        gradedAt: GIVE_UP,
        nextOpenInterest,
        nextSource,
        state,
      });
    }
  );
});

describe("collectWhaleOpenInterest: failures", () => {
  it.each([
    ["a request that is wrong", failure("http", 400)],
    ["an unknown address", failure("http", 404)],
    ["a server error", failure("http", 503)],
    ["a lost connection", failure("http")],
    ["a refused key", failure("auth_failed", 401)],
    ["the provider limit", failure("rate_limited", 429)],
    ["an unknown shape", { body: {}, data: [], ok: true } as const],
  ])(
    "moves the contract to the end of the line on %s and never ends the wait",
    async (_what, result) => {
      const { attempt, request, run } = setup({
        now: GIVE_UP,
        result,
        waiting: [
          waitingRow({ historyOpenInterest: 5000 }),
          waitingRow({ strike: 701 }),
        ],
      });
      const sample = await run();
      expect(sample.status).toBe("unavailable");
      expect(sample.message).toContain("0 asked, 0 graded");
      expect(request).toHaveBeenCalledTimes(1);
      expect(attempt()).toMatchObject({
        gradedAt: null,
        historyOpenInterest: 5000,
        lastAttemptAt: GIVE_UP,
        state: "waiting",
      });
    }
  );

  it.each([failure("reserved"), failure("rate_limited")])(
    "stops without an attempt when the request was not sent",
    async (result) => {
      const { repository, run } = setup({ result, waiting: [waitingRow()] });
      await expect(run()).resolves.toMatchObject({ status: "empty" });
      expect(repository.recordWhaleAttempt).not.toHaveBeenCalled();
    }
  );

  it("does nothing without Quant Data, and stops when the run is aborted", async () => {
    const off = setup({ client: null });
    await expect(off.run()).resolves.toMatchObject({
      message: "QuantData not configured",
      record: false,
    });
    expect(off.repository.whaleContractDays).not.toHaveBeenCalled();
    const aborted = setup({
      signal: AbortSignal.abort(),
      waiting: [waitingRow()],
    });
    await aborted.run();
    expect(aborted.request).not.toHaveBeenCalled();
  });
});

describe("collectWhaleOpenInterest: dry run", () => {
  it("asks for the contracts it found and stores nothing", async () => {
    const { repository, request, run } = setup({
      candidates: [candidate()],
      dryRun: true,
    });
    await expect(run()).resolves.toMatchObject({
      message:
        "1 whale contracts found, 1 asked, 1 graded; SPY 2027-03-19 700 call history: 5000 on 2026-12-10 (prints 5000), 14000 on 2026-12-11 (prints no count)",
    });
    expect(request).toHaveBeenCalledTimes(1);
    const failed = setup({
      candidates: [candidate()],
      dryRun: true,
      result: failure("timeout"),
    });
    await expect(failed.run()).resolves.toMatchObject({
      status: "unavailable",
    });
    for (const double of [repository, failed.repository]) {
      expect(double.insertWhaleContracts).not.toHaveBeenCalled();
      expect(double.recordWhaleAttempt).not.toHaveBeenCalled();
    }
  });
});
