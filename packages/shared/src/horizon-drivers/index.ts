// Canonical Time-Horizon Price Driver model and defined-risk option DTE alignment for Vertex Research.
// Pure zero-dependency leaf module (no network, no I/O, no orders, no risk-cap edits).
// Preserves owner hard rules verbatim: options only, defined risk always, max loss <= 2% NLV,
// winners run to expiry / close 15:45 ET on expiry day, losers close 3 trading days before expiry.

export const PRICE_DRIVER_IDS = [
  "news_headlines",
  "market_sentiment",
  "macroeconomics",
  "earnings_guidance",
  "growth_valuation",
  "earnings_cash_flow_growth",
  "competitive_advantages",
  "management_culture",
] as const;

export type PriceDriverId = (typeof PRICE_DRIVER_IDS)[number];

export const OPTION_HORIZON_BUCKETS = ["1d", "1w", "1m", "1q", "1y+"] as const;

export type OptionHorizonBucket = (typeof OPTION_HORIZON_BUCKETS)[number];

export const HORIZON_OPTION_STRUCTURES = [
  "callDebitVertical",
  "putDebitVertical",
  "putCreditVertical",
  "callCreditVertical",
  "longCall",
  "longPut",
  "longCalendarSpread",
  "leapsCallDebitVertical",
  "leapsPutDebitVertical",
  "leapsLongCall",
  "leapsLongPut",
] as const;

export type HorizonOptionStructure = (typeof HORIZON_OPTION_STRUCTURES)[number];

export const HORIZON_MISMATCH_SEVERITIES = ["medium", "high"] as const;

export type HorizonMismatchSeverity =
  (typeof HORIZON_MISMATCH_SEVERITIES)[number];

export const HORIZON_ALIGNMENT_STATUSES = [
  "aligned",
  "mixed",
  "mismatched",
] as const;

export type HorizonAlignmentStatus =
  (typeof HORIZON_ALIGNMENT_STATUSES)[number];

export const OPTION_DTE_ALIGNMENT_STATUSES = [
  "aligned",
  "borderline",
  "mismatched",
] as const;

export type OptionDteAlignmentStatus =
  (typeof OPTION_DTE_ALIGNMENT_STATUSES)[number];

export const HORIZON_INFERENCE_CONFIDENCES = ["explicit", "inferred"] as const;

export type HorizonInferenceConfidence =
  (typeof HORIZON_INFERENCE_CONFIDENCES)[number];

export type PriceDriverMeta = Readonly<{
  id: PriceDriverId;
  timeScale: string;
  label: string;
  summary: string;
  bucketIndex: 0 | 1 | 2 | 3 | 4;
  vertexSources: readonly string[];
}>;

export const PRICE_DRIVERS: Readonly<Record<PriceDriverId, PriceDriverMeta>> =
  Object.freeze({
    competitive_advantages: Object.freeze({
      bucketIndex: 4,
      id: "competitive_advantages",
      label: "Competitive advantages",
      summary: "Multi-year reporting durability and balance-sheet resilience",
      timeScale: "10 years",
      vertexSources: Object.freeze([
        "SEC EDGAR reporting longevity",
        "SEC EDGAR debt/equity balance sheet",
      ]),
    }),
    earnings_cash_flow_growth: Object.freeze({
      bucketIndex: 4,
      id: "earnings_cash_flow_growth",
      label: "Earnings & cash flow growth",
      summary: "Operating cash flow generation and multi-year runway",
      timeScale: "5 years",
      vertexSources: Object.freeze([
        "SEC EDGAR operating cash flow & runway",
        "quality compounder & dividend growth screens",
      ]),
    }),
    earnings_guidance: Object.freeze({
      bucketIndex: 3,
      id: "earnings_guidance",
      label: "Earnings & guidance",
      summary: "Quarterly results, management outlook and analyst revisions",
      timeScale: "1 quarter",
      vertexSources: Object.freeze([
        "post-earnings strength radar",
        "analyst upgrade clusters",
        "quarterly SEC filings",
        "3M/6M rotation matrix",
      ]),
    }),
    growth_valuation: Object.freeze({
      bucketIndex: 4,
      id: "growth_valuation",
      label: "Growth & valuation",
      summary: "Expected growth, EV/sales and price/book valuation multiples",
      timeScale: "1 year",
      vertexSources: Object.freeze([
        "SEC EDGAR EV/sales & P/B multiples",
        "annual revenue & YoY growth (TRUE SLAP)",
      ]),
    }),
    macroeconomics: Object.freeze({
      bucketIndex: 2,
      id: "macroeconomics",
      label: "Macroeconomics",
      summary: "Rates, inflation, volatility regimes and sector rotation",
      timeScale: "1 month",
      vertexSources: Object.freeze([
        "FRED macro series",
        "VIX term structure & vol regime",
        "1M sector rotation matrix",
        "IV rank & macro commodity models",
      ]),
    }),
    management_culture: Object.freeze({
      bucketIndex: 4,
      id: "management_culture",
      label: "Management & culture",
      summary: "Capital allocation, buyback vs. dilution and insider buying",
      timeScale: "Decades",
      vertexSources: Object.freeze([
        "SEC EDGAR share-count buyback vs. dilution",
        "insider-clusters purchase confirmation",
      ]),
    }),
    market_sentiment: Object.freeze({
      bucketIndex: 1,
      id: "market_sentiment",
      label: "Market sentiment",
      summary: "Investor mood, options flow, breadth and short-term momentum",
      timeScale: "1 week",
      vertexSources: Object.freeze([
        "options flow & put/call ratio",
        "GEX & hedging pressure",
        "Swinglytics & breadth-90",
        "short-term RSI & mean reversion",
      ]),
    }),
    news_headlines: Object.freeze({
      bucketIndex: 0,
      id: "news_headlines",
      label: "News headlines",
      summary: "Breaking news, event catalysts and intraday market reactions",
      timeScale: "1 day",
      vertexSources: Object.freeze([
        "market-news",
        "earnings calendar & market stress alerts",
        "intraday order flow & volume spikes",
      ]),
    }),
  });

