import { describe, expect, it } from "vitest";

import {
  BUFFETT_PROXY_NOTE,
  MACRO_SENTIMENT_RESEARCH_GRADE,
  MACRO_SENTIMENT_RESEARCH_ONLY_NOTE,
  MacroSentimentOutputSchema,
  NAAIM_PUBLIC_DELAY_DAYS,
  NAAIM_PUBLIC_DELAY_NOTE,
  YIELD_CURVE_TIMING_CONTEXT_NOTE,
} from "./contracts/macro-sentiment.ts";
import type { OpenbbMacroOutput } from "./contracts/openbb.ts";
import {
  computeMacroSentimentReadouts,
  computeYieldCurveTiming,
  unavailableMacroSentimentReadouts,
} from "./macro-sentiment-readouts.ts";

type Series = OpenbbMacroOutput["series"][number];

const AS_OF = "2026-12-17";
const UPDATED = new Date("2026-12-17T12:00:00.000Z");

const makeSeries = (
  id: string,
  points: readonly (readonly [string, number])[],
  updatedAt: Date | string = UPDATED
): Series => ({
  firstDate: points[0]?.[0] ?? "2026-01-01",
  frequency: "daily",
  id,
  lastDate: points.at(-1)?.[0] ?? "2026-01-01",
  name: id,
  pointCount: points.length,
  points: points.map(([date, value]) => ({ date, value })),
  source: id.startsWith("NAAIM_") ? "naaim" : "fred",
  unit: "percent",
  updatedAt: updatedAt as Date,
});

