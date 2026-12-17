import { describe, expect, it } from "vitest";

import {
  screen52WeekSeries,
  screenWeek52WindowStats,
  WEEK52_DEFAULTS,
  WEEK52_SORT_BY,
  type Week52WindowInput,
} from "./week52-screen.ts";

const makeStat = (
  overrides: Partial<Week52WindowInput> & { symbol: string }
): Week52WindowInput => ({
  asOf: "2026-12-10",
  avgVolume20: 1_000_000,
  barCount: 252,
  close: 180,
  high52: 200,
  latestVolume: 1_500_000,
  low52: 100,
  ...overrides,
});

describe("screenWeek52WindowStats", () => {
  it("filters by minPctAboveLow and maxPctBelowHigh on raw floats and sorts deterministically", () => {
    expect(WEEK52_SORT_BY).toEqual(["volume", "pctAboveLow", "pctBelowHigh"]);
    expect(WEEK52_DEFAULTS.minPctAboveLow).toBe(70);

    const universe: Week52WindowInput[] = [
      // Ties on volume, pctAboveLow, pctBelowHigh -> ASCII symbol order (AAA before BBB)
      makeStat({
        asOf: "2026-12-11",
        close: 180,
        high52: 200,
        latestVolume: 2_000_000,
        low52: 100,
        symbol: "BBB",
      }),
      makeStat({
        asOf: "2026-12-10",
        close: 180,
        high52: 200,
        latestVolume: 2_000_000,
        low52: 100,
        symbol: "AAA",
      }),
      // Same volume as AAA/BBB, higher pctAboveLow (90% vs 80%) -> wins tie-break
      makeStat({
        close: 190,
        high52: 200,
        latestVolume: 2_000_000,
        low52: 100,
        symbol: "CCC",
      }),
      // Same volume and pctAboveLow as AAA (80%), lower pctBelowHigh (5% vs 10%)
      makeStat({
        close: 180,
        high52: 189.473_684,
        latestVolume: 2_000_000,
        low52: 100,
        symbol: "DDD",
      }),
      // Null volume sorts after non-null volume
      makeStat({
        avgVolume20: null,
        close: 195,
        high52: 200,
        latestVolume: null,
        low52: 100,
        symbol: "NOVOL1",
      }),
      makeStat({
        avgVolume20: null,
        close: 195,
        high52: 200,
        latestVolume: null,
        low52: 100,
        symbol: "NOVOL2",
      }),
      // Below minPctAboveLow (60% < 70%) -> filtered out
      makeStat({ close: 160, high52: 200, low52: 100, symbol: "LOW" }),
      // Too few bars -> skipped
      makeStat({ barCount: 10, symbol: "SHORT" }),
      // Invalid prices (close > high52) -> skipped
      makeStat({ close: 210, high52: 200, low52: 100, symbol: "BAD" }),
    ];

    const byVol = screenWeek52WindowStats(universe, { limit: 10 });
    expect(byVol.universeSize).toBe(9);
    expect(byVol.skippedShortSeries).toBe(2);
    expect(byVol.matchedCount).toBe(6);
    expect(byVol.asOf).toBe("2026-12-11");
    expect(byVol.rows.map((row) => row.symbol)).toEqual([
      "CCC",
      "DDD",
      "AAA",
      "BBB",
      "NOVOL1",
      "NOVOL2",
    ]);

    const byAboveLow = screenWeek52WindowStats(universe, {
      sortBy: "pctAboveLow",
    });
    expect(byAboveLow.rows.map((row) => row.symbol)).toEqual([
      "NOVOL1",
      "NOVOL2",
      "CCC",
      "DDD",
      "AAA",
      "BBB",
    ]);

    const byBelowHigh = screenWeek52WindowStats(universe, {
      maxPctBelowHigh: 6,
      sortBy: "pctBelowHigh",
    });
    // DDD rawPctBelowHigh is 4.9999999% vs CCC 5.0% -> proves unrounded float sort
    expect(byBelowHigh.rows.map((row) => row.symbol)).toEqual([
      "NOVOL1",
      "NOVOL2",
      "DDD",
      "CCC",
    ]);
  });

  it("handles flat 52-week range (high52 === low52), empty universe, and limit slicing", () => {
    const empty = screenWeek52WindowStats([]);
    expect(empty.rows).toEqual([]);
    expect(empty.asOf).toBeNull();
    expect(empty.matchedCount).toBe(0);

    const flat = screenWeek52WindowStats(
      [
        makeStat({
          asOf: "",
          close: 100,
          high52: 100,
          latestVolume: 500,
          low52: 100,
          symbol: "FLAT",
        }),
        makeStat({
          close: 100,
          high52: 100,
          latestVolume: 600,
          low52: 100,
          symbol: "FLAT2",
        }),
      ],
      { limit: 1, minPctAboveLow: 0, sortBy: "pctBelowHigh" }
    );
    expect(flat.matchedCount).toBe(2);
    expect(flat.rows).toHaveLength(1);
    expect(flat.rows[0]?.symbol).toBe("FLAT2");
    expect(flat.rows[0]?.rangePositionPct).toBeNull();
  });

  it("covers all secondary comparator branches for pctAboveLow, pctBelowHigh, and volume", () => {
    const a = makeStat({
      close: 180,
      high52: 200,
      latestVolume: 1000,
      low52: 100,
      symbol: "B",
    });
    const b = makeStat({
      close: 180,
      high52: 200,
      latestVolume: null,
      low52: 100,
      symbol: "A",
    });
    expect(
      screenWeek52WindowStats([b, a], { sortBy: "pctAboveLow" }).rows.map(
        (r) => r.symbol
      )
    ).toEqual(["B", "A"]);
    expect(
      screenWeek52WindowStats([a, b], { sortBy: "pctAboveLow" }).rows.map(
        (r) => r.symbol
      )
    ).toEqual(["B", "A"]);
    expect(
      screenWeek52WindowStats([b, a], { sortBy: "pctBelowHigh" }).rows.map(
        (r) => r.symbol
      )
    ).toEqual(["B", "A"]);
    expect(
      screenWeek52WindowStats([a, b], { sortBy: "volume" }).rows.map(
        (r) => r.symbol
      )
    ).toEqual(["B", "A"]);
    // Identical symbols (0 tie-break)
    expect(
      screenWeek52WindowStats([a, a], { sortBy: "volume" }).rows
    ).toHaveLength(2);
    // Reverse ASCII order check
    const c = makeStat({
      close: 180,
      high52: 200,
      latestVolume: 1000,
      low52: 100,
      symbol: "A",
    });
    expect(
      screenWeek52WindowStats([c, a], { sortBy: "volume" }).rows.map(
        (r) => r.symbol
      )
    ).toEqual(["A", "B"]);
  });
});