export const OWNER_EXIT_RULE_SUMMARY =
  "Options only, defined risk (<= 2% max loss/trade). Winners may run to expiry (close 15:45 ET, never exercise); losers close 3 NYSE trading days before expiry.";

export type HorizonOptionFormProfile = Readonly<{
  horizon: OptionHorizonBucket;
  label: string;
  minDte: number;
  targetDte: number;
  maxDte: number;
  isLeaps: boolean;
  preferredStructures: readonly HorizonOptionStructure[];
  primaryDrivers: readonly PriceDriverId[];
  secondaryDrivers: readonly PriceDriverId[];
  exitRuleSummary: string;
}>;

/**
 * Canonical weight matrix (basis-point exact: every column sums to 1.00).
 * Drivers with weight 0 are off-horizon and flagged when used as thesis signals.
 */
export const HORIZON_DRIVER_WEIGHTS: Readonly<
  Record<OptionHorizonBucket, Readonly<Record<PriceDriverId, number>>>
> = Object.freeze({
  "1d": Object.freeze({
    competitive_advantages: 0,
    earnings_cash_flow_growth: 0,
    earnings_guidance: 0.05,
    growth_valuation: 0,
    macroeconomics: 0.1,
    management_culture: 0,
    market_sentiment: 0.25,
    news_headlines: 0.6,
  }),
  "1m": Object.freeze({
    competitive_advantages: 0,
    earnings_cash_flow_growth: 0,
    earnings_guidance: 0.2,
    growth_valuation: 0.1,
    macroeconomics: 0.45,
    management_culture: 0,
    market_sentiment: 0.2,
    news_headlines: 0.05,
  }),
  "1q": Object.freeze({
    competitive_advantages: 0,
    earnings_cash_flow_growth: 0.1,
    earnings_guidance: 0.45,
    growth_valuation: 0.2,
    macroeconomics: 0.2,
    management_culture: 0,
    market_sentiment: 0.05,
    news_headlines: 0,
  }),
  "1w": Object.freeze({
    competitive_advantages: 0,
    earnings_cash_flow_growth: 0,
    earnings_guidance: 0.1,
    growth_valuation: 0.05,
    macroeconomics: 0.2,
    management_culture: 0,
    market_sentiment: 0.45,
    news_headlines: 0.2,
  }),
  "1y+": Object.freeze({
    competitive_advantages: 0.2,
    earnings_cash_flow_growth: 0.3,
    earnings_guidance: 0.05,
    growth_valuation: 0.3,
    macroeconomics: 0,
    management_culture: 0.15,
    market_sentiment: 0,
    news_headlines: 0,
  }),
});

export const OPTION_HORIZON_PROFILES: Readonly<
  Record<OptionHorizonBucket, HorizonOptionFormProfile>
