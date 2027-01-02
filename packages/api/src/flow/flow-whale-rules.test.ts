import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  classifyWhale,
  FLOW_WHALE_RULES,
  FLOW_WHALE_RULES_VERSION,
  type FlowWhaleCandidate,
  type FlowWhaleNextDayInput,
  reportedOpenInterest,
  whaleCheckDay,
  whaleDte,
  whaleHistoryCounts,
  whaleNextDay,
} from "./flow-whale-rules.ts";

const candidate = (
  overrides: Partial<FlowWhaleCandidate> = {}
): FlowWhaleCandidate => ({
  dte: 90,
  openInterest: 5000,
  sweepPremium: 2_000_000,
  sweepSize: 10_000,
  ...overrides,
});

describe("classifyWhale", () => {
  it.each([
    [999_999, "none"],
    [999_999.99, "none"],
    [1_000_000, "whale"],
  ])("size: sweep premium %d is %s", (sweepPremium, expected) => {
    expect(classifyWhale(candidate({ sweepPremium }))).toBe(expected);
  });

  it.each([
    [29, "none"],
    [30, "whale"],
    [365, "whale"],
    [366, "none"],
  ])("time: %d days to expiration is %s", (dte, expected) => {
    expect(classifyWhale(candidate({ dte }))).toBe(expected);
  });

  it.each([
    [4999, "none"],
    [5000, "none"],
    [5001, "whale"],
  ])(
    "new position: size %d against open interest 5,000 is %s",
    (sweepSize, expected) => {
      expect(classifyWhale(candidate({ sweepSize }))).toBe(expected);
    }
  );

  it.each([null, 0])(
    "keeps open interest %s as unconfirmed",
    (openInterest) => {
      expect(classifyWhale(candidate({ openInterest }))).toBe("unconfirmed");
    }
  );
});

describe("reportedOpenInterest", () => {
  it.each([
    [undefined, null],
    [null, null],
    [0, null],
    [-1, null],
    [Number.NaN, null],
    [1, 1],
  ])("reads %s as %s", (value, expected) => {
    expect(reportedOpenInterest(value)).toBe(expected);
  });
});

describe("trade dates", () => {
  it("counts calendar days across a year end and a clock change", () => {
    expect(whaleDte("2026-12-31", "2027-01-30")).toBe(30);
    expect(whaleDte("2026-03-01", "2026-03-31")).toBe(30);
    expect(whaleDte("2026-12-31", "2027-12-31")).toBe(365);
  });

  it("skips weekends and NYSE holidays", () => {
    expect(whaleCheckDay("2026-12-29")).toBe("2026-12-30");
    expect(whaleCheckDay("2026-12-31")).toBe("2027-01-04");
    expect(whaleCheckDay("2026-12-24")).toBe("2026-12-28");
  });
});

