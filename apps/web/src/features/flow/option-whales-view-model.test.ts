import type { FlowOptionWhale, FlowOptionWhales } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  WHALE_CAUTION,
  WHALE_RULES_LINE,
  whaleCoverage,
  whaleEmptyLine,
  whaleIncompleteLine,
  whaleMetrics,
  whaleRows,
} from "./option-whales-view-model.ts";

const nextDay = (
  overrides: Partial<FlowOptionWhale["nextDay"]> = {}
): FlowOptionWhale["nextDay"] => ({
  day: "2026-12-11",
  keptShare: null,
  openInterest: null,
  source: null,
  state: "no_data",
  ...overrides,
});

const whale = (overrides: Partial<FlowOptionWhale> = {}): FlowOptionWhale => ({
  contract: "SPY 2027-03-19 700C",
  dte: 99,
  early: false,
  expiry: "2027-03-19",
  nextDay: nextDay(),
  openInterest: 5000,
  otherPremium: 0,
  right: "call",
  sentiment: "bullish",
  strike: 700,
  sweepPremium: 2_000_000,
  sweepSize: 10_000,
  sweeps: 3,
  tradeDay: "2026-12-10",
  ...overrides,
});

const data = (
  whales: FlowOptionWhale[],
  overrides: Partial<FlowOptionWhales> = {}
): FlowOptionWhales => ({
  asOf: "2026-12-14T15:00:00.000Z",
  fromDay: "2026-12-01",
  incompleteDays: [],
  rulesVersion: "flow-whale-rules.v1",
  schemaVersion: "flow-option-whales.v1",
  ticker: "SPY",
  truncated: false,
  whales,
  withinOpenInterest: 12,
  ...overrides,
});

describe("whale view-model", () => {
  it("states the rules and the caution in plain words", () => {
    expect(WHALE_RULES_LINE).toContain("30 to 365 days");
    expect(WHALE_RULES_LINE).toContain("$1");
    expect(WHALE_CAUTION).toContain("can be a hedge");
    expect(WHALE_CAUTION).toContain("no trade advice");
    expect(WHALE_CAUTION).toContain("no proven signal");
  });

  it.each([
    [
      nextDay({
        keptShare: 1,
        openInterest: 15_000,
        source: "prints",
        state: "still_open",
      }),
      "Still open",
      "5,000 → 15,000",
      "success",
    ],
    [
      nextDay({
        keptShare: 0.4,
        openInterest: 9000,
        source: "chain",
        state: "partly_open",
      }),
      "Partly open",
      "5,000 → 9,000 (chain), 40% left",
      "warning",
    ],
    [
      nextDay({
        keptShare: 0,
        openInterest: 5000,
        source: "prints",
        state: "gone",
      }),
      "Gone",
      "5,000 → 5,000",
      "neutral",
    ],
    [nextDay({ state: "waiting" }), "Waiting", "Check on Dec 11", "neutral"],
    [nextDay(), "No data", "No open interest for Dec 11", "neutral"],
  ] as const)("shows the next-day result %#", (result, label, detail, tone) => {
    expect(whaleRows(data([whale({ nextDay: result })]))[0]).toMatchObject({
      result: label,
      resultDetail: detail,
      resultTone: tone,
    });
  });

  it("formats the contract columns", () => {
    const [full, sparse] = whaleRows(
      data([
        whale(),
        whale({
          dte: 200,
          early: true,
          openInterest: null,
          otherPremium: 300_000,
          sentiment: "neutral",
          sweeps: 1,
        }),
      ])
    );
    expect(full).toMatchObject({
      contract: "SPY 2027-03-19 700C",
      day: "Dec 10",
      direction: "Bullish",
      expiration: "99 days",
      expirationDetail: "",
      premiumDetail: "3 sweeps",
      size: "10,000",
      sizeDetail: "open interest 5,000",
    });
    expect(sparse).toMatchObject({
      direction: "Mixed",
      expirationDetail: "6 months or more: can lose before it gains",
      premiumDetail: "1 sweep, $300K not sweeps",
      result: "Not checked",
      resultDetail: "Open interest not reported",
      sizeDetail: "open interest not reported",
    });
  });

  it.each([
    [0.9999, "99% left"],
    [0.0001, "1% left"],
  ])(
    "never rounds a partly open share of %d to all or nothing",
    (keptShare, text) => {
      const result = nextDay({
        keptShare,
        openInterest: 9000,
        source: "prints",
        state: "partly_open",
      });
      expect(
        whaleRows(data([whale({ nextDay: result })]))[0]?.resultDetail
      ).toContain(text);
    }
  );

  it("counts checked contracts per result and unchecked ones apart", () => {
    const metrics = whaleMetrics(
      data([
        whale(),
        whale({ nextDay: nextDay({ state: "waiting" }) }),
        whale({ openInterest: null }),
      ])
    );
    expect(metrics.map((metric) => [metric.label, metric.value])).toEqual([
      ["Whale contracts", "2"],
      ["Still open", "0"],
      ["Partly open", "0"],
      ["Gone", "0"],
      ["Waiting", "1"],
      ["No data", "1"],
      ["Not checked", "1"],
    ]);
  });

  it("says what the list covers and leaves out", () => {
    expect(whaleCoverage(data([]))).toContain("SPY since Dec 1. 12 more");
    expect(whaleCoverage(data([]))).not.toContain("cut");
    expect(whaleCoverage(data([], { truncated: true }))).toContain(
      "The list is cut"
    );
    expect(whaleIncompleteLine(data([]))).toBeNull();
    expect(
      whaleIncompleteLine(
        data([], { incompleteDays: ["2026-12-09", "2026-12-10"] })
      )
    ).toContain("Dec 9, Dec 10");
    expect(whaleEmptyLine("SPX")).toContain("no SPX sweeps");
    expect(whaleEmptyLine("NVDA")).toContain("No NVDA contract");
  });
});