> = Object.freeze({
  "1d": Object.freeze({
    exitRuleSummary: OWNER_EXIT_RULE_SUMMARY,
    horizon: "1d",
    isLeaps: false,
    label: "Intraday / Event (1 day)",
    maxDte: 14,
    minDte: 7,
    preferredStructures: Object.freeze([
      "callDebitVertical",
      "putDebitVertical",
      "longCall",
      "longPut",
    ] as const),
    primaryDrivers: Object.freeze(["news_headlines"] as const),
    secondaryDrivers: Object.freeze([
      "market_sentiment",
      "macroeconomics",
    ] as const),
    targetDte: 7,
  }),
  "1m": Object.freeze({
    exitRuleSummary: OWNER_EXIT_RULE_SUMMARY,
    horizon: "1m",
    isLeaps: false,
    label: "Macro / Monthly (1 month)",
    maxDte: 75,
    minDte: 31,
    preferredStructures: Object.freeze([
      "callDebitVertical",
      "putDebitVertical",
      "putCreditVertical",
      "callCreditVertical",
      "longCalendarSpread",
    ] as const),
    primaryDrivers: Object.freeze(["macroeconomics"] as const),
    secondaryDrivers: Object.freeze([
      "market_sentiment",
      "earnings_guidance",
      "growth_valuation",
    ] as const),
    targetDte: 45,
  }),
  "1q": Object.freeze({
    exitRuleSummary: OWNER_EXIT_RULE_SUMMARY,
    horizon: "1q",
    isLeaps: false,
    label: "Earnings / Quarterly (1 quarter)",
    maxDte: 180,
    minDte: 90,
    preferredStructures: Object.freeze([
      "callDebitVertical",
      "putDebitVertical",
      "longCall",
      "longPut",
    ] as const),
    primaryDrivers: Object.freeze(["earnings_guidance"] as const),
    secondaryDrivers: Object.freeze([
      "macroeconomics",
      "growth_valuation",
      "earnings_cash_flow_growth",
    ] as const),
    targetDte: 120,
  }),
  "1w": Object.freeze({
    exitRuleSummary: OWNER_EXIT_RULE_SUMMARY,
    horizon: "1w",
    isLeaps: false,
    label: "Swing / Sentiment (1 week)",
    maxDte: 30,
    minDte: 15,
    preferredStructures: Object.freeze([
      "callDebitVertical",
      "putDebitVertical",
      "putCreditVertical",
      "callCreditVertical",
    ] as const),
    primaryDrivers: Object.freeze(["market_sentiment"] as const),
    secondaryDrivers: Object.freeze([
      "news_headlines",
      "macroeconomics",
      "earnings_guidance",
    ] as const),
    targetDte: 21,
  }),
  "1y+": Object.freeze({
    exitRuleSummary: OWNER_EXIT_RULE_SUMMARY,
    horizon: "1y+",
    isLeaps: true,
    label: "LEAPS / Multi-Year (1 year to decades)",
    maxDte: 730,
    minDte: 365,
    preferredStructures: Object.freeze([
      "leapsCallDebitVertical",
      "leapsPutDebitVertical",
      "leapsLongCall",
      "leapsLongPut",
    ] as const),
    primaryDrivers: Object.freeze([
      "growth_valuation",
      "earnings_cash_flow_growth",
      "competitive_advantages",
      "management_culture",
    ] as const),
    secondaryDrivers: Object.freeze(["earnings_guidance"] as const),
    targetDte: 450,
  }),
});

const BUCKET_INDEX: Readonly<Record<OptionHorizonBucket, number>> =
  Object.freeze({
    "1d": 0,
    "1m": 2,
    "1q": 3,
    "1w": 1,
    "1y+": 4,
  });

export type HorizonMismatchWarning = Readonly<{
  code:
    | "dte-invalid"
    | "dte-near-loser-cut"
    | "dte-outside-optimal-band"
    | "dte-horizon-mismatch"
    | "signal-horizon-mismatch";
  severity: HorizonMismatchSeverity;
  message: string;
  driver?: PriceDriverId;
}>;

export type OptionDteAlignment = Readonly<{
  dte: number;
  dteBucket: OptionHorizonBucket | null;
  expectedHorizon: OptionHorizonBucket;
  recommendedMinDte: number;
  recommendedTargetDte: number;
  recommendedMaxDte: number;
  status: OptionDteAlignmentStatus;
  warning: HorizonMismatchWarning | null;
}>;

/**
 * Maps any positive finite DTE to its disjoint canonical horizon bucket, or null for <= 0 / non-finite.
 * Intervals: (0, 14] -> 1d, (14, 30] -> 1w, (30, 89] -> 1m, (89, 364] -> 1q, [365, inf) -> 1y+.
 */
export const horizonBucketForDte = (
  dte: number
): OptionHorizonBucket | null => {
  if (!Number.isFinite(dte) || dte <= 0) return null;
  if (dte <= 14) return "1d";
  if (dte <= 30) return "1w";
  if (dte <= 89) return "1m";
  if (dte <= 364) return "1q";
  return "1y+";
};

export const selectOptionFormForHorizon = (
  horizon: OptionHorizonBucket
): HorizonOptionFormProfile => OPTION_HORIZON_PROFILES[horizon];

