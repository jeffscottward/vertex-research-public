import type {
  FlowOptionDayOpenInterestRecord,
  FlowOptionGapRecord,
  FlowWhaleCandidateRecord,
  OptionChainOpenInterestRow,
} from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import {
  FLOW_OPTION_WHALES_MAX_ROWS,
  FlowOptionWhalesInputSchema,
  FlowOptionWhalesSchema,
} from "../../contracts/flow.ts";
import {
  FLOW_WHALE_CANDIDATE_LIMIT,
  readFlowOptionWhales,
} from "./flow-option-whales.ts";

// Monday 2026-12-14, 10:00 New York.
const NOW = new Date("2026-12-14T15:00:00.000Z");

const row = (
  overrides: Partial<FlowWhaleCandidateRecord> = {}
): FlowWhaleCandidateRecord => ({
  bearishPremium: 200_000,
  bullishPremium: 1_800_000,
  expiry: "2027-03-19",
  openInterest: 5000,
  otherPremium: 300_000,
  right: "call",
  strike: 700,
  sweepPremium: 2_000_000,
  sweepSize: 10_000,
  sweeps: 3,
  tradeDay: "2026-12-10",
  ...overrides,
});

const repositories = (
  candidates: readonly FlowWhaleCandidateRecord[],
  prints: readonly FlowOptionDayOpenInterestRecord[] = [],
  chain: readonly OptionChainOpenInterestRow[] = [],
  gaps: readonly FlowOptionGapRecord[] = []
) => ({
  chain: { readOpenInterest: vi.fn(async () => [...chain]) },
  flow: {
    optionGaps: vi.fn(async () => [...gaps]),
    readOptionDayOpenInterest: vi.fn(async () => [...prints]),
    readWhaleCandidates: vi.fn(async () => [...candidates]),
  },
});