describe("screen52WeekSeries", () => {
  it("computes trailing 52-week stats from arrays with optional highs/lows/volumes", () => {
    const closes = Array.from({ length: 30 }, (_, i) => 100 + i * 3);
    const highs = closes.map((c) => c + 2);
    const lows = closes.map((c) => c - 2);
    const volumes = closes.map((_, i) => 500_000 + i * 10_000);
    const result = screen52WeekSeries(
      [
        { asOf: "2026-12-10", closes, highs, lows, symbol: "LEAD", volumes },
        { closes: [...closes, Number.NaN], symbol: "CLOSE_ONLY" },
        { closes: [100, 102], symbol: "TINY" },
        { closes: [], symbol: "EMPTY" },
      ],
      { minBars: 20, minPctAboveLow: 70, window: 252 }
    );
    expect(result.universeSize).toBe(4);
    expect(result.skippedShortSeries).toBe(2);
    expect(result.matchedCount).toBe(2);
    expect(result.rows[0]?.symbol).toBe("LEAD");
    expect(result.rows[0]?.latestVolume).toBe(790_000);
    expect(result.rows[1]?.symbol).toBe("CLOSE_ONLY");
    expect(result.rows[1]?.latestVolume).toBeNull();
    expect(result.rows[1]?.avgVolume20).toBeNull();

    const defaults = screen52WeekSeries([
      { asOf: "2026-12-10", closes, highs, lows, symbol: "LEAD", volumes },
    ]);
    expect(defaults.rows[0]?.symbol).toBe("LEAD");

    // Trailing-window parity with Postgres `avg(v) filter (where rn <= 20)`:
    // volumes present only before the trailing 20 sessions must not leak into avgVolume20.
    const trailingNullVols = closes.map((_, i) => (i < 10 ? 500_000 : null));
    const trailingNull = screen52WeekSeries(
      [
        {
          asOf: "2026-12-10",
          closes,
          highs,
          lows,
          symbol: "STALEVOL",
          volumes: trailingNullVols,
        },
      ],
      { minBars: 20, minPctAboveLow: 70, volumeWindow: 20 }
    );
    expect(trailingNull.rows[0]?.latestVolume).toBeNull();
    expect(trailingNull.rows[0]?.avgVolume20).toBeNull();
  });
});