export const evaluateOptionDteAlignment = (
  expectedHorizon: OptionHorizonBucket,
  dte: number
): OptionDteAlignment => {
  const profile = OPTION_HORIZON_PROFILES[expectedHorizon];
  const dteBucket = horizonBucketForDte(dte);
  if (dteBucket === null) {
    return {
      dte,
      dteBucket: null,
      expectedHorizon,
      recommendedMaxDte: profile.maxDte,
      recommendedMinDte: profile.minDte,
      recommendedTargetDte: profile.targetDte,
      status: "mismatched",
      warning: {
        code: "dte-invalid",
        message: `Option DTE must be a positive finite number (expected ${profile.minDte}-${profile.maxDte} DTE for ${expectedHorizon}).`,
        severity: "high",
      },
    };
  }
  if (dte >= profile.minDte && dte <= profile.maxDte) {
    return {
      dte,
      dteBucket,
      expectedHorizon,
      recommendedMaxDte: profile.maxDte,
      recommendedMinDte: profile.minDte,
      recommendedTargetDte: profile.targetDte,
      status: "aligned",
      warning: null,
    };
  }
  if (dteBucket === expectedHorizon) {
    const nearLoserCut = expectedHorizon === "1d" && dte < profile.minDte;
    return {
      dte,
      dteBucket,
      expectedHorizon,
      recommendedMaxDte: profile.maxDte,
      recommendedMinDte: profile.minDte,
      recommendedTargetDte: profile.targetDte,
      status: "borderline",
      warning: {
        code: nearLoserCut ? "dte-near-loser-cut" : "dte-outside-optimal-band",
        message: nearLoserCut
          ? `${dte} DTE sits inside or near the 3-trading-day loser-cut window; prefer ${profile.minDte}-${profile.maxDte} DTE (target ${profile.targetDte}) for ${expectedHorizon} defined-risk structures.`
          : `${dte} DTE falls in the ${expectedHorizon} bucket but outside the optimal ${profile.minDte}-${profile.maxDte} DTE band (target ${profile.targetDte}).`,
        severity: "medium",
      },
    };
  }
  const distance = Math.abs(
    BUCKET_INDEX[dteBucket] - BUCKET_INDEX[expectedHorizon]
  );
  const direction =
    BUCKET_INDEX[dteBucket] < BUCKET_INDEX[expectedHorizon]
      ? "too short"
      : "too long";
  const status: OptionDteAlignmentStatus =
    distance === 1 ? "borderline" : "mismatched";
  const severity: HorizonMismatchSeverity = distance === 1 ? "medium" : "high";
  return {
    dte,
    dteBucket,
    expectedHorizon,
    recommendedMaxDte: profile.maxDte,
    recommendedMinDte: profile.minDte,
    recommendedTargetDte: profile.targetDte,
    status,
    warning: {
      code: "dte-horizon-mismatch",
      message: `${dte} DTE (${dteBucket}) is ${direction} for a ${expectedHorizon} thesis; prefer ${profile.minDte}-${profile.maxDte} DTE (target ${profile.targetDte}).`,
      severity,
    },
  };
};

export type HorizonSignalInput = Readonly<{
  driver: PriceDriverId;
  /** Normalized signal strength in [0, 1] (clamped). */
  score: number;
  /** Optional relative intra-driver weight (defaults to 1). */
  weight?: number | undefined;
  label?: string | undefined;
  /** "entry_timing" signals are tracked separately without polluting thesis weights. */
  role?: "thesis" | "entry_timing" | undefined;
}>;

export type HorizonSignalBreakdown = Readonly<{
  driver: PriceDriverId;
  label: string;
  role: "thesis" | "entry_timing";
  rawScore: number;
  matrixWeight: number;
  effectiveWeight: number;
  aligned: boolean;
}>;

export type HorizonSignalScoreResult = Readonly<{
  horizon: OptionHorizonBucket;
  weightedScore: number | null;
  alignmentRatio: number;
  activeDrivers: readonly PriceDriverId[];
  timingSignals: readonly HorizonSignalBreakdown[];
  mismatches: readonly HorizonMismatchWarning[];
  signalBreakdown: readonly HorizonSignalBreakdown[];
  status: HorizonAlignmentStatus;
}>;

const clampUnit = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
};

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

interface GroupedDriver {
  sumScore: number;
  sumWeight: number;
  labels: string[];
}