const quarterlyRange = (
  count: number,
  fn: (index: number) => number
): [string, number][] => {
  const out: [string, number][] = [];
  let year = 2015;
  let month = 1;
  for (let i = 0; i < count; i += 1) {
    out.push([`${year}-${String(month).padStart(2, "0")}-01`, fn(i)]);
    month += 3;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
};

describe("computeYieldCurveTiming", () => {
  it("handles empty and future-only series as no_reading", () => {
    const empty = computeYieldCurveTiming([], AS_OF);
    expect(empty.state).toBe("no_reading");
    expect(empty.latestSpread).toBeNull();
    expect(
      computeYieldCurveTiming([{ date: "2026-12-20", value: -0.5 }], AS_OF)
        .state
    ).toBe("no_reading");
  });

  it("tracks active inversion and window truncation", () => {
    const truncated = computeYieldCurveTiming(
      [
        { date: "2026-12-10", value: -0.2 },
        { date: "2026-12-15", value: -0.15 },
      ],
      AS_OF,
      "2026-12-17T00:00:00.000Z"
    );
    expect(truncated).toMatchObject({
      daysInState: 5,
      invertedSince: "2026-12-10",
      latestDate: "2026-12-15",
      latestSpread: -0.15,
      stale: false,
      state: "inverted",
      windowTruncated: true,
    });

    const bounded = computeYieldCurveTiming(
      [
        { date: "2026-12-01", value: 0.1 },
        { date: "2026-12-02", value: -0.05 },
        { date: "2026-12-04", value: -0.1 },
      ],
      AS_OF
    );
    expect(bounded).toMatchObject({
      daysInState: 2,
      invertedSince: "2026-12-02",
      stale: true,
      state: "inverted",
      windowTruncated: false,
    });
  });

  it("detects uninverted_recently only after >= 5 negative sessions and ignores 1-day dips", () => {
    const oneDayDip = computeYieldCurveTiming(
      [
        { date: "2026-12-01", value: 0.2 },
        { date: "2026-12-02", value: -0.01 },
        { date: "2026-12-15", value: 0.25 },
      ],
      AS_OF
    );
    expect(oneDayDip).toMatchObject({
      state: "normal",
      uninvertedOn: null,
    });

    const recentUninversion = computeYieldCurveTiming(
      [
        { date: "2026-08-03", value: -0.3 },
        { date: "2026-08-04", value: -0.25 },
        { date: "2026-08-05", value: -0.2 },
        { date: "2026-08-06", value: -0.1 },
        { date: "2026-08-07", value: -0.05 },
        { date: "2026-08-10", value: 0.02 },
        { date: "2026-12-16", value: 0.42 },
      ],
      AS_OF
    );
    expect(recentUninversion).toMatchObject({
      daysSinceUninversion: 128,
      latestSpread: 0.42,
      stale: false,
      state: "uninverted_recently",
      uninvertedOn: "2026-08-10",
    });

    // Un-inversion older than 365 days resolves to "normal" while retaining uninvertedOn context.
    const oldUninversion = computeYieldCurveTiming(
      [
        { date: "2024-08-01", value: -0.2 },
        { date: "2024-08-02", value: -0.2 },
        { date: "2024-08-03", value: -0.2 },
        { date: "2024-08-04", value: -0.2 },
        { date: "2024-08-05", value: -0.2 },
        { date: "2024-08-06", value: 0.05 },
        { date: "2026-12-16", value: 0.5 },
      ],
      AS_OF
    );
    expect(oldUninversion).toMatchObject({
      state: "normal",
      uninvertedOn: "2024-08-06",
    });
  });
});

describe("computeMacroSentimentReadouts", () => {
  it("computes Buffett ratio, percentile, all 4 bands, consumer stress, and NAAIM readouts", () => {
    const eqPoints = quarterlyRange(24, (i) => 20_000_000 + i * 2_800_000);
    // Replace final point with 2026-07-01 verified values (ratio 254.66%).
    eqPoints.push(["2026-07-01", 84_181_482]);
    const gdpPoints = quarterlyRange(24, (i) => 20_000 + i * 500);
    gdpPoints.push(["2026-07-01", 33_056.203]);
    // Also add non-positive / unaligned rows to confirm filtering.
    eqPoints.push(["2010-01-01", 0], ["2011-01-01", 10_000_000]);

    const unratePoints: [string, number][] = [
      ["2025-12-01", 3.5],
      ["2026-01-01", 3.5],
      ["2026-02-01", 3.6],
      ["2026-03-01", 3.6],
      ["2026-04-01", 3.7],
      ["2026-05-01", 3.8],
      ["2026-06-01", 3.8],
      ["2026-07-01", 3.9],
      ["2026-08-01", 3.9],
      ["2026-09-01", 4.0],
      ["2026-10-01", 4.1],
      ["2026-11-01", 4.0],
    ];

    const out = computeMacroSentimentReadouts(
      [
        makeSeries("NCBEILQ027S", eqPoints, "2026-12-17T10:00:00.000Z"),
        makeSeries("GDP", gdpPoints, "2026-12-17T11:00:00.000Z"),
        makeSeries("UMCSENT", [
          ["2025-10-01", 55.2],
          ["2026-10-01", 48.0],
        ]),
        makeSeries("UNRATE", unratePoints),
        makeSeries("DRCCLACBS", [
          ["2025-07-01", 3.1],
          ["2026-07-01", 2.83],
        ]),
        makeSeries("REVOLSL", [
          ["2025-10-01", 1_325_000],
          ["2026-10-01", 1_361_299.66],
        ]),
        makeSeries("DPSACBW027SBOG", [
          ["2025-12-02", 20_100],
          ["2026-12-02", 19_929.192],
        ]),
        makeSeries("T10Y2Y", [
          ["2026-12-15", 0.35],
          ["2026-12-16", 0.4],
        ]),
        makeSeries("NAAIM_EXPOSURE", [
          ["2026-08-19", 91.4],
          ["2026-09-09", 82.15],
          ["2026-09-16", 71.92],
        ]),
        makeSeries("NAAIM_BEARISH", [["2026-09-16", -50]]),
        makeSeries("NAAIM_BULLISH", [["2026-09-16", 200]]),
        makeSeries("NAAIM_STDDEV", [["2026-09-16", 53.76]]),
      ],
      AS_OF
    );

    expect(MacroSentimentOutputSchema.parse(out)).toEqual(out);
    expect(out.researchGrade).toBe(MACRO_SENTIMENT_RESEARCH_GRADE);
    expect(out.researchOnlyNote).toBe(MACRO_SENTIMENT_RESEARCH_ONLY_NOTE);
    expect(out.buffett).toMatchObject({
      alignedQuarters: 25,
      band: "extreme_above_200",
      equitiesUsdTrillions: 84.18,
      gdpUsdTrillions: 33.06,
      ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
      latestDate: "2026-07-01",
      percentile: 87.5,
      proxyNote: BUFFETT_PROXY_NOTE,
      ratioPct: 254.66,
      stale: false,
      status: "ok",
    });
    expect(out.consumerStress.status).toBe("ok");
    expect(out.consumerStress.umichSentiment).toMatchObject({
      depressed: true,
      stale: false,
      status: "ok",
      value: 48,
      yoyChange: -7.2,
    });
    expect(out.consumerStress.unemployment).toMatchObject({
      min12m: 3.5,
      riseFrom12mLow: 0.5,
      stale: false,
      status: "ok",
      turningUp: true,
      value: 4,
    });
    expect(out.consumerStress.creditCardDelinquency).toMatchObject({
      stale: false,
      status: "ok",
      value: 2.83,
      yoyChange: -0.27,
    });
    expect(out.consumerStress.revolvingCredit).toMatchObject({
      stale: false,
      status: "ok",
      value: 1361.3,
      yoyChangePct: 2.74,
    });
    expect(out.consumerStress.bankDeposits).toMatchObject({
      decliningYoy: true,
      stale: false,
      status: "ok",
      value: 19_929.19,
      yoyChangePct: -0.85,
    });
    expect(out.consumerStress.yieldCurve.contextNote).toBe(
      YIELD_CURVE_TIMING_CONTEXT_NOTE
    );
    expect(out.naaim).toMatchObject({
      band: "neutral",
      bearish: -50,
      bullish: 200,
      change4w: -19.48,
      delayNote: NAAIM_PUBLIC_DELAY_NOTE,
      latestDate: "2026-09-16",
      priorDate4w: "2026-08-19",
      publicDelayDays: NAAIM_PUBLIC_DELAY_DAYS,
      stale: false,
      status: "ok",
      stdDev: 53.76,
      value: 71.92,
    });
  });

  it("covers all Buffett and NAAIM bands, small histories, zero priors, and staleness", () => {
    const checkBand = (eqMillions: number, gdpBillions: number) =>
      computeMacroSentimentReadouts(
        [
          makeSeries(
            "NCBEILQ027S",
            [["2025-01-01", eqMillions]],
            "2026-12-17T12:00:00.000Z"
          ),
          makeSeries(
            "GDP",
            [["2025-01-01", gdpBillions]],
            "2026-12-17T09:00:00.000Z"
          ),
        ],
        AS_OF
      ).buffett;

    expect(checkBand(7_000_000, 10_000)).toMatchObject({
      band: "below_80",
      ingestUpdatedAt: "2026-12-17T09:00:00.000Z",
      percentile: null,
      stale: true,
    });
    expect(checkBand(10_000_000, 10_000).band).toBe("fair_80_120");
    expect(checkBand(15_000_000, 10_000).band).toBe("overvalued_120_200");
    // Boundary rounding consistency: 199.996 rounds to 200 -> classified as extreme_above_200.
    expect(checkBand(19_999_600, 10_000)).toMatchObject({
      band: "extreme_above_200",
      ratioPct: 200,
    });

    const bullishNaaim = computeMacroSentimentReadouts(
      [
        makeSeries("NAAIM_EXPOSURE", [["2026-06-01", 105.5]]),
        makeSeries("UMCSENT", [["2026-10-01", 72]]),
        makeSeries("UNRATE", [["2026-11-01", 4.0]]),
        makeSeries("DRCCLACBS", [["2026-07-01", 2.8]]),
        makeSeries("REVOLSL", [
          ["2025-10-01", 0],
          ["2026-10-01", 1_000_000],
        ]),
        makeSeries("DPSACBW027SBOG", [["2026-10-01", 19_000]]),
      ],
      AS_OF
    );
    expect(bullishNaaim.naaim).toMatchObject({
      band: "extreme_bullish",
      bearish: null,
      change4w: null,
      priorDate4w: null,
      stale: true,
    });
    expect(bullishNaaim.consumerStress.umichSentiment.yoyChange).toBeNull();
    expect(bullishNaaim.consumerStress.unemployment.min12m).toBeNull();
    expect(bullishNaaim.consumerStress.unemployment.turningUp).toBeNull();
    expect(
      bullishNaaim.consumerStress.creditCardDelinquency.yoyChange
    ).toBeNull();
    expect(bullishNaaim.consumerStress.revolvingCredit.yoyChangePct).toBeNull();
    expect(bullishNaaim.consumerStress.bankDeposits.decliningYoy).toBeNull();
    expect(bullishNaaim.consumerStress.bankDeposits.stale).toBe(true);

    // Extreme bearish NAAIM + equidistant 4w tie-breaker prefers earlier observation + REVOLSL no prior.
    const bearishNaaim = computeMacroSentimentReadouts(
      [
        makeSeries("REVOLSL", [["2026-10-01", 1_000_000]]),
        makeSeries("NAAIM_EXPOSURE", [
          ["2026-08-12", 60],
          ["2026-08-26", 55],
          ["2026-09-16", 35],
        ]),
      ],
      AS_OF
    );
    expect(bearishNaaim.consumerStress.revolvingCredit.yoyChangePct).toBeNull();
    expect(bearishNaaim.naaim).toMatchObject({
      band: "extreme_bearish",
      change4w: -25,
      priorDate4w: "2026-08-12",
    });
  });

  it("handles empty series and unavailableMacroSentimentReadouts cleanly", () => {
    const empty = computeMacroSentimentReadouts([], AS_OF);
    expect(empty.buffett.status).toBe("insufficient_data");
    expect(empty.consumerStress.status).toBe("insufficient_data");
    expect(empty.naaim.status).toBe("insufficient_data");

    // Only yield curve stored still marks consumerStress section "ok".
    const curveOnly = computeMacroSentimentReadouts(
      [makeSeries("T10Y3M", [["2026-12-16", 0.6]])],
      AS_OF
    );
    expect(curveOnly.consumerStress.status).toBe("ok");
    expect(curveOnly.consumerStress.umichSentiment.status).toBe(
      "insufficient_data"
    );

    const unavailable = unavailableMacroSentimentReadouts(
      AS_OF,
      "Missing: OpenBB macro series storage is not configured."
    );
    expect(MacroSentimentOutputSchema.parse(unavailable)).toEqual(unavailable);
    expect(unavailable.buffett.reason).toContain("not configured");
    expect(unavailable.consumerStress.reason).toContain("not configured");
    expect(unavailable.naaim.reason).toContain("not configured");
  });
});
