import { describe, expect, it } from "vitest";

import { plannerBarsFromYahoo, plannerChartUrl } from "./yahoo-chart.ts";

const chart = (result: unknown) => ({ chart: { result } });

describe("planner Yahoo chart", () => {
  it("asks for extended hours in 5-minute bars", () => {
    expect(plannerChartUrl("BRK.B", "plan")).toBe(
      "https://query1.finance.yahoo.com/v8/finance/chart/BRK-B?range=60d&interval=5m&includePrePost=true"
    );
    expect(plannerChartUrl("AAPL", "gappers")).toContain("range=1mo&");
  });

  it("reads bars in time order, drops rows without a price and reads a missing volume as 0", () => {
    expect(
      plannerBarsFromYahoo(
        chart([
          {
            indicators: {
              quote: [
                {
                  close: [2, null, 1, 1],
                  high: [2, 1, 1, null],
                  low: [2, 1, 1],
                  open: [2, 1, 1],
                  volume: [5, 5, null],
                },
              ],
            },
            timestamp: [200, 150, 100, 300, 400],
          },
        ])
      )
    ).toEqual([
      { c: 1, h: 1, l: 1, o: 1, source: "yahoo", t: 100_000, v: 0 },
      { c: 2, h: 2, l: 2, o: 2, source: "yahoo", t: 200_000, v: 5 },
    ]);
  });

  it("is null for a document without bars", () => {
    const quote = { close: [], high: [], low: [], open: [], volume: [] };
    expect(
      plannerBarsFromYahoo(
        chart([{ indicators: { quote: [quote] }, timestamp: [] }])
      )
    ).toBeNull();
    for (const raw of [null, chart(null), chart([]), chart([{ meta: {} }])])
      expect(plannerBarsFromYahoo(raw)).toBeNull();
  });
});