const groupThesisByDriver = (
  signals: readonly HorizonSignalInput[],
  weights: Readonly<Record<PriceDriverId, number>>
): Readonly<{
  byDriver: Map<PriceDriverId, GroupedDriver>;
  timingSignals: HorizonSignalBreakdown[];
}> => {
  const timingSignals: HorizonSignalBreakdown[] = [];
  const byDriver = new Map<PriceDriverId, GroupedDriver>();

  for (const signal of signals) {
    const rawScore = clampUnit(signal.score);
    const matrixWeight = weights[signal.driver];
    const label = signal.label ?? PRICE_DRIVERS[signal.driver].label;
    if (signal.role === "entry_timing") {
      timingSignals.push({
        aligned: matrixWeight > 0,
        driver: signal.driver,
        effectiveWeight: 0,
        label,
        matrixWeight,
        rawScore,
        role: "entry_timing",
      });
      continue;
    }
    const w =
      signal.weight !== undefined &&
      Number.isFinite(signal.weight) &&
      signal.weight > 0
        ? signal.weight
        : 1;
    const entry = byDriver.get(signal.driver);
    if (entry === undefined) {
      byDriver.set(signal.driver, {
        labels: [label],
        sumScore: rawScore * w,
        sumWeight: w,
      });
    } else {
      entry.sumScore += rawScore * w;
      entry.sumWeight += w;
      if (!entry.labels.includes(label)) entry.labels.push(label);
    }
  }
  return { byDriver, timingSignals };
};

const alignmentStatusOf = (
  totalThesis: number,
  weightedScore: number | null,
  alignmentRatio: number,
  mismatches: readonly HorizonMismatchWarning[]
): HorizonAlignmentStatus => {
  if (mismatches.length === 0) return "aligned";
  const hasHighMismatch = mismatches.some((item) => item.severity === "high");
  if (
    (totalThesis > 0 && weightedScore === null) ||
    (hasHighMismatch && alignmentRatio < 0.5)
  ) {
    return "mismatched";
  }
  return "mixed";
};

export const scoreHorizonSignals = (
  horizon: OptionHorizonBucket,
  signals: readonly HorizonSignalInput[]
): HorizonSignalScoreResult => {
  const weights = HORIZON_DRIVER_WEIGHTS[horizon];
  const horizonIdx = BUCKET_INDEX[horizon];
  const { byDriver, timingSignals } = groupThesisByDriver(signals, weights);

  let totalMatrixWeight = 0;
  for (const driver of byDriver.keys()) {
    totalMatrixWeight += weights[driver];
  }

  const signalBreakdown: HorizonSignalBreakdown[] = [];
  const activeDrivers: PriceDriverId[] = [];
  const mismatches: HorizonMismatchWarning[] = [];
  let weightedSum = 0;
  let alignedCount = 0;

  for (const [driver, grouped] of byDriver.entries()) {
    const rawScore = round4(grouped.sumScore / grouped.sumWeight);
    const matrixWeight = weights[driver];
    const aligned = matrixWeight > 0;
    const effectiveWeight =
      aligned && totalMatrixWeight > 0
        ? round4(matrixWeight / totalMatrixWeight)
        : 0;
    signalBreakdown.push({
      aligned,
      driver,
      effectiveWeight,
      label: grouped.labels.join(", "),
      matrixWeight,
      rawScore,
      role: "thesis",
    });
    if (aligned) {
      alignedCount += 1;
      activeDrivers.push(driver);
      weightedSum += rawScore * matrixWeight;
    } else {
      const driverMeta = PRICE_DRIVERS[driver];
      const distance = Math.abs(driverMeta.bucketIndex - horizonIdx);
      mismatches.push({
        code: "signal-horizon-mismatch",
        driver,
        message: `${driverMeta.label} (${driverMeta.timeScale}) has 0% canonical weight for a ${horizon} horizon and is down-weighted to 0.`,
        severity: distance >= 2 ? "high" : "medium",
      });
    }
  }

  const weightedScore =
    totalMatrixWeight > 0 ? round4(weightedSum / totalMatrixWeight) : null;
  const totalThesis = byDriver.size;
  const alignmentRatio =
    totalThesis === 0 ? 1 : round4(alignedCount / totalThesis);
  const status = alignmentStatusOf(
    totalThesis,
    weightedScore,
    alignmentRatio,
    mismatches
  );

  return {
    activeDrivers,
    alignmentRatio,
    horizon,
    mismatches,
    signalBreakdown: [...signalBreakdown, ...timingSignals],
    status,
    timingSignals,
    weightedScore,
  };
};

export type HorizonAlignmentSummary = Readonly<{
  horizon: OptionHorizonBucket;
  confidence: HorizonInferenceConfidence;
  primaryDrivers: readonly PriceDriverId[];
  detectedDrivers: readonly PriceDriverId[];
  timingDrivers: readonly PriceDriverId[];
  recommendedDte: Readonly<{ min: number; target: number; max: number }>;
  preferredStructures: readonly HorizonOptionStructure[];
  isLeaps: boolean;
  weightedScore: number | null;
  alignmentRatio: number;
  dteAlignment: OptionDteAlignment | null;
  mismatches: readonly HorizonMismatchWarning[];
  status: HorizonAlignmentStatus;
  note: string | null;
}>;

