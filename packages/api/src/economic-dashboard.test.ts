import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
  OpenbbRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE,
  EconomicDashboardOutputSchema,
} from "./contracts/economic-dashboard.ts";
import { addDays } from "./cross-asset-readouts.ts";
import {
  computeEconomicDashboard,
  type RawCalendarEventInput,
  type RawCotEsPoint,
  type RawMacroSeriesInput,
  unavailableEconomicDashboard,
} from "./economic-dashboard.ts";
import {
  ECONOMIC_DASHBOARD_ALL_MACRO_IDS,
  ECONOMIC_DASHBOARD_DAILY_TICKER_IDS,
} from "./economic-dashboard-catalog.ts";
import {
  clamp,
  computeBaseEffect,
  computeDeviationFromMa52,
  computeNetLiquidityPoints,
  computePercentile,
  computeRatioPoints,
  computeRolling12mPoints,
  computeSpreadPoints,
  computeSpyTrend,
  type DatePoint,
  evaluateIndicator,
  formatIndicatorValue,
  monthLabel,
  nextMonthKey,
  resampleMonthly,
  resampleWeekly,
  sampleStdDev,
  scoreWeeklySeries,
  toUsdBillions,
  weekEndFriday,
} from "./economic-dashboard-math.ts";
import { createApiContext } from "./server/context.ts";
import {
  ECONOMIC_DASHBOARD_DAILY_FAILED_REASON,
  ECONOMIC_DASHBOARD_DAILY_UNCONFIGURED_REASON,
  ECONOMIC_DASHBOARD_OPENBB_FAILED_REASON,
  ECONOMIC_DASHBOARD_OPENBB_UNCONFIGURED_REASON,
  setEconomicDashboardOptionsForTesting,
} from "./server/economic-dashboard.ts";
import { handleApiRequest } from "./server/handler.ts";

const NOW = new Date("2026-12-16T15:00:00.000Z"); // Wednesday
const AS_OF = "2026-12-16";
const GENERATED_AT = NOW.toISOString();

const monthlySeries = (
  startYear: number,
  startMonth: number,
  values: readonly number[]
): DatePoint[] =>
  values.map((value, idx) => {
    const m = nextMonthKey(
      `${startYear}-${String(startMonth).padStart(2, "0")}`,
      idx
    );
    return { date: `${m}-15`, value };
  });

const dailySeriesRange = (
  startDate: string,
  count: number,
  fn: (index: number) => number
): DatePoint[] => {
  const out: DatePoint[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push({ date: addDays(startDate, i), value: fn(i) });
  }
  return out;
};

const toColumns = (pts: readonly DatePoint[]): MarketDailyColumns => ({
  adjClose: pts.map(() => null),
  close: pts.map((p) => p.value),
  dates: pts.map((p) => p.date),
  high: pts.map(() => null),
  low: pts.map(() => null),
  open: pts.map(() => null),
});