describe("whaleNextDay", () => {
  // Thursday 2026-12-10; the next day is Friday 2026-12-11, options close at 16:15 New York.
  const input = (
    overrides: Partial<FlowWhaleNextDayInput> = {}
  ): FlowWhaleNextDayInput => ({
    chainOpenInterest: null,
    chainTradeDayOpenInterest: 5000,
    clock: { day: "2026-12-14", minute: 600 },
    closeMinute: 975,
    historyOpenInterest: null,
    historyTradeDayOpenInterest: null,
    openInterest: 5000,
    printOpenInterest: null,
    sweepSize: 10_000,
    tradeDay: "2026-12-10",
    ...overrides,
  });

  it.each([
    [20_000, "still_open", 1.5],
    [15_000, "still_open", 1],
    [14_999, "partly_open", 0.9999],
    [9000, "partly_open", 0.4],
    [5001, "partly_open", 0.0001],
    [5000, "gone", 0],
    [4000, "gone", -0.1],
  ])(
    "reads next-day open interest %d as %s",
    (printOpenInterest, state, keptShare) => {
      expect(whaleNextDay(input({ printOpenInterest }))).toEqual({
        day: "2026-12-11",
        keptShare,
        openInterest: printOpenInterest,
        source: "prints",
        state,
      });
    }
  );

  it("uses the chain when no print reports open interest, and prints first", () => {
    expect(
      whaleNextDay(input({ chainOpenInterest: 9000, printOpenInterest: 0 }))
    ).toMatchObject({ source: "chain", state: "partly_open" });
    expect(
      whaleNextDay(
        input({ chainOpenInterest: 4000, printOpenInterest: 15_000 })
      )
    ).toMatchObject({ source: "prints", state: "still_open" });
  });

  it.each([
    ["repeats the base", 5000, 5000],
    ["repeats another old value", 4000, 4000],
    ["has no trade-day value to compare", 9000, null],
  ])(
    "does not use a chain that %s",
    (_why, chainOpenInterest, chainTradeDayOpenInterest) => {
      expect(
        whaleNextDay(input({ chainOpenInterest, chainTradeDayOpenInterest }))
      ).toEqual({
        day: "2026-12-11",
        keptShare: null,
        openInterest: null,
        source: null,
        state: "no_data",
      });
    }
  );

  it("uses the daily history after the prints and before the chain", () => {
    const history = {
      chainOpenInterest: 4000,
      historyOpenInterest: 9000,
      historyTradeDayOpenInterest: 5000,
    };
    expect(whaleNextDay(input(history))).toEqual({
      day: "2026-12-11",
      keptShare: 0.4,
      openInterest: 9000,
      source: "history",
      state: "partly_open",
    });
    expect(
      whaleNextDay(input({ ...history, printOpenInterest: 15_000 }))
    ).toMatchObject({ source: "prints", state: "still_open" });
  });

  it("accepts a history count equal to the base as gone", () => {
    expect(
      whaleNextDay(
        input({ historyOpenInterest: 5000, historyTradeDayOpenInterest: 5000 })
      )
    ).toMatchObject({ source: "history", state: "gone" });
  });

  it.each([
    ["counts another base on the trade day", 9000, 4000, 5000],
    ["has no trade-day count", 9000, null, 5000],
    ["reports 0", 0, 5000, 5000],
    ["has no base to compare", 9000, 5000, null],
  ])(
    "does not use a history that %s",
    (_why, historyOpenInterest, historyTradeDayOpenInterest, openInterest) => {
      expect(
        whaleNextDay(
          input({
            historyOpenInterest,
            historyTradeDayOpenInterest,
            openInterest,
          })
        )
      ).toMatchObject({ openInterest: null, source: null, state: "no_data" });
    }
  );

  it.each([
    ["the trade day", { day: "2026-12-10", minute: 1000 }, "waiting"],
    [
      "the next day before the close",
      { day: "2026-12-11", minute: 974 },
      "waiting",
    ],
    [
      "the close of the next day",
      { day: "2026-12-11", minute: 975 },
      "no_data",
    ],
    ["a later day", { day: "2026-12-12", minute: 0 }, "no_data"],
  ])(
    "without a next-day value on %s the state is %s",
    (_when, clock, state) => {
      expect(whaleNextDay(input({ clock })).state).toBe(state);
    }
  );

  it("closes the wait three hours earlier on an early close", () => {
    const early = { tradeDay: "2026-12-23" };
    expect(
      whaleNextDay(
        input({ ...early, clock: { day: "2026-12-24", minute: 794 } })
      ).state
    ).toBe("waiting");
    expect(
      whaleNextDay(
        input({ ...early, clock: { day: "2026-12-24", minute: 795 } })
      ).state
    ).toBe("no_data");
  });

  it.each([null, 0])(
    "has no data when the base open interest is %s",
    (openInterest) => {
      const clock = { day: "2026-12-10", minute: 900 };
      expect(whaleNextDay(input({ clock, openInterest }))).toMatchObject({
        openInterest: null,
        source: null,
        state: "no_data",
      });
      expect(
        whaleNextDay(input({ openInterest, printOpenInterest: 7000 }))
      ).toMatchObject({
        openInterest: 7000,
        source: "prints",
        state: "no_data",
      });
      expect(
        whaleNextDay(input({ chainOpenInterest: 7000, openInterest }))
      ).toMatchObject({
        openInterest: null,
        source: null,
        state: "no_data",
      });
    }
  );
});

describe("whaleHistoryCounts", () => {
  const counts = (entries: readonly [string, number][]) =>
    whaleHistoryCounts(new Map(entries), "2026-12-10");

  it("takes the trade day and the next trading day", () => {
    expect(
      counts([
        ["2026-12-09", 1],
        ["2026-12-10", 5000],
        ["2026-12-11", 9000],
      ])
    ).toEqual({ nextOpenInterest: 9000, tradeDayOpenInterest: 5000 });
  });

  it("waits for a later session before it believes an unchanged count", () => {
    const same: [string, number][] = [
      ["2026-12-10", 5000],
      ["2026-12-11", 5000],
    ];
    expect(counts(same).nextOpenInterest).toBeNull();
    expect(counts([...same, ["2026-12-14", 5000]]).nextOpenInterest).toBe(5000);
  });

  it.each([
    ["is missing", []],
    ["is 0", [["2026-12-10", 0]]],
  ] as [string, [string, number][]][])(
    "waits for a later session when the trade-day count %s",
    (_what, tradeDay) => {
      const entries: [string, number][] = [...tradeDay, ["2026-12-11", 5000]];
      expect(counts(entries)).toEqual({
        nextOpenInterest: null,
        tradeDayOpenInterest: null,
      });
      expect(counts([...entries, ["2026-12-14", 6000]]).nextOpenInterest).toBe(
        5000
      );
    }
  );

  it("reads a check-day count of 0 as not reported", () => {
    expect(
      counts([
        ["2026-12-10", 5000],
        ["2026-12-11", 0],
        ["2026-12-14", 0],
      ]).nextOpenInterest
    ).toBeNull();
  });

  it("has no counts without the sessions", () => {
    expect(counts([["2026-12-09", 1]])).toEqual({
      nextOpenInterest: null,
      tradeDayOpenInterest: null,
    });
  });
});

describe("history test", () => {
  it("uses the same limits and rules version as the page", () => {
    const study = readFileSync(
      new URL(
        "../../../../research/backtests/whale-flow/run.py",
        import.meta.url
      ),
      "utf8"
    );
    const constant = (name: string) =>
      new RegExp(`^${name} = (.+)$`, "mu")
        .exec(study)?.[1]
        ?.replaceAll("_", "");
    expect(constant("MIN_PREMIUM")).toBe(String(FLOW_WHALE_RULES.minPremium));
    expect(constant("MIN_DTE")).toBe(String(FLOW_WHALE_RULES.minDte));
    expect(constant("MAX_DTE")).toBe(String(FLOW_WHALE_RULES.maxDte));
    expect(constant("RULES_VERSION")).toBe(`"${FLOW_WHALE_RULES_VERSION}"`);
  });
});