export type StrategyHorizonInferenceInput = Readonly<{
  slug?: string | null | undefined;
  name?: string | null | undefined;
  description?: string | null | undefined;
  tags?: readonly string[] | undefined;
  section?: string | null | undefined;
  paramNames?: readonly string[] | undefined;
  timeframe?: string | null | undefined;
  dteTarget?: number | null | undefined;
  declaredHorizon?: OptionHorizonBucket | undefined;
  declaredDrivers?: readonly PriceDriverId[] | undefined;
  timingDrivers?: readonly PriceDriverId[] | undefined;
}>;

type KeywordRule = Readonly<{
  pattern: RegExp;
  horizon: OptionHorizonBucket;
  driver: PriceDriverId;
  weight: number;
}>;

const KEYWORD_RULES: readonly KeywordRule[] = Object.freeze([
  {
    driver: "news_headlines",
    horizon: "1d",
    pattern:
      /\b(intraday|0dte|news|headline|catalyst|volume[-_ ]spike|order[-_ ]flow|flow[-_ ]control|amt[-_ ]auction|close[-_ ]to[-_ ]open|market[-_ ]stress|earnings[-_ ]calendar|rvol)\b/iu,
    weight: 4,
  },
  {
    driver: "market_sentiment",
    horizon: "1w",
    pattern:
      /\b(sentiment|swing|opex|turn[-_ ]of[-_ ]the[-_ ]month|mean[-_ ]?rev|meanrev|z[-_ ]?score|triple[-_ ]rsi|rsi|options[-_ ]flow|bullish[-_ ]premium|smart[-_ ]money|breadth|gex|pullback|reclaim|breakout|short[-_ ]strangle)\b/iu,
    weight: 3,
  },
  {
    driver: "macroeconomics",
    horizon: "1m",
    pattern:
      /\b(macro|fed|gold[-_ ]fed|oil[-_ ]predicts|vix|iv[-_ ]rank|vol[-_ ]?regime|vrp|sector[-_ ]rotation|sector[-_ ]leadership|asset[-_ ]class|calendar[-_ ]spread|seasonality|carry|inflation|rates|rotation)\b/iu,
    weight: 3,
  },
  {
    driver: "earnings_guidance",
    horizon: "1q",
    pattern:
      /\b(post[-_ ]earnings|earnings|guidance|analyst[-_ ]upgrade|pead|quarterly|donchian|trend[-_ ]trio|sma30|momentum[-_ ]rotation)\b/iu,
    weight: 3,
  },
  {
    driver: "growth_valuation",
    horizon: "1y+",
    pattern:
      /\b(leaps|valuation|deep[-_ ]value|ev\/sales|price\/book|growth[-_ ]valuation|200[-_ ]day)\b/iu,
    weight: 4,
  },
  {
    driver: "earnings_cash_flow_growth",
    horizon: "1y+",
    pattern:
      /\b(compounders?|cash[-_ ]flow|fcf|dividend[-_ ]growth|quality[-_ ]breakout|runway)\b/iu,
    weight: 4,
  },
  {
    driver: "competitive_advantages",
    horizon: "1y+",
    pattern: /\b(moat|competitive[-_ ]advantage|roic|longevity|durability)\b/iu,
    weight: 4,
  },
  {
    driver: "management_culture",
    horizon: "1y+",
    pattern:
      /\b(insider[-_ ]purchase|insider[-_ ]cluster|buyback|capital[-_ ]allocation|management|culture)\b/iu,
    weight: 3,
  },
]);

const addDriver = (list: PriceDriverId[], driver: PriceDriverId): void => {
  if (!list.includes(driver)) list.push(driver);
};

const collectInferenceScores = (
  input: StrategyHorizonInferenceInput
): Readonly<{
  scores: Record<OptionHorizonBucket, number>;
  detectedDrivers: PriceDriverId[];
}> => {
  const scores: Record<OptionHorizonBucket, number> = {
    "1d": 0,
    "1m": 0,
    "1q": 0,
    "1w": 0,
    "1y+": 0,
  };
  const detectedDrivers: PriceDriverId[] = [];

  for (const driver of input.declaredDrivers ?? []) {
    addDriver(detectedDrivers, driver);
    scores[OPTION_HORIZON_BUCKETS[PRICE_DRIVERS[driver].bucketIndex]] += 4;
  }

  const tagText = (input.tags ?? []).join(" ");
  const coreText = [input.slug, input.name, input.section]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join(" ");
  const fullText = [
    coreText,
    input.description ?? "",
    (input.paramNames ?? []).join(" "),
  ]
    .filter((part) => part !== "")
    .join(" ");

  for (const rule of KEYWORD_RULES) {
    if (rule.pattern.test(tagText)) {
      scores[rule.horizon] += rule.weight + 2;
      addDriver(detectedDrivers, rule.driver);
    } else if (rule.pattern.test(coreText)) {
      scores[rule.horizon] += rule.weight + 1;
      addDriver(detectedDrivers, rule.driver);
    } else if (rule.pattern.test(fullText)) {
      scores[rule.horizon] += rule.weight;
      addDriver(detectedDrivers, rule.driver);
    }
  }

  if (input.timeframe === "5m" || input.timeframe === "15m") {
    scores["1d"] += 5;
    addDriver(detectedDrivers, "news_headlines");
  }

  return { detectedDrivers, scores };
};