const makeSession = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: email },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    id: `sess-${email}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: email,
  },
  user: {
    createdAt: NOW,
    email,
    emailVerified: true,
    id: email,
    image: null,
    name: email,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const clientFor = (
  repositories: Partial<Repositories>,
  email: string | null = "operator@domain.test"
) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) =>
      handleApiRequest(
        request,
        createApiContext(request, {
          agentViewerEmails: [],
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          operatorEmails: ["operator@domain.test"],
          repositories: repositories as unknown as Repositories,
          requestId: "req-economic-dashboard-1",
          requireRole: async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
              401
            );
          },
          requireSession: async () => {
            if (email === null) {
              throw new AuthAuthorizationError(
                AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
                401
              );
            }
            return makeSession(email);
          },
        })
      ),
  });

afterEach(() => {
  setEconomicDashboardOptionsForTesting(null);
});

describe("economic-dashboard-math pure utilities", () => {
  it("normalizes USD units, clamps numbers, and formats months and values", () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(toUsdBillions(500_000_000_000, "usd")).toBe(500);
    expect(toUsdBillions(7_000_000, "millions of usd")).toBe(7000);
    expect(toUsdBillions(400, "billions of usd")).toBe(400);
    expect(toUsdBillions(400, null)).toBe(400);

    expect(nextMonthKey("2026-12", 1)).toBe("2027-01");
    expect(nextMonthKey("2026-01", -1)).toBe("2025-12");
    expect(monthLabel("2026-03")).toBe("March 2026");
    expect(monthLabel("2026-99")).toBe("2026-99 2026");

    expect(formatIndicatorValue(3.45, "pct")).toBe("3.5%");
    expect(formatIndicatorValue(4.256, "pct_level")).toBe("4.26%");
    expect(formatIndicatorValue(52.34, "num1")).toBe("52.3");
    expect(formatIndicatorValue(-0.123, "num2")).toBe("-0.12");
    expect(formatIndicatorValue(194_000, "thousands")).toBe("194K");
    expect(formatIndicatorValue(194, "thousands")).toBe("194K");
    expect(formatIndicatorValue(3_490_000, "millions_home")).toBe("3.49M");
    expect(formatIndicatorValue(3.49, "millions_home")).toBe("3.49M");
    expect(
      formatIndicatorValue(6_744_000, "usd_billions", "millions of usd")
    ).toBe("$6,744B");
  });

  it("resamples monthly with bounded LOCF and computes Wednesday-aligned Net Liquidity in USD billions", () => {
    expect(resampleMonthly([])).toEqual([]);
    const quarterly: DatePoint[] = [
      { date: "2026-01-15", value: 2.5 },
      { date: "2026-04-15", value: 3.1 },
      { date: "2026-05-15", value: 3.2 },
    ];
    const filled = resampleMonthly(quarterly, 2);
    expect(filled.map((p) => p.month)).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
    ]);

    expect(computeNetLiquidityPoints([], [], [], null, null, null)).toEqual([]);
    // Golden test: WALCL 7,000,000M - TGA 500,000,000,000 usd - RRP 400B = 6,100B
    const netLiq = computeNetLiquidityPoints(
      [
        { date: "2026-01-07", value: 7_000_000 },
        { date: "2026-02-04", value: 100_000 }, // goes negative -> filtered
        { date: "2026-03-04", value: 7_000_000 }, // stale gap > 10d -> skipped
      ],
      [
        { date: "2026-01-06", value: 500_000_000_000 },
        { date: "2026-02-03", value: 500_000_000_000 },
      ],
      [
        { date: "2026-01-07", value: 400 },
        { date: "2026-02-04", value: 400 },
      ],
      "millions of usd",
      "usd",
      "billions of usd"
    );
    expect(netLiq).toEqual([{ date: "2026-01-07", value: 6100 }]);
  });

  it("computes rolling 12M sums, ratios, spreads, stdDev, and percentiles", () => {
    expect(computeRolling12mPoints([], false)).toEqual([]);
    const fiscal = monthlySeries(
      2025,
      1,
      Array.from({ length: 13 }, () => -10)
    );
    const rolled = computeRolling12mPoints(fiscal, true);
    expect(rolled).toHaveLength(2);
    expect(rolled[0]?.value).toBe(120);
    const posRolled = computeRolling12mPoints(
      monthlySeries(
        2025,
        1,
        Array.from({ length: 12 }, () => 10)
      ),
      false
    );
    expect(posRolled[0]?.value).toBe(120);

    const ratio = computeRatioPoints(
      [
        { date: "2026-01-02", value: 20 },
        { date: "2026-01-03", value: -5 },
      ],
      [
        { date: "2026-01-02", value: 10 },
        { date: "2026-01-03", value: 0 },
      ]
    );
    expect(ratio).toEqual([{ date: "2026-01-02", value: 2 }]);

    expect(computeSpreadPoints([], [])).toEqual([]);
    const spread = computeSpreadPoints(
      [
        { date: "2026-01-01", value: 4.5 },
        { date: "2026-01-10", value: 4.8 },
        { date: "2026-02-20", value: 4.9 }, // gap > 5d -> skipped
      ],
      [{ date: "2026-01-08", value: 4.0 }]
    );
    expect(spread).toHaveLength(1);
    expect(spread[0]?.date).toBe("2026-01-10");
    expect(spread[0]?.value).toBeCloseTo(0.8, 6);

    expect(sampleStdDev([1])).toBe(0);
    expect(sampleStdDev([1, 3])).toBeCloseTo(Math.SQRT2, 6);
    expect(computePercentile([1], 1)).toBeNull();
    expect(computePercentile([10, 20, 30, 40, 50], 30)).toBe(50);
  });

  it("evaluates YoY and level indicators across rising, falling, flat, sparse, and invalid-domain cases", () => {
    expect(evaluateIndicator([], "yoy", true, "pct", 0).latestDisplay).toBe(
      "No stored data"
    );
    const shortYoy = evaluateIndicator(
      monthlySeries(2026, 1, [100, 102]),
      "yoy",
      true,
      "pct",
      0
    );
    expect(shortYoy.trendLabel).toBe("Insufficient history");
    expect(shortYoy.priorDisplay).toBeNull();

    // Accelerating YoY series
    const accelVals = [
      100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 101, 102, 104,
      107, 111, 116, 122,
    ];
    const yoyUp = evaluateIndicator(
      monthlySeries(2025, 1, accelVals),
      "yoy",
      true,
      "pct",
      0
    );
    expect(yoyUp.trendLabel).toBe("Rising");
    expect(yoyUp.trendTone).toBe("positive");

    // Same accelerating series with higherIsGood=false (Inflation) -> negative tone
    const yoyInfl = evaluateIndicator(
      monthlySeries(2025, 1, accelVals),
      "yoy",
      false,
      "pct",
      0
    );
    expect(yoyInfl.trendTone).toBe("negative");

    // Non-positive values in YoY are skipped safely (no NaN)
    const zeroYoy = evaluateIndicator(
      monthlySeries(
        2025,
        1,
        Array.from({ length: 15 }, () => 0)
      ),
      "yoy",
      true,
      "pct",
      0
    );
    expect(zeroYoy.monthlyScores.size).toBe(0);

    // Flat YoY series inside 0.15 pp deadband
    const flatYoy = evaluateIndicator(
      monthlySeries(
        2025,
        1,
        Array.from({ length: 18 }, () => 100)
      ),
      "yoy",
      true,
      "pct",
      0
    );
    expect(flatYoy.trendLabel).toBe("Flat");
    expect(flatYoy.trendTone).toBe("neutral");

    // Falling level series
    const fallLvl = evaluateIndicator(
      monthlySeries(2025, 1, [60, 59, 58, 57, 56, 55, 52, 49, 45, 40, 35, 30]),
      "level",
      true,
      "num1",
      0
    );
    expect(fallLvl.trendLabel).toBe("Falling");
    expect(fallLvl.trendTone).toBe("negative");

    // Single-point level series
    const oneLvl = evaluateIndicator(
      [{ date: "2026-11-15", value: 4.2 }],
      "level",
      true,
      "pct_level",
      0
    );
    expect(oneLvl.priorDisplay).toBeNull();
    expect(oneLvl.trendLabel).toBe("Insufficient history");
  });

  it("computes SPY 50D/200D trend call state machine and transitions cleanly", () => {
    expect(computeSpyTrend([], AS_OF).currentSignal).toBe("Insufficient data");

    const shortSpy = computeSpyTrend(
      dailySeriesRange("2026-10-01", 22, (i) => 500 + i),
      AS_OF
    );
    expect(shortSpy.currentSignal).toBe("Insufficient data");
    expect(shortSpy.weekly.every((p) => p.signal === "Pre-history")).toBe(true);

    // 210 days rising -> Bullish, then 50 days sharp drop -> Bearish, then 110 days sharp recovery -> Bullish
    const longSpyPts = dailySeriesRange("2025-07-01", 370, (i) => {
      if (i < 210) return 500 + i * 0.5;
      if (i < 260) return 605 - (i - 210) * 3.0;
      return 455 + (i - 260) * 5.0;
    });
    const trend = computeSpyTrend(longSpyPts, "2026-07-10");
    expect(trend.currentSignal).toBe("Bullish");
    expect(trend.sinceDate).not.toBeNull();
    expect(trend.weekly.some((p) => p.signal === "Bearish")).toBe(true);
    expect(trend.weekly.some((p) => p.signal === "Bullish")).toBe(true);

    // Initial Bearish + hold branch
    const bearStart = dailySeriesRange("2025-10-01", 230, (i) =>
      i < 195 ? 600 : 520
    );
    const bearTrend = computeSpyTrend(bearStart, "2026-05-20");
    expect(bearTrend.currentSignal).toBe("Bearish");
  });

  it("computes Base Effects Ahead for pace_3m and flat modes and weekly sentiment percentiles", () => {
    expect(computeBaseEffect("Short", [], "flat")).toBeNull();
    expect(
      computeBaseEffect(
        "Zero",
        monthlySeries(
          2025,
          1,
          Array.from({ length: 15 }, () => 0)
        ),
        "flat"
      )
    ).toBeNull();

    // Big spike in 2025-03 causes big YoY drop in 2026-03 under flat mode
    const spike = [
      100, 100, 140, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105,
    ];
    const flatEffect = computeBaseEffect(
      "Oil",
      monthlySeries(2025, 1, spike),
      "flat"
    );
    expect(flatEffect?.watchMonth).toBe("2026-03");
    expect(flatEffect?.note).toContain("if levels stay flat");

    const paceEffect = computeBaseEffect(
      "CPI",
      monthlySeries(
        2025,
        1,
        [100, 100, 105, 101, 101, 101, 101, 101, 101, 101, 101, 101, 102, 103]
      ),
      "pace_3m"
    );
    expect(paceEffect?.note).toContain("recent pace");

    // Negligible delta (< 0.3 pp) returns null
    expect(
      computeBaseEffect(
        "FlatLine",
        monthlySeries(
          2025,
          1,
          Array.from({ length: 16 }, () => 100)
        ),
        "flat"
      )
    ).toBeNull();

    // Weekly helpers (Saturday & Sunday map back to Friday)
    expect(weekEndFriday("2026-12-19")).toBe("2026-12-18"); // Sat
    expect(weekEndFriday("2026-12-20")).toBe("2026-12-18"); // Sun
    expect(weekEndFriday("2026-12-16")).toBe("2026-12-18"); // Wed
    expect(resampleWeekly([])).toEqual([]);

    const weeks = Array.from({ length: 60 }, (_, i) => ({
      date: addDays("2025-01-03", i * 7),
      value: 100 + i,
    }));
    const dev = computeDeviationFromMa52(weeks);
    expect(dev).toHaveLength(9);
    expect(computeDeviationFromMa52(weeks.slice(0, 10))).toEqual([]);

    const bullScores = scoreWeeklySeries(weeks, true);
    const bearScores = scoreWeeklySeries(weeks, false);
    expect(bullScores.get(weeks.at(-1)!.date)).toBe(100);
    expect(bearScores.get(weeks.at(-1)!.date)).toBe(0);

    // Zero moving average skipped safely
    const zeroWeeks = Array.from({ length: 55 }, (_, i) => ({
      date: addDays("2025-01-03", i * 7),
      value: 0,
    }));
    expect(computeDeviationFromMa52(zeroWeeks)).toEqual([]);

    // Exact 5n+1 length SPY triggers lastWeekly.date === lastPt.date branch
    const spy201 = computeSpyTrend(
      dailySeriesRange("2025-07-01", 201, (i) => 500 + i),
      "2026-02-01"
    );
    expect(spy201.weekly.at(-1)?.date).toBe(addDays("2025-07-01", 200));

    // Gap inside 12M-ago comparison window (2025-03 missing; latest is 2026-02 so prev12 2025-02 exists, k=1 targets 2026-03 where 2025-03 is missing!)
    const gapped = [
      { date: "2025-01-15", value: 100 },
      { date: "2025-02-15", value: 100 },
      ...monthlySeries(
        2025,
        4,
        [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100]
      ),
    ];
    expect(computeBaseEffect("Gapped", gapped, "flat")).toBeNull();
    // Missing prev12 on 13+ point series
    const noPrev12 = [
      ...monthlySeries(
        2024,
        1,
        [100, 100, 100, 100, 100, 100, 100, 100, 100, 100]
      ),
      ...monthlySeries(2026, 9, [105, 106, 107, 108]),
    ];
    expect(computeBaseEffect("NoPrev12", noPrev12, "flat")).toBeNull();
  });
});

/** Builds a rich synthetic dataset covering all 5 pillars, all 4 sentiment cohorts, and calendar. */
const buildFullFixture = (opts?: {
  growthSlope?: number;
  inflationSlope?: number;
  sahm?: number;
  riskPositive?: boolean;
  fedHawkish?: boolean;
  fiscalExpansion?: boolean;
}) => {
  const gSlope = opts?.growthSlope ?? 1.0;
  const iSlope = opts?.inflationSlope ?? -0.5;
  const macroSeries = new Map<string, RawMacroSeriesInput>();

  // 36 monthly points ending 2026-12
  const makeMonthly = (base: number, step: number, accel = 0): DatePoint[] =>
    monthlySeries(
      2024,
      1,
      Array.from({ length: 36 }, (_, i) => {
        const extra = i >= 30 ? (i - 29) * accel : 0;
        return Number((base + i * step + extra).toFixed(4));
      })
    );

  // Weekly 65 points for sentiment & weekly macro series
  const makeWeekly = (base: number, step: number): DatePoint[] =>
    Array.from({ length: 65 }, (_, i) => ({
      date: addDays("2025-09-19", i * 7 - 300),
      value: Number((base + i * step).toFixed(4)),
    }));

  const put = (id: string, points: DatePoint[], unit = "index") => {
    macroSeries.set(id, { points, unit });
  };

  // Growth FRED series
  for (const id of [
    "GACDISA066MSFRBNY",
    "GACDFSA066MSFRBPHI",
    "UMCSENT",
    "WEI",
    "A191RL1Q225SBEA",
    "TCU",
    "CFNAIMA3",
  ]) {
    put(id, makeMonthly(50, 0.2 * gSlope, 0.6 * gSlope));
  }
  for (const id of [
    "NEWORDER",
    "DGORDER",
    "RSAFS",
    "RSXFS",
    "PCEC96",
    "PCEDGC96",
    "W875RX1",
    "INDPRO",
  ]) {
    put(id, makeMonthly(100, 0.5 * gSlope, 1.5 * gSlope));
  }
  put("UST10Y", makeMonthly(4.0, 0.02 * gSlope, 0.08 * gSlope), "percent");
  put("T10Y3M", makeMonthly(0.2, 0.03 * gSlope, 0.08 * gSlope), "percent");

  // Inflation FRED series
  for (const id of ["MICH", "T5YIE"]) {
    put(id, makeMonthly(3.0, 0.02 * iSlope, 0.1 * iSlope), "percent");
  }
  for (const id of [
    "IR",
    "PPIFIS",
    "PPIFES",
    "CPIAUCSL",
    "CPILFESL",
    "PCEPI",
    "PCEPILFE",
    "CUSR0000SAH1",
    "CUSR0000SASLE",
    "GASREGW",
  ]) {
    put(id, makeMonthly(200, 0.4 * iSlope, 1.2 * iSlope));
  }
  put("DTWEXBGS", makeMonthly(115, -0.1 * iSlope, -0.4 * iSlope));

  // Labor FRED series
  put("ICSA", makeMonthly(230_000, -500, -1500), "number");
  put("CCSA", makeMonthly(1_800_000, -2000, -5000), "number");
  put("USPRIV", makeMonthly(130_000, 150, 400), "thousands");
  put("TEMPHELPS", makeMonthly(2800, 10, 25), "thousands");
  put("AWHAETP", makeMonthly(34.1, 0.01, 0.03), "hours");
  put("JTSQUR", makeMonthly(2.1, 0.02, 0.05), "percent");
  put("JTSJOL", makeMonthly(7500, 40, 120), "thousands");
  put("PAYEMS", makeMonthly(155_000, 180, 500), "thousands");
  put("UNRATE", makeMonthly(4.3, -0.02, -0.04), "percent");
  put("LNS12300060", makeMonthly(80.2, 0.02, 0.05), "percent");
  put("CES0500000003", makeMonthly(33.0, 0.12, 0.25), "usd");
  put(
    "SAHMREALTIME",
    [
      { date: "2026-10-15", value: (opts?.sahm ?? 0.17) - 0.02 },
      { date: "2026-11-15", value: opts?.sahm ?? 0.17 },
    ],
    "percent"
  );

  // Housing FRED series
  for (const id of ["PERMIT", "HOUST", "HSN1F", "CSUSHPINSA", "HPIPONM226S"]) {
    put(id, makeMonthly(1400, -5, -20));
  }
  put("EXHOSLUSM495S", makeMonthly(4_100_000, -15_000, -30_000), "number");
  put("MSACSR", makeMonthly(7.5, 0.05, 0.15), "months");
  put("ACTLISCOUUS", makeMonthly(800_000, 4000, 15_000), "number");
  put("MORTGAGE30US", makeMonthly(6.5, 0.03, 0.08), "percent");

  // Liquidity & Fiscal FRED series (weekly/monthly)
  const fedStep = opts?.fedHawkish ? 0.08 : -0.08;
  put("EFFR", makeMonthly(4.5, fedStep, fedStep), "percent");
  put(
    "WALCL",
    makeMonthly(7_000_000, opts?.fedHawkish ? -25_000 : 25_000, 0),
    "millions of usd"
  );
  put("TGA", makeMonthly(500_000_000_000, 0, 0), "usd");
  put("RRP", makeMonthly(400, -5, 0), "billions of usd");
  put("WRESBAL", makeMonthly(3_200_000, 10_000, 20_000), "millions of usd");
  put("M2SL", makeMonthly(20_500, 50, 120), "billions of usd");
  put("TOTLL", makeMonthly(12_000, 30, 80), "billions of usd");
  put("BUSLOANS", makeMonthly(2700, 10, 30), "billions of usd");
  put("TOTALSL", makeMonthly(5000, 15, 40), "billions of usd");
  const fiscalStep = opts?.fiscalExpansion === false ? -4000 : 4000;
  put("MTSO133FMS", makeMonthly(500_000, fiscalStep, 0), "millions of usd");
  put("MTSDS133FMS", makeMonthly(-150_000, -fiscalStep, 0), "millions of usd");
  put("HY_OAS", makeMonthly(3.6, -0.02, -0.05), "percent");
  put("NFCI", makeMonthly(-0.1, -0.01, -0.02), "index");
  put("STLFSI4", makeMonthly(-0.2, -0.01, -0.02), "index");

  // Sentiment FRED series
  put("PSAVERT", makeWeekly(5.0, -0.02), "percent");
  // Real quarterly frequency (12 quarters = 3 years) so minSamples=4 and LOCF-0 are exercised
  put(
    "WFRBST01134",
    Array.from({ length: 12 }, (_, idx) => {
      const year = 2024 + Math.floor(idx / 4);
      const month = String((idx % 4) * 3 + 1).padStart(2, "0");
      return { date: `${year}-${month}-01`, value: 30.0 + idx * 0.2 };
    }),
    "percent"
  );
  put("WRMFNS", makeWeekly(1500, 2), "billions of usd");

  // Daily series (650 days so 52W MA + 200D SMA + 10Y/2Y sentiment all populate)
  const riskDir = opts?.riskPositive === false ? -1 : 1;
  const dailySeries = new Map<string, readonly DatePoint[]>();
  const startDaily = addDays(AS_OF, -650);
  dailySeries.set(
    "SPY",
    dailySeriesRange(startDaily, 650, (i) => 500 + i * 0.25 * riskDir)
  );
  dailySeries.set(
    "US02Y",
    dailySeriesRange(startDaily, 650, () => (opts?.fedHawkish ? 3.5 : 5.2))
  );
  dailySeries.set(
    "XLY",
    dailySeriesRange(startDaily, 650, (i) => 180 + i * 0.1 * riskDir)
  );
  dailySeries.set(
    "XLP",
    dailySeriesRange(startDaily, 650, () => 80)
  );
  dailySeries.set(
    "HYG",
    dailySeriesRange(startDaily, 650, (i) => 75 + i * 0.03 * riskDir)
  );
  dailySeries.set(
    "IEF",
    dailySeriesRange(startDaily, 650, () => 95)
  );
  dailySeries.set(
    "VIX",
    dailySeriesRange(startDaily, 650, (i) =>
      opts?.riskPositive === false ? 28 + (i % 5) : 14 + (i % 3)
    )
  );
  dailySeries.set(
    "VIX3M",
    dailySeriesRange(startDaily, 650, () => 20)
  );
  for (const id of ["USO", "DBC"]) {
    dailySeries.set(
      id,
      dailySeriesRange(startDaily, 650, (i) => {
        const tail = i > 550 ? (i - 550) * 0.003 * iSlope : 0;
        return 100 * Math.exp(i * 0.0003 * iSlope + tail);
      })
    );
  }
  for (const id of [
    "CPER",
    "GLD",
    "ITB",
    "XRT",
    "ARKK",
    "SPHB",
    "SPLV",
    "BTC-USD",
  ]) {
    dailySeries.set(
      id,
      dailySeriesRange(startDaily, 650, (i) => {
        const tail = i > 550 ? (i - 550) * 0.002 * gSlope : 0;
        return 100 * Math.exp(i * 0.0003 * gSlope + tail);
      })
    );
  }

  const cotEs: RawCotEsPoint[] = Array.from({ length: 65 }, (_, i) => ({
    assetManagerLong: 900_000 + i * 2000,
    assetManagerShort: 300_000,
    openInterest: 2_000_000,
    reportDate: addDays("2025-09-19", i * 7 - 300),
  }));

  const calendarEvents: RawCalendarEventInput[] = [
    {
      date: "2026-12-15",
      name: "Headline CPI",
      source: "market-watch",
      time: "8:30",
    },
    {
      date: "2026-12-15",
      name: "Headline CPI",
      source: "duplicate",
      time: "8:30",
    },
    {
      date: "2026-12-16",
      name: "FOMC Rate Decision",
      source: "federal_reserve",
      time: null,
    },
    {
      date: "2026-12-17",
      name: "Initial Jobless Claims",
      source: "market-watch",
      time: "8:30",
    },
    {
      date: "2026-12-22",
      name: "Retail Sales",
      source: "market-watch",
      time: "8:30",
    },
    {
      date: "2026-12-23",
      name: "Custom Unmatched Event",
      source: "us_treasury",
      time: null,
    },
    {
      date: "2027-01-15",
      name: "Out of Window Event",
      source: "us_treasury",
      time: null,
    },
  ];

  return { calendarEvents, cotEs, dailySeries, macroSeries };
};

describe("computeEconomicDashboard domain engine", () => {
  it("computes full ready dashboard with 5 pillars, 4 cohorts, K-Gap, Sahm Rule, and enriched calendar", () => {
    const fixture = buildFullFixture({
      fedHawkish: false,
      fiscalExpansion: true,
      growthSlope: 1,
      inflationSlope: -0.5,
      riskPositive: true,
      sahm: 0.17,
    });
    const out = computeEconomicDashboard({
      asOf: AS_OF,
      ...fixture,
      generatedAt: GENERATED_AT,
    });

    expect(EconomicDashboardOutputSchema.parse(out)).toBeTruthy();
    expect(out.status).toBe("ready");
    expect(out.researchOnlyNote).toBe(ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE);
    expect(out.pillars).toHaveLength(5);
    expect(out.summary.indexScore).not.toBeNull();
    expect(out.summary.regime).toBe("Goldilocks");
    expect(out.summary.policyStrip.spyTrend.label).toBe("Bullish");
    expect(out.summary.policyStrip.riskTolerance.label).toBe("Risk-on");
    expect(out.summary.policyStrip.fedPolicy.label).toBe("Dovish");
    expect(out.summary.policyStrip.fiscalPolicy.label).toBe("Expansionary");

    // Labor pillar includes Sahm Rule distance
    const labor = out.pillars.find((p) => p.id === "Labor");
    expect(
      labor?.baseEffects.some(
        (b) => b.name === "Sahm Rule" && b.note.includes("0.33 below")
      )
    ).toBe(true);

    // Liquidity includes Federal Reserve section
    const liq = out.pillars.find((p) => p.id === "Liquidity");
    expect(liq?.sections.some((s) => s.title === "Federal Reserve")).toBe(true);

    // Sentiment 4 cohorts + K-gap & Smart-money gap
    expect(out.sentiment.score).not.toBeNull();
    expect(out.sentiment.cohorts).toHaveLength(4);
    expect(out.sentiment.gaps.map((g) => g.id)).toEqual([
      "k_gap",
      "smart_money_gap",
    ]);

    // Calendar deduplicated and split into thisWeek / nextWeek with unmatched fallback
    expect(out.calendar.thisWeek).toHaveLength(3);
    expect(out.calendar.nextWeek).toHaveLength(2);
    const unmatched = out.calendar.nextWeek.find(
      (r) => r.name === "Custom Unmatched Event"
    );
    expect(unmatched?.lastDisplay).toBe("No matched macro series");
    expect(unmatched?.timeEt).toBe("Time unscheduled");
  });

  it("classifies Reflation, Stagflation, Disinflation, Hawkish/Contractionary, Risk-off, and Sahm trigger >= 0.50", () => {
    const reflation = computeEconomicDashboard({
      asOf: AS_OF,
      ...buildFullFixture({
        growthSlope: 1,
        inflationSlope: 1,
        fedHawkish: true,
        fiscalExpansion: false,
        riskPositive: false,
        sahm: 0.6,
      }),
      generatedAt: GENERATED_AT,
    });
    expect(reflation.summary.regime).toBe("Reflation");
    expect(reflation.summary.policyStrip.fedPolicy.label).toBe("Hawkish");
    expect(reflation.summary.policyStrip.fiscalPolicy.label).toBe(
      "Contractionary"
    );
    expect(reflation.summary.policyStrip.riskTolerance.label).toBe("Risk-off");
    const labor = reflation.pillars.find((p) => p.id === "Labor");
    expect(
      labor?.baseEffects.some((b) => b.note.includes("at or above the 0.50"))
    ).toBe(true);

    const stagflation = computeEconomicDashboard({
      asOf: AS_OF,
      ...buildFullFixture({ growthSlope: -1, inflationSlope: 1 }),
      generatedAt: GENERATED_AT,
    });
    expect(stagflation.summary.regime).toBe("Stagflation");

    const disinflation = computeEconomicDashboard({
      asOf: AS_OF,
      ...buildFullFixture({ growthSlope: -1, inflationSlope: -1 }),
      generatedAt: GENERATED_AT,
    });
    expect(disinflation.summary.regime).toBe("Disinflation");
  });

  it("returns unavailable cleanly when both repositories are missing or errored, and partial when one fails", () => {
    const unavail = unavailableEconomicDashboard(
      AS_OF,
      GENERATED_AT,
      "Storage offline"
    );
    expect(EconomicDashboardOutputSchema.parse(unavail)).toBeTruthy();
    expect(unavail.status).toBe("no_data");
    expect(unavail.summary.indexLabel).toBe("Insufficient data");
    expect(unavail.summary.streakDirection).toBe("none");
    expect(unavail.sentiment.score).toBeNull();

    const partialFixture = buildFullFixture();
    const partial = computeEconomicDashboard({
      asOf: AS_OF,
      ...partialFixture,
      generatedAt: GENERATED_AT,
      marketDailyError: "Daily repo temporarily unavailable",
      sourceNotices: ["Backfill pending"],
    });
    expect(partial.status).toBe("partial");
    expect(partial.sourceNotices).toContain("Backfill pending");
    expect(partial.sourceNotices).toContain(
      "Daily repo temporarily unavailable"
    );
  });

  it("covers neutral 50 scores, divergent verdicts, biggest moves, mixed risk, neutral Fed/fiscal, and sentiment trend/gap branches", () => {
    // 1. Flat everything -> Neutral 50 composite, neutral inflation, neutral Fed/fiscal, neutral streak
    const flatFixture = buildFullFixture({ growthSlope: 0, inflationSlope: 0 });
    for (const [id, entry] of flatFixture.macroSeries.entries()) {
      flatFixture.macroSeries.set(id, {
        points: entry.points.map((p) => ({
          date: p.date,
          value: id === "MTSDS133FMS" ? -100_000 : 100,
        })),
        unit: entry.unit,
      });
    }
    for (const [id, pts] of flatFixture.dailySeries.entries()) {
      flatFixture.dailySeries.set(
        id,
        pts.map((p) => ({
          date: p.date,
          value:
            id === "US02Y"
              ? 100
              : id === "VIX"
                ? 20
                : id === "VIX3M"
                  ? 20
                  : 100,
        }))
      );
    }
    const startDaily = addDays(AS_OF, -650);
    const neutralOut = computeEconomicDashboard({
      asOf: AS_OF,
      ...flatFixture,
      generatedAt: GENERATED_AT,
    });
    expect(neutralOut.summary.indexScore).toBe(50);
    expect(neutralOut.summary.indexLabel).toBe("Neutral");
    expect(neutralOut.summary.streakDirection).toBe("neutral");
    expect(neutralOut.summary.policyStrip.fedPolicy.label).toBe("Neutral");
    expect(neutralOut.summary.policyStrip.fiscalPolicy.label).toBe("Neutral");

    // Mixed risk tolerance: XLY/XLP above 200D MA (+1) and HYG/IEF below 200D MA (-1) -> avg 0 -> Mixed
    const mixedRiskDaily = new Map<string, readonly DatePoint[]>();
    mixedRiskDaily.set(
      "XLY",
      dailySeriesRange(startDaily, 260, (i) => 100 + i * 0.1)
    );
    mixedRiskDaily.set(
      "XLP",
      dailySeriesRange(startDaily, 260, () => 100)
    );
    mixedRiskDaily.set(
      "HYG",
      dailySeriesRange(startDaily, 260, (i) => 200 - i * 0.1)
    );
    mixedRiskDaily.set(
      "IEF",
      dailySeriesRange(startDaily, 260, () => 100)
    );
    const mixedRisk = computeEconomicDashboard({
      asOf: AS_OF,
      calendarEvents: [],
      cotEs: [],
      dailySeries: mixedRiskDaily,
      generatedAt: GENERATED_AT,
      macroSeries: new Map(),
    });
    expect(mixedRisk.summary.policyStrip.riskTolerance.label).toBe("Mixed");

    // 2. Divergent Growth (official data accelerating, market pricing decelerating) + big MoM move >= 3
    const divFixture = buildFullFixture({ growthSlope: 1, inflationSlope: 0 });
    // Reverse Growth market indicators sharply in last 2 months so data > 0 while market < 0
    divFixture.macroSeries.set("UST10Y", {
      points: monthlySeries(2024, 1, [
        ...Array.from({ length: 30 }, () => 4.5),
        4.4,
        4.2,
        3.9,
        3.5,
        3.0,
        2.4,
      ]),
      unit: "percent",
    });
    divFixture.macroSeries.set("T10Y3M", {
      points: monthlySeries(2024, 1, [
        ...Array.from({ length: 30 }, () => 1.0),
        0.8,
        0.5,
        0.1,
        -0.3,
        -0.8,
        -1.4,
      ]),
      unit: "percent",
    });
    divFixture.dailySeries.set(
      "CPER",
      dailySeriesRange(startDaily, 650, (i) =>
        i > 580 ? 150 - (i - 580) * 1.2 : 150
      )
    );
    divFixture.dailySeries.set(
      "XLY",
      dailySeriesRange(startDaily, 650, (i) =>
        i > 580 ? 200 - (i - 580) * 1.5 : 200
      )
    );
    // Flip sentiment sharply down over last 13 weeks for "Falling toward fear" & wide K-gap/smart-money gap
    divFixture.macroSeries.set("UMCSENT", {
      points: monthlySeries(2024, 1, [
        ...Array.from({ length: 32 }, (_, i) => 70 + i * 0.5),
        60,
        50,
        40,
        30,
      ]),
      unit: "index",
    });
    divFixture.macroSeries.set("JTSQUR", {
      points: monthlySeries(2024, 1, [
        ...Array.from({ length: 32 }, (_, i) => 2.5 + i * 0.02),
        2.0,
        1.8,
        1.5,
        1.2,
      ]),
      unit: "percent",
    });
    divFixture.dailySeries.set(
      "VIX",
      dailySeriesRange(startDaily, 650, (i) => (i > 560 ? 35 : 13))
    );
    divFixture.dailySeries.set(
      "ARKK",
      dailySeriesRange(startDaily, 650, (i) => (i > 560 ? 20 : 120))
    );
    divFixture.dailySeries.set(
      "SPHB",
      dailySeriesRange(startDaily, 650, (i) => (i > 560 ? 25 : 120))
    );
    divFixture.dailySeries.set(
      "BTC-USD",
      dailySeriesRange(startDaily, 650, (i) => (i > 560 ? 30_000 : 100_000))
    );
    const divOut = computeEconomicDashboard({
      asOf: AS_OF,
      ...divFixture,
      generatedAt: GENERATED_AT,
    });
    const growthPillar = divOut.pillars.find((p) => p.id === "Growth");
    expect(growthPillar?.verdict).toBe("Divergent");

    // 3. Official-data-only (no market daily series) exercises marketRegime === "Insufficient data" headline
    const dataOnly = computeEconomicDashboard({
      asOf: AS_OF,
      calendarEvents: [],
      cotEs: [],
      dailySeries: new Map(),
      generatedAt: GENERATED_AT,
      macroSeries: buildFullFixture({ growthSlope: 1, inflationSlope: -1 })
        .macroSeries,
    });
    expect(dataOnly.summary.headline).toContain(
      "Official macro data indicates"
    );

    // 4. Short sentiment history (< 14 composite weeks) hits change13w === null branch
    const shortSentMacro = new Map<string, RawMacroSeriesInput>();
    const shortWeeks = Array.from({ length: 30 }, (_, i) => ({
      date: addDays("2026-05-01", i * 7),
      value: 50 + i,
    }));
    shortSentMacro.set("UMCSENT", { points: shortWeeks, unit: "index" });
    shortSentMacro.set("JTSQUR", { points: shortWeeks, unit: "percent" });
    shortSentMacro.set("MICH", {
      points: shortWeeks.map((p) => ({ date: p.date, value: 100 - p.value })),
      unit: "percent",
    });
    const shortDaily = new Map<string, readonly DatePoint[]>();
    const shortVix = Array.from({ length: 220 }, (_, i) => ({
      date: addDays("2026-05-01", i),
      value: 25 - (i % 10),
    }));
    shortDaily.set("VIX", shortVix);
    shortDaily.set(
      "VIX3M",
      shortVix.map((p) => ({ date: p.date, value: 20 }))
    );
    const shortSentOut = computeEconomicDashboard({
      asOf: AS_OF,
      calendarEvents: [],
      cotEs: shortWeeks.map((p, idx) => ({
        assetManagerLong: 800_000 + idx * 5000,
        assetManagerShort: 300_000,
        openInterest: 2_000_000,
        reportDate: p.date,
      })),
      dailySeries: shortDaily,
      generatedAt: GENERATED_AT,
      macroSeries: shortSentMacro,
    });
    expect(shortSentOut.sentiment.score).not.toBeNull();
    expect(shortSentOut.sentiment.change13w).toBeNull();

    // 5. Market-only (no official macro -> "official data history is still building") + Tightening liquidity + zero WRMFNS/COT + composite crossing 50 + biggest moves >= 3 (incl. Inflation)
    const marketOnlyDaily = new Map<string, readonly DatePoint[]>();
    marketOnlyDaily.set(
      "CPER",
      dailySeriesRange(startDaily, 650, (i) => 100 * Math.exp(i * 0.001))
    );
    marketOnlyDaily.set(
      "GLD",
      dailySeriesRange(startDaily, 650, () => 100)
    );
    marketOnlyDaily.set(
      "USO",
      dailySeriesRange(startDaily, 650, (i) => 100 * Math.exp(-i * 0.001))
    );
    marketOnlyDaily.set(
      "US02Y",
      dailySeriesRange(
        startDaily,
        650,
        (i) => 3.0 + (i > 540 ? (i - 540) * 0.04 : 0)
      )
    );
    const marketOnlyOut = computeEconomicDashboard({
      asOf: AS_OF,
      calendarEvents: [],
      cotEs: [
        {
          assetManagerLong: 100,
          assetManagerShort: 50,
          openInterest: 0,
          reportDate: "2026-12-08",
        },
      ],
      dailySeries: marketOnlyDaily,
      generatedAt: GENERATED_AT,
      macroSeries: new Map([
        [
          "WRMFNS",
          {
            points: Array.from({ length: 60 }, (_, i) => ({
              date: addDays("2025-09-19", i * 7 - 300),
              value: i < 5 ? 0 : 1500,
            })),
            unit: "billions of usd",
          },
        ],
      ]),
    });
    expect(marketOnlyOut.summary.headline).toContain(
      "official data history is still building"
    );
    expect(
      marketOnlyOut.pillars.find((p) => p.id === "Liquidity")?.marketDirection
    ).toBe("Tightening");

    // 5b. Official releases for the latest month are not out yet: name the month, do not claim missing history
    const officialUntil = (last: string, keep: readonly string[] = []) => {
      const { macroSeries } = buildFullFixture({
        growthSlope: 1,
        inflationSlope: -1,
      });
      return new Map(
        [...macroSeries].map(([id, entry]) => [
          id,
          {
            points: keep.includes(id)
              ? entry.points
              : entry.points.filter((p) => p.date.slice(0, 7) <= last),
            unit: entry.unit,
          },
        ])
      );
    };
    const awaiting = (
      macroSeries: ReadonlyMap<string, RawMacroSeriesInput>,
      daily: ReadonlyMap<string, readonly DatePoint[]>
    ) =>
      computeEconomicDashboard({
        asOf: AS_OF,
        calendarEvents: [],
        cotEs: [],
        dailySeries: daily,
        generatedAt: GENERATED_AT,
        macroSeries,
      });
    const fullDaily = buildFullFixture().dailySeries;
    const lateInflation = awaiting(
      officialUntil("2026-11", ["GACDISA066MSFRBNY", "UMCSENT"]),
      fullDaily
    );
    expect(lateInflation.summary.headline).toMatch(
      /^Official growth and inflation data for December 2026 is not fully published yet; market prices point to /
    );
    const lateInflationPillar = lateInflation.pillars.find(
      (p) => p.id === "Inflation"
    );
    expect(lateInflationPillar?.dataDirection).toBe("Insufficient data");
    expect(lateInflationPillar?.summary).toMatch(
      /^Official .+ reports for December 2026 are not published yet; market pricing signals /
    );
    // Two months late still counts as awaited, three months late does not.
    expect(
      awaiting(officialUntil("2026-10"), fullDaily).summary.headline
    ).toContain("not fully published yet");
    expect(
      awaiting(officialUntil("2026-09"), fullDaily).summary.headline
    ).toContain("official data history is still building");
    // A single market series sets the latest month, so there is no market regime.
    expect(
      awaiting(
        officialUntil("2026-11"),
        new Map([["CPER", fullDaily.get("CPER") ?? []]])
      ).summary.headline
    ).toBe(
      "Official growth and inflation data for December 2026 is not fully published yet; market-pricing signals are still building."
    );

    // 6. Sharp last-month regime flip across multiple pillars (triggers biggestMoves sort + Inflation favorable + streak break + Falling toward fear + in-sync gap + neutral sentiment input)
    const flipFixture = buildFullFixture({
      growthSlope: 1,
      inflationSlope: -1,
    });
    // Flip Growth, Inflation, and Labor sharply in the final month (2026-12) so composite flips across 50 and >=2 pillars have |momChange| >= 3
    for (const id of [
      "GACDISA066MSFRBNY",
      "GACDFSA066MSFRBPHI",
      "UMCSENT",
      "WEI",
      "UST10Y",
      "T10Y3M",
    ]) {
      const entry = flipFixture.macroSeries.get(id)!;
      flipFixture.macroSeries.set(id, {
        points: entry.points.map((p, idx) => ({
          date: p.date,
          value: idx === entry.points.length - 1 ? p.value * 0.2 : p.value,
        })),
        unit: entry.unit,
      });
    }
    for (const id of [
      "CPIAUCSL",
      "CPILFESL",
      "PCEPI",
      "PCEPILFE",
      "T5YIE",
      "MICH",
    ]) {
      const entry = flipFixture.macroSeries.get(id)!;
      flipFixture.macroSeries.set(id, {
        points: entry.points.map((p, idx) => ({
          date: p.date,
          value: idx === entry.points.length - 1 ? p.value * 2.5 : p.value,
        })),
        unit: entry.unit,
      });
    }
    for (const id of ["ICSA", "CCSA", "UNRATE", "HY_OAS"]) {
      const entry = flipFixture.macroSeries.get(id)!;
      flipFixture.macroSeries.set(id, {
        points: entry.points.map((p, idx) => ({
          date: p.date,
          value: idx === entry.points.length - 1 ? p.value * 3.0 : p.value,
        })),
        unit: entry.unit,
      });
    }
    // Make sentiment fall sharply over final 15 weeks and keep cohorts within 10 pts (in-sync) + one mid-range input (45..55)
    for (const id of [
      "XRT",
      "XLY",
      "ITB",
      "SPY",
      "ARKK",
      "SPHB",
      "BTC-USD",
      "HYG",
    ]) {
      flipFixture.dailySeries.set(
        id,
        dailySeriesRange(startDaily, 650, (i) => {
          if (i < 555) return 100 + i * 0.2;
          return 211 - (i - 555) * 1.6;
        })
      );
    }
    flipFixture.dailySeries.set(
      "VIX",
      dailySeriesRange(startDaily, 650, (i) => (i < 555 ? 12 : 38))
    );
    const flipOut = computeEconomicDashboard({
      asOf: AS_OF,
      ...flipFixture,
      generatedAt: GENERATED_AT,
    });
    expect(flipOut.summary.biggestMoves.length).toBeGreaterThanOrEqual(2);
    expect(flipOut.sentiment.trendSummary).toContain("Falling toward fear");

    // 7. Mild negative and mild positive 13w sentiment moves hit both signs of "Holding steady"
    for (const drift of [0, 2]) {
      const valAt = (i: number) =>
        i === 46 ? 60 : i === 59 ? 60 + drift : 40 + ((i * 17) % 40);
      const steadyMacro = new Map<string, RawMacroSeriesInput>([
        [
          "UMCSENT",
          {
            points: Array.from({ length: 60 }, (_, i) => ({
              date: addDays("2025-01-03", i * 7),
              value: valAt(i),
            })),
            unit: "index",
          },
        ],
        [
          "MICH",
          {
            points: Array.from({ length: 60 }, (_, i) => ({
              date: addDays("2025-01-03", i * 7),
              value: 10 - valAt(i) * 0.1,
            })),
            unit: "percent",
          },
        ],
      ]);
      const steadyDaily = new Map<string, readonly DatePoint[]>([
        [
          "VIX",
          Array.from({ length: 60 }, (_, i) => ({
            date: addDays("2025-01-03", i * 7),
            value: 50 - valAt(i) * 0.5,
          })),
        ],
        [
          "VIX3M",
          Array.from({ length: 60 }, (_, i) => ({
            date: addDays("2025-01-03", i * 7),
            value: 22,
          })),
        ],
      ]);
      const steadyOut = computeEconomicDashboard({
        asOf: "2026-03-01",
        calendarEvents: [],
        cotEs: [],
        dailySeries: steadyDaily,
        generatedAt: GENERATED_AT,
        macroSeries: steadyMacro,
      });
      expect(steadyOut.sentiment.trendSummary).toContain("Holding steady");
    }

    // In-sync K-gap & Smart-money gap (all 4 cohorts near 50 -> |gap| <= 10)
    const syncMacro = new Map<string, RawMacroSeriesInput>();
    const syncDaily = new Map<string, readonly DatePoint[]>();
    const syncWeeks = Array.from({ length: 65 }, (_, i) => ({
      date: addDays(AS_OF, (i - 64) * 7),
      value: i === 64 ? 50 : i < 32 ? 40 : 60,
    }));
    for (const id of ["UMCSENT", "MICH", "PSAVERT", "JTSQUR"]) {
      syncMacro.set(id, { points: syncWeeks, unit: "index" });
    }
    syncDaily.set(
      "SPY",
      dailySeriesRange(startDaily, 650, (i) => 500 + ((i + 1) % 20))
    );
    syncDaily.set(
      "XLY",
      dailySeriesRange(startDaily, 650, (i) => 100 + ((i + 5) % 10))
    );
    syncDaily.set(
      "XLP",
      dailySeriesRange(startDaily, 650, () => 100)
    );
    syncDaily.set(
      "ITB",
      dailySeriesRange(startDaily, 650, (i) => 100 + ((i + 5) % 10))
    );
    const syncOut = computeEconomicDashboard({
      asOf: AS_OF,
      calendarEvents: [],
      cotEs: [],
      dailySeries: syncDaily,
      generatedAt: GENERATED_AT,
      macroSeries: syncMacro,
    });
    expect(
      syncOut.sentiment.gaps.some((g) =>
        g.interpretation.includes("roughly in sync")
      )
    ).toBe(true);
  });
});

describe("economicDashboard.get server procedure", () => {
  it("enforces operator authentication and authorization", async () => {
    await expect(clientFor({}, null).economicDashboard.get({})).rejects.toThrow(
      ORPCError
    );
    await expect(
      clientFor({}, "other@domain.test").economicDashboard.get({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("returns ready dashboard for operator from mocked PostgreSQL repositories and isolates extra event failures", async () => {
    setEconomicDashboardOptionsForTesting({
      now: () => NOW,
      readExtraCalendarEvents: async () => [
        {
          date: "2026-12-18",
          name: "Core PCE",
          source: "market-watch",
          time: "8:30",
        },
      ],
    });
    const fixture = buildFullFixture();

    const openbb = {
      cot: vi.fn(async () =>
        fixture.cotEs.map((c) => ({
          assetManagerLong: c.assetManagerLong,
          assetManagerShort: c.assetManagerShort,
          category: "asset_manager",
          long: c.assetManagerLong,
          marketCode: "ES",
          openInterest: c.openInterest,
          reportDate: c.reportDate,
          short: c.assetManagerShort,
        }))
      ),
      events: vi.fn(async () => [
        {
          date: "2026-12-16",
          detail: null,
          eventKey: "fomc:2026-12-16",
          kind: "fomc_meeting",
          source: "federal_reserve",
          time: "14:00",
          title: "FOMC Meeting Decision",
        },
      ]),
      macroPoints: vi.fn(async (ids: readonly string[]) => {
        const rows: { date: string; seriesId: string; value: number }[] = [];
        for (const id of ids) {
          const entry = fixture.macroSeries.get(id);
          if (entry === undefined) continue;
          for (const pt of entry.points) {
            rows.push({ date: pt.date, seriesId: id, value: pt.value });
          }
          if (id === "WALCL") {
            rows.push({ date: "2026-12-25", seriesId: id, value: 9_999_999 });
          }
        }
        return rows;
      }),
      macroSeries: vi.fn(async (ids: readonly string[]) =>
        ids.map((id) => ({
          firstDate: "2024-01-15",
          frequency: "monthly",
          id,
          lastDate: "2026-12-15",
          name: id,
          pointCount: 36,
          source: "fred",
          unit: fixture.macroSeries.get(id)?.unit ?? "index",
        }))
      ),
    } as unknown as OpenbbRepository;

    const marketDailySeries: MarketDailySeriesRepository = {
      latestPoints: vi.fn(),
      listSeries: vi.fn(),
      loadSeries: vi.fn(async (ids: readonly string[]) => {
        const map = new Map<string, MarketDailyColumns>();
        for (const id of ids) {
          const pts = fixture.dailySeries.get(id);
          if (pts !== undefined) map.set(id, toColumns(pts));
        }
        return map;
      }),
      replaceSeries: vi.fn(),
      upsertPoints: vi.fn(),
    };

    const res = await clientFor({
      marketDailySeries,
      openbb,
    }).economicDashboard.get({});
    expect(res.status).toBe("ready");
    expect(res.calendar.thisWeek.some((e) => e.name === "Core PCE")).toBe(true);

    // Verify liq_walcl renders real USD billions (not "$0B")
    const liqPillar = res.pillars.find((p) => p.id === "Liquidity");
    const walclRow = liqPillar?.sections
      .flatMap((s) => s.groups)
      .flatMap((g) => g.rows)
      .find((r) => r.id === "liq_walcl");
    expect(walclRow?.latestDisplay).toMatch(/^\$[6789],?\d{3}B$/);

    // Verify quarterly WFRBST01134 produces a valid numeric sentiment score
    const top1Cohort = res.sentiment.cohorts.find((c) => c.id === "top_1_pct");
    const wealthRow = top1Cohort?.inputs.find(
      (i) => i.id === "sent_top1_wealth"
    );
    expect(wealthRow).toBeDefined();
    expect(typeof wealthRow?.score).toBe("number");

    // Verify scoreWeeklySeries bounds trailing window to 3650 calendar days
    const twelveYearPoints: DatePoint[] = [
      { date: "2014-01-03", value: 1000 },
      { date: "2024-01-05", value: 10 },
      { date: "2024-07-05", value: 20 },
      { date: "2025-01-03", value: 30 },
      { date: "2025-07-04", value: 40 },
      { date: "2026-01-02", value: 50 },
    ];
    const boundedScores = scoreWeeklySeries(twelveYearPoints, true, 4);
    expect(boundedScores.get("2026-01-02")).toBe(100);
    expect(
      res.calendar.thisWeek.some((e) => e.name === "FOMC Meeting Decision")
    ).toBe(true);
    expect(ECONOMIC_DASHBOARD_ALL_MACRO_IDS.length).toBeGreaterThan(60);
    expect(ECONOMIC_DASHBOARD_DAILY_TICKER_IDS.length).toBe(18);
  });

  it("handles unconfigured and failing repositories cleanly with fault isolation", async () => {
    setEconomicDashboardOptionsForTesting({
      now: () => new Date("2026-12-20T15:00:00.000Z"), // Sunday branch in mondayOfWeek
      readExtraCalendarEvents: async () => {
        throw new Error("calendar feed offline");
      },
    });
    const unconfigured = await clientFor({}).economicDashboard.get({});
    expect(unconfigured.status).toBe("no_data");
    expect(unconfigured.sourceNotices).toContain(
      ECONOMIC_DASHBOARD_OPENBB_UNCONFIGURED_REASON
    );
    expect(unconfigured.sourceNotices).toContain(
      ECONOMIC_DASHBOARD_DAILY_UNCONFIGURED_REASON
    );

    const failingOpenbb = {
      cot: vi.fn(async () => {
        throw new Error("boom");
      }),
      events: vi.fn(async () => []),
      macroPoints: vi.fn(async () => []),
      macroSeries: vi.fn(async () => []),
    } as unknown as OpenbbRepository;
    const failingDaily: MarketDailySeriesRepository = {
      latestPoints: vi.fn(),
      listSeries: vi.fn(),
      loadSeries: vi.fn(async () => {
        throw new Error("db down");
      }),
      replaceSeries: vi.fn(),
      upsertPoints: vi.fn(),
    };
    const failed = await clientFor({
      marketDailySeries: failingDaily,
      openbb: failingOpenbb,
    }).economicDashboard.get({});
    expect(failed.status).toBe("no_data");
    expect(failed.sourceNotices).toContain(
      ECONOMIC_DASHBOARD_OPENBB_FAILED_REASON
    );
    expect(failed.sourceNotices).toContain(
      ECONOMIC_DASHBOARD_DAILY_FAILED_REASON
    );
  });

  it("uses default clock and skips non-asset-manager COT rows, missing series metadata, empty tickers, and non-finite closes", async () => {
    // Leave options at default (null -> uses new Date() and no readExtraCalendarEvents)
    setEconomicDashboardOptionsForTesting(null);
    const openbb = {
      cot: vi.fn(async () => [
        {
          category: "dealer",
          long: 100,
          marketCode: "ES",
          openInterest: 1000,
          reportDate: "2026-12-08",
          short: 50,
        },
        {
          category: "asset_manager",
          long: 500,
          marketCode: "ES",
          openInterest: 1000,
          reportDate: "2026-12-08",
          short: 100,
        },
      ]),
      events: vi.fn(async () => []),
      macroPoints: vi.fn(async () => [
        { date: "2026-12-01", seriesId: "UMCSENT", value: 65 },
      ]),
      macroSeries: vi.fn(async () => []), // intentionally empty -> unitById fallback null
    } as unknown as OpenbbRepository;

    const marketDailySeries: MarketDailySeriesRepository = {
      latestPoints: vi.fn(),
      listSeries: vi.fn(),
      loadSeries: vi.fn(async () => {
        const map = new Map<string, MarketDailyColumns>();
        // SPY has one NaN and one valid point; XLY has empty columns; others omitted (undefined)
        map.set("SPY", {
          adjClose: [null, null],
          close: [Number.NaN, 600],
          dates: ["2026-12-01", "2026-12-02"],
          high: [null, null],
          low: [null, null],
          open: [null, null],
        });
        map.set("XLY", {
          adjClose: [],
          close: [],
          dates: [],
          high: [],
          low: [],
          open: [],
        });
        return map;
      }),
      replaceSeries: vi.fn(),
      upsertPoints: vi.fn(),
    };

    const res = await clientFor({
      marketDailySeries,
      openbb,
    }).economicDashboard.get({});
    expect(EconomicDashboardOutputSchema.parse(res)).toBeTruthy();
    expect(res.spyTrend.lastPrice).toBe(600);
  });
});
