import type { OpenbbMacroOutput } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import { TREASURY_SERIES_IDS, yieldCurveView } from "./yield-curve.ts";

type Series = OpenbbMacroOutput["series"][number];

const series = (id: string, points: Series["points"]): Series => ({
  firstDate: points[0]?.date ?? "2025-01-01",
  frequency: "daily",
  id,
  lastDate: points.at(-1)?.date ?? "2025-01-01",
  name: id,
  pointCount: points.length,
  points,
  source: "federal_reserve",
  unit: "percent",
  updatedAt: new Date("2026-11-27T12:00:00Z"),
});

describe("yield curve view", () => {
  it("orders tenors, compares a year back and measures spreads", () => {
    const view = yieldCurveView([
      series("UST10Y", [
        { date: "2025-11-20", value: 4.4 },
        { date: "2026-11-27", value: 4.1 },
      ]),
      series("UST2Y", [
        { date: "2025-11-26", value: 4.2 },
        { date: "2026-11-27", value: 3.6 },
      ]),
      series("UST3M", [{ date: "2026-11-27", value: 4.3 }]),
      series("OTHER", [{ date: "2026-11-27", value: 1 }]),
    ]);
    expect(view.rows.map((r) => r.tenor)).toEqual(["3M", "2Y", "10Y"]);
    expect(view.rows[1]).toEqual({
      change: expect.closeTo(-0.6, 9),
      latest: 3.6,
      latestDate: "2026-11-27",
      tenor: "2Y",
      yearAgo: 4.2,
    });
    expect(view.rows[0]?.yearAgo).toBeNull();
    expect(view.rows[0]?.change).toBeNull();
    expect(view.spread2s10s).toBeCloseTo(0.5, 9);
    expect(view.spread3m10y).toBeCloseTo(-0.2, 9);
    expect(view.inverted).toBe(true);
    expect(view.timing2s10s.state).toBe("normal");
    expect(view.timing3m10y).toMatchObject({
      daysInState: 0,
      invertedSince: "2026-11-27",
      state: "inverted",
      windowTruncated: true,
    });
  });

  it("surfaces recent post-inversion un-inversion timing across aligned dates", () => {
    const dates = [
      "2026-09-01",
      "2026-09-02",
      "2026-09-03",
      "2026-09-04",
      "2026-09-05",
      "2026-09-08",
      "2026-11-27",
    ];
    const view = yieldCurveView(
      [
        series(
          "UST10Y",
          dates.map((d, i) => ({ date: d, value: i < 5 ? 3.8 : 4.2 }))
        ),
        series(
          "UST2Y",
          dates.map((d, i) => ({ date: d, value: i < 5 ? 4.2 : 3.9 }))
        ),
      ],
      "2026-11-27"
    );
    expect(view.inverted).toBe(false);
    expect(view.timing2s10s).toMatchObject({
      daysSinceUninversion: 80,
      state: "uninverted_recently",
      uninvertedOn: "2026-09-08",
    });
    expect(view.timing3m10y.state).toBe("no_reading");
  });

  it("leaves spreads empty without the tenors and skips empty series", () => {
    const view = yieldCurveView([
      series("UST2Y", []),
      series("UST30Y", [{ date: "2026-11-27", value: 4.7 }]),
    ]);
    expect(view.rows.map((r) => r.tenor)).toEqual(["30Y"]);
    expect(view.spread2s10s).toBeNull();
    expect(view.spread3m10y).toBeNull();
    expect(view.inverted).toBe(false);
    expect(view.timing2s10s.state).toBe("no_reading");
    expect(yieldCurveView([]).timing2s10s.state).toBe("no_reading");
    expect(TREASURY_SERIES_IDS).toHaveLength(8);
  });
});