const resolveHorizonChoice = (
  input: StrategyHorizonInferenceInput,
  scores: Readonly<Record<OptionHorizonBucket, number>>
): Readonly<{
  horizon: OptionHorizonBucket;
  confidence: HorizonInferenceConfidence;
}> => {
  if (input.declaredHorizon !== undefined) {
    return { confidence: "explicit", horizon: input.declaredHorizon };
  }
  let best: OptionHorizonBucket | null = null;
  let bestScore = 0;
  for (const bucket of OPTION_HORIZON_BUCKETS) {
    if (scores[bucket] > bestScore) {
      best = bucket;
      bestScore = scores[bucket];
    }
  }
  if (best !== null) {
    const isIntradayTf = input.timeframe === "5m" || input.timeframe === "15m";
    return {
      confidence: isIntradayTf ? "explicit" : "inferred",
      horizon: best,
    };
  }
  const dteBucket =
    input.dteTarget === undefined || input.dteTarget === null
      ? null
      : horizonBucketForDte(input.dteTarget);
  if (dteBucket !== null) {
    return { confidence: "explicit", horizon: dteBucket };
  }
  return { confidence: "inferred", horizon: "1m" };
};

export const classifyStrategyHorizon = (
  input: StrategyHorizonInferenceInput
): HorizonAlignmentSummary => {
  const { scores, detectedDrivers } = collectInferenceScores(input);
  const timingDrivers: PriceDriverId[] = [...(input.timingDrivers ?? [])];
  const { horizon, confidence } = resolveHorizonChoice(input, scores);
  const profile = OPTION_HORIZON_PROFILES[horizon];

  const signalScore = scoreHorizonSignals(horizon, [
    ...detectedDrivers.map((driver) => ({
      driver,
      role: "thesis" as const,
      score: 1,
    })),
    ...timingDrivers.map((driver) => ({
      driver,
      role: "entry_timing" as const,
      score: 1,
    })),
  ]);

  const dteAlignment =
    input.dteTarget === undefined || input.dteTarget === null
      ? null
      : evaluateOptionDteAlignment(horizon, input.dteTarget);

  const mismatches: HorizonMismatchWarning[] = [...signalScore.mismatches];
  if (dteAlignment?.warning !== null && dteAlignment?.warning !== undefined) {
    mismatches.push(dteAlignment.warning);
  }

  let status: HorizonAlignmentStatus = signalScore.status;
  if (dteAlignment?.status === "mismatched") {
    status = "mismatched";
  } else if (dteAlignment?.status === "borderline" && status === "aligned") {
    status = "mixed";
  }

  const note =
    detectedDrivers.length === 0 && input.declaredHorizon === undefined
      ? `No explicit horizon driver keywords detected; defaulted to ${horizon} (${profile.minDte}-${profile.maxDte} DTE).`
      : null;

  return {
    alignmentRatio: signalScore.alignmentRatio,
    confidence,
    detectedDrivers,
    dteAlignment,
    horizon,
    isLeaps: profile.isLeaps,
    mismatches,
    note,
    preferredStructures: profile.preferredStructures,
    primaryDrivers: profile.primaryDrivers,
    recommendedDte: {
      max: profile.maxDte,
      min: profile.minDte,
      target: profile.targetDte,
    },
    status,
    timingDrivers,
    weightedScore: null,
  };
};

export type DeepValueCriterionKey =
  | "timeHorizon"
  | "risk"
  | "upside"
  | "entry"
  | "substance"
  | "longevity"
  | "alignment"
  | "price";

export type DeepValueCriterionMapping = Readonly<{
  driver: PriceDriverId;
  role: "thesis" | "entry_timing";
}>;

/** Maps every TRUE SLAP criterion to its canonical price driver and thesis/timing role. */
export const DEEP_VALUE_CRITERION_DRIVERS: Readonly<
  Record<DeepValueCriterionKey, DeepValueCriterionMapping>