describe("readFlowOptionWhales", () => {
  it("lists whales with the next-day result from the prints, else the chain", async () => {
    const contract = { expiry: "2027-03-19", right: "call" as const };
    const double = repositories(
      [
        row(),
        row({
          bearishPremium: 1_500_000,
          bullishPremium: 500_000,
          strike: 710,
        }),
        row({
          bearishPremium: 1_000_000,
          bullishPremium: 1_000_000,
          openInterest: null,
          right: "put",
          strike: 650,
        }),
        row({ sweepSize: 5000, strike: 720 }),
        row({ expiry: "2027-06-08", strike: 730 }),
      ],
      // The value of the trade day itself and of another right must not be used.
      [
        { ...contract, day: "2026-12-10", openInterest: 5000, strike: 700 },
        { ...contract, day: "2026-12-11", openInterest: 15_000, strike: 700 },
        {
          ...contract,
          day: "2026-12-11",
          openInterest: 1,
          right: "put",
          strike: 710,
        },
      ],
      [
        {
          ...contract,
          openInterest: 5000,
          strike: 710,
          tradingDay: "2026-12-10",
        },
        {
          ...contract,
          openInterest: 9000,
          strike: 710,
          tradingDay: "2026-12-11",
        },
      ]
    );
    const result = await readFlowOptionWhales(double, { ticker: "SPX" }, NOW);

    expect(FlowOptionWhalesSchema.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      fromDay: "2026-12-01",
      incompleteDays: [],
      ticker: "SPX",
      truncated: false,
      withinOpenInterest: 1,
    });
    expect(
      result.whales.map((whale) => [
        whale.contract,
        whale.openInterest,
        whale.sentiment,
        whale.nextDay.state,
        whale.nextDay.source,
        whale.early,
      ])
    ).toEqual([
      ["SPX 2027-03-19 700C", 5000, "bullish", "still_open", "prints", false],
      ["SPX 2027-03-19 710C", 5000, "bearish", "partly_open", "chain", false],
      ["SPX 2027-03-19 650P", null, "neutral", "no_data", null, false],
      ["SPX 2027-06-08 730C", 5000, "bullish", "no_data", null, true],
    ]);
    expect(double.flow.readWhaleCandidates).toHaveBeenCalledWith({
      from: new Date("2026-12-01T05:00:00.000Z"),
      limit: FLOW_WHALE_CANDIDATE_LIMIT,
      maxDte: 365,
      minDte: 30,
      minSweepPremium: 1_000_000,
      symbol: "ES",
      to: new Date(NOW.getTime() + 1),
    });
    expect(double.flow.readOptionDayOpenInterest).toHaveBeenCalledWith(
      expect.objectContaining({
        expiries: ["2027-03-19", "2027-06-08"],
        strikes: [700, 710, 650, 730],
        symbol: "ES",
      })
    );
    expect(double.chain.readOpenInterest).toHaveBeenCalledWith(
      expect.objectContaining({
        tradingDays: ["2026-12-10", "2026-12-11"],
        underlying: "SPX",
      })
    );
  });

  it("marks 180 days or more to expiration as early", async () => {
    const result = await readFlowOptionWhales(
      repositories([
        row({ expiry: "2027-06-07" }),
        row({ expiry: "2027-06-08" }),
      ]),
      { ticker: "SPY" },
      NOW
    );
    expect(result.whales.map((whale) => [whale.dte, whale.early])).toEqual([
      [179, false],
      [180, true],
    ]);
  });

  it("works without prints and without a chain repository", async () => {
    const { flow } = repositories([]);
    await expect(
      readFlowOptionWhales({ chain: undefined, flow }, { ticker: "NVDA" }, NOW)
    ).resolves.toMatchObject({
      truncated: false,
      whales: [],
      withinOpenInterest: 0,
    });
  });

  it.each([
    ["SPY", "2026-12-14T21:14:00.000Z", "waiting"],
    ["SPY", "2026-12-14T21:15:00.000Z", "no_data"],
    ["NVDA", "2026-12-14T20:59:00.000Z", "waiting"],
    ["NVDA", "2026-12-14T21:00:00.000Z", "no_data"],
  ] as const)(
    "waits for the option close of %s (%s: %s)",
    async (ticker, now, state) => {
      const result = await readFlowOptionWhales(
        repositories([row({ tradeDay: "2026-12-11" })]),
        { ticker },
        new Date(now)
      );
      expect(result.whales[0]?.nextDay).toMatchObject({
        day: "2026-12-14",
        state,
      });
    }
  );

  it("names the trading days with unread print ranges", async () => {
    const gap = (startTime: string, endTime: string): FlowOptionGapRecord => ({
      createdAt: NOW,
      endTime: new Date(endTime),
      startTime: new Date(startTime),
      symbol: "SPY",
    });
    const result = await readFlowOptionWhales(
      repositories(
        [],
        [],
        [],
        [
          // Friday to Monday: the weekend has no prints to miss.
          gap("2026-12-11T15:00:00.000Z", "2026-12-14T14:15:00.000Z"),
          // 23:30 New York on 2026-12-09 to 00:30 on 2026-12-10.
          gap("2026-12-10T04:30:00.000Z", "2026-12-10T05:30:00.000Z"),
          // One starts before the first day of the read, one ends before it.
          gap("2026-11-29T15:00:00.000Z", "2026-12-01T16:00:00.000Z"),
          gap("2026-11-20T15:00:00.000Z", "2026-11-20T16:00:00.000Z"),
        ]
      ),
      { ticker: "SPY" },
      NOW
    );
    expect(result.incompleteDays).toEqual([
      "2026-12-01",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-14",
    ]);
  });

  it("says when rows are cut", async () => {
    const many = Array.from(
      { length: FLOW_OPTION_WHALES_MAX_ROWS + 1 },
      (_, index) => row({ strike: 100 + index })
    );
    const cut = await readFlowOptionWhales(
      repositories(many),
      { ticker: "SPY" },
      NOW
    );
    expect(cut.whales).toHaveLength(FLOW_OPTION_WHALES_MAX_ROWS);
    expect(cut.truncated).toBe(true);

    const full = Array.from({ length: FLOW_WHALE_CANDIDATE_LIMIT }, () =>
      row({ sweepSize: 1 })
    );
    await expect(
      readFlowOptionWhales(repositories(full), { ticker: "SPY" }, NOW)
    ).resolves.toMatchObject({ truncated: true, whales: [] });
  });

  it("defaults to SPY and refuses unknown fields", () => {
    expect(FlowOptionWhalesInputSchema.parse({})).toEqual({ ticker: "SPY" });
    expect(FlowOptionWhalesInputSchema.safeParse({ days: 3 }).success).toBe(
      false
    );
  });
});