> = Object.freeze({
  alignment: Object.freeze({
    driver: "management_culture",
    role: "thesis",
  }),
  entry: Object.freeze({
    driver: "market_sentiment",
    role: "entry_timing",
  }),
  longevity: Object.freeze({
    driver: "competitive_advantages",
    role: "thesis",
  }),
  price: Object.freeze({
    driver: "growth_valuation",
    role: "thesis",
  }),
  risk: Object.freeze({
    driver: "competitive_advantages",
    role: "thesis",
  }),
  substance: Object.freeze({
    driver: "growth_valuation",
    role: "thesis",
  }),
  timeHorizon: Object.freeze({
    driver: "earnings_cash_flow_growth",
    role: "thesis",
  }),
  upside: Object.freeze({
    driver: "growth_valuation",
    role: "thesis",
  }),
});

export const evaluateDeepValueHorizonAlignment = (
  criteria: Readonly<
    Partial<Record<DeepValueCriterionKey, Readonly<{ score: number | null }>>>
  >,
  targetHorizon: OptionHorizonBucket = "1y+"
): HorizonAlignmentSummary => {
  const signals: HorizonSignalInput[] = [];
  const detectedDrivers: PriceDriverId[] = [];
  const timingDrivers: PriceDriverId[] = [];

  for (const key of Object.keys(
    DEEP_VALUE_CRITERION_DRIVERS
  ) as DeepValueCriterionKey[]) {
    const mapping = DEEP_VALUE_CRITERION_DRIVERS[key];
    const result = criteria[key];
    if (result === undefined || result.score === null) continue;
    const normalized = clampUnit(result.score / 2);
    signals.push({
      driver: mapping.driver,
      label: key,
      role: mapping.role,
      score: normalized,
    });
    if (mapping.role === "entry_timing") {
      addDriver(timingDrivers, mapping.driver);
    } else {
      addDriver(detectedDrivers, mapping.driver);
    }
  }

  const profile = OPTION_HORIZON_PROFILES[targetHorizon];
  const scored = scoreHorizonSignals(targetHorizon, signals);

  return {
    alignmentRatio: scored.alignmentRatio,
    confidence: "explicit",
    detectedDrivers,
    dteAlignment: null,
    horizon: targetHorizon,
    isLeaps: profile.isLeaps,
    mismatches: scored.mismatches,
    note: "TRUE SLAP combines 7 multi-year fundamental/durability/allocation thesis criteria with 1 short-term entry-timing proxy (entry).",
    preferredStructures: profile.preferredStructures,
    primaryDrivers: profile.primaryDrivers,
    recommendedDte: {
      max: profile.maxDte,
      min: profile.minDte,
      target: profile.targetDte,
    },
    status: scored.status,
    timingDrivers,
    weightedScore: scored.weightedScore,
  };
};

export type RotationHorizonPeriod = "1D" | "1M" | "3M" | "6M";

const ROTATION_PERIOD_CONFIG: Readonly<
  Record<
    RotationHorizonPeriod,
    Readonly<{
      horizon: OptionHorizonBucket;
      detectedDrivers: readonly PriceDriverId[];
      note: string;
    }>
  >
> = Object.freeze({
  "1D": Object.freeze({
    detectedDrivers: Object.freeze([
      "news_headlines",
      "market_sentiment",
    ] as const),
    horizon: "1d",
    note: "1D rotation reflects breaking-news reactions and intraday sentiment; pair with short event DTEs.",
  }),
  "1M": Object.freeze({
    detectedDrivers: Object.freeze([
      "macroeconomics",
      "market_sentiment",
    ] as const),
    horizon: "1m",
    note: "1M rotation tracks macro regimes and sector capital flows; pair with 31-75 DTE monthly verticals.",
  }),
  "3M": Object.freeze({
    detectedDrivers: Object.freeze([
      "earnings_guidance",
      "macroeconomics",
    ] as const),
    horizon: "1q",
    note: "3M rotation captures quarterly earnings and guidance revisions; pair with 90-180 DTE quarterly structures.",
  }),
  "6M": Object.freeze({
    detectedDrivers: Object.freeze([
      "earnings_guidance",
      "growth_valuation",
    ] as const),
    horizon: "1q",
    note: "6M rotation bridges quarterly earnings momentum into 1-year growth & valuation leadership.",
  }),
});

export const rotationMatrixHorizonAlignment = (
  period: RotationHorizonPeriod
): HorizonAlignmentSummary => {
  const cfg = ROTATION_PERIOD_CONFIG[period];
  const profile = OPTION_HORIZON_PROFILES[cfg.horizon];
  return {
    alignmentRatio: 1,
    confidence: "explicit",
    detectedDrivers: cfg.detectedDrivers,
    dteAlignment: null,
    horizon: cfg.horizon,
    isLeaps: profile.isLeaps,
    mismatches: [],
    note: cfg.note,
    preferredStructures: profile.preferredStructures,
    primaryDrivers: profile.primaryDrivers,
    recommendedDte: {
      max: profile.maxDte,
      min: profile.minDte,
      target: profile.targetDte,
    },
    status: "aligned",
    timingDrivers: [],
    weightedScore: null,
  };
};
