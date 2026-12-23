// What: defined-risk options desk and scaling calculators for the Quant lab:
// 1. PMCC / Diagonal & Calendar Term-Structure Analyzer
// 2. Portfolio Greeks & Defined-Risk Delta-Neutral Rebalancer
// 3. VIX Term-Structure & Defined-Risk Tail-Hedge Comparator
// 4. Earnings Implied-Move & IV-Crush Analyzer (blocks short options in earnings week)
// 5. Fixed-Risk Multi-Leg Option Scaling & Trailing Planner
// Used by: apps/web/src/features/quant-lab/calculators.ts and chart-models.ts.
// Research math only: defined-risk options only (no shares ever, no short options in earnings week
// or on 3x leveraged ETFs, 2% NLV max-loss gate, 6% LEAPS / 2% short-dated caps, no orders).
import { blackScholes } from "./options.ts";

export const VERTEX_MAX_LOSS_NLV_PCT = 0.02;
const VERTEX_LEAPS_CAP_NLV_PCT = 0.06;
const VERTEX_SHORT_CAP_NLV_PCT = 0.02;
const VERTEX_LEAPS_MIN_DAYS = 365;
export const VERTEX_LOSER_EXIT_DAYS_BEFORE_EXPIRY = 3;

const CONTRACT_MULTIPLIER = 100;
const DAYS_PER_YEAR = 365;

const requirePositive = (value: number, label: string): void => {
  if (!(Number.isFinite(value) && value > 0))
    throw new RangeError(`${label} must be > 0.`);
};

const requireNonNegative = (value: number, label: string): void => {
  if (!(Number.isFinite(value) && value >= 0))
    throw new RangeError(`${label} must be >= 0.`);
};

const requireFinite = (value: number, label: string): void => {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite.`);
};

const requireFlag = (value: number, label: string): boolean => {
  if (value !== 0 && value !== 1)
    throw new RangeError(`${label} must be 0 (no) or 1 (yes).`);
  return value === 1;
};

/* -------------------------------------------------------------------------- */
/* 1. PMCC / Diagonal & Calendar Term-Structure Analyzer                      */
/* -------------------------------------------------------------------------- */

export type PmccDiagonalInput = Readonly<{
  spot: number;
  longStrike: number;
  longDays: number;
  longIv: number;
  shortStrike: number;
  shortDays: number;
  shortIv: number;
  rate: number;
  dividendYield: number;
  accountNlv: number;
  contracts: number;
  earningsInShortWindow: number;
  leveragedEtf: number;
}>;

export type PmccDiagonalReport = Readonly<{
  longCallPrice: number;
  shortCallPrice: number;
  netDebitPerShare: number;
  totalDebitDollars: number;
  debitNlvPct: number;
  longIntrinsic: number;
  longExtrinsic: number;
  upsideSafetyMargin: number;
  rallySafe: boolean;
  ivTermSpread: number;
  annualizedShortYield: number;
  netDelta: number;
  netThetaPerDay: number;
  netVega: number;
  isLeaps: boolean;
  policyPassed: boolean;
  policyReasons: readonly string[];
}>;

export const pmccDiagonalAnalysis = (
  input: PmccDiagonalInput
): PmccDiagonalReport => {
  requirePositive(input.spot, "Spot price");
  requirePositive(input.longStrike, "Long call strike");
  requirePositive(input.shortStrike, "Short call strike");
  requirePositive(input.longDays, "Long expiry days");
  requirePositive(input.shortDays, "Short expiry days");
  requirePositive(input.longIv, "Long IV");
  requirePositive(input.shortIv, "Short IV");
  requirePositive(input.accountNlv, "Account NLV");
  requirePositive(input.contracts, "Contracts");
  if (!Number.isInteger(input.contracts))
    throw new RangeError("Contracts must be a whole number.");
  if (input.shortDays >= input.longDays)
    throw new RangeError(
      "Short expiry days must be less than long expiry days."
    );
  if (input.shortStrike <= input.longStrike)
    throw new RangeError(
      "Short strike must be above long strike for a PMCC diagonal."
    );

  const earningsBlock = requireFlag(
    input.earningsInShortWindow,
    "Earnings in short window"
  );
  const leveragedBlock = requireFlag(input.leveragedEtf, "3x leveraged ETF");

  const longLeg = blackScholes({
    dividendYield: input.dividendYield,
    rate: input.rate,
    spot: input.spot,
    strike: input.longStrike,
    volatility: input.longIv,
    years: input.longDays / DAYS_PER_YEAR,
  });
  const shortLeg = blackScholes({
    dividendYield: input.dividendYield,
    rate: input.rate,
    spot: input.spot,
    strike: input.shortStrike,
    volatility: input.shortIv,
    years: input.shortDays / DAYS_PER_YEAR,
  });

  const netDebitPerShare = longLeg.call.price - shortLeg.call.price;
  if (!(netDebitPerShare > 0))
    throw new RangeError("Net debit must be positive for a debit diagonal.");

  const totalDebitDollars =
    netDebitPerShare * CONTRACT_MULTIPLIER * input.contracts;
  const debitNlvPct = totalDebitDollars / input.accountNlv;
  const upsideSafetyMargin =
    input.shortStrike - input.longStrike - netDebitPerShare;
  const rallySafe = upsideSafetyMargin >= 0;
  const isLeaps = input.longDays >= VERTEX_LEAPS_MIN_DAYS;
  const premiumCapPct = isLeaps
    ? VERTEX_LEAPS_CAP_NLV_PCT
    : VERTEX_SHORT_CAP_NLV_PCT;

  const policyReasons: string[] = [];
  if (earningsBlock)
    policyReasons.push(
      "Blocked: no short option leg during earnings week (owner rule 2026-12-12)."
    );
  if (leveragedBlock)
    policyReasons.push(
      "Blocked: no short option leg on 3x leveraged ETFs (owner rule 2026-12-12)."
    );
  if (debitNlvPct > VERTEX_MAX_LOSS_NLV_PCT)
    policyReasons.push(
      `Exceeds 2% NLV hard max-loss gate (${(debitNlvPct * 100).toFixed(2)}% NLV).`
    );
  if (debitNlvPct > premiumCapPct)
    policyReasons.push(
      `Exceeds ${(premiumCapPct * 100).toFixed(0)}% NLV premium cap.`
    );
  if (!rallySafe)
    policyReasons.push(
      "Upside rally risk: strike width is smaller than net debit."
    );

  return {
    annualizedShortYield:
      (shortLeg.call.price / netDebitPerShare) *
      (DAYS_PER_YEAR / input.shortDays),
    debitNlvPct,
    isLeaps,
    ivTermSpread: input.shortIv - input.longIv,
    longCallPrice: longLeg.call.price,
    longExtrinsic: longLeg.call.timeValue,
    longIntrinsic: longLeg.call.intrinsic,
    netDebitPerShare,
    netDelta: (longLeg.call.delta - shortLeg.call.delta) * input.contracts,
    netThetaPerDay:
      (longLeg.call.theta - shortLeg.call.theta) *
      CONTRACT_MULTIPLIER *
      input.contracts,
    netVega:
      (longLeg.vega - shortLeg.vega) * CONTRACT_MULTIPLIER * input.contracts,
    policyPassed: policyReasons.length === 0,
    policyReasons,
    rallySafe,
    shortCallPrice: shortLeg.call.price,
    totalDebitDollars,
    upsideSafetyMargin,
  };
};

/* -------------------------------------------------------------------------- */
/* 2. Portfolio Greeks & Defined-Risk Delta-Neutral Rebalancer                */
/* -------------------------------------------------------------------------- */

export type DeltaNeutralHedgeInput = Readonly<{
  spySpot: number;
  portfolioBetaDelta: number;
  portfolioGamma: number;
  portfolioTheta: number;
  portfolioVega: number;
  hedgeSpreadWidth: number;
  hedgeSpreadDebit: number;
  hedgeSpreadNetDelta: number;
  accountNlv: number;
}>;

export type HedgeStructureDirection =
  | "put-debit-spread"
  | "call-debit-spread"
  | "balanced";

export type DeltaNeutralHedgeReport = Readonly<{
  direction: HedgeStructureDirection;
  spyNotionalExposure: number;
  portfolioGamma: number;
  portfolioTheta: number;
  portfolioVega: number;
  onePctSpyDeltaShift: number;
  rawContracts: number;
  capContracts: number;
  recommendedContracts: number;
  cappedByRiskGate: boolean;
  hedgeCostDollars: number;
  hedgeCostNlvPct: number;
  maxHedgePayoffDollars: number;
  residualBetaDelta: number;
  hedgeEfficiencyPct: number;
}>;

export const deltaNeutralHedgeAnalysis = (
  input: DeltaNeutralHedgeInput
): DeltaNeutralHedgeReport => {
  requirePositive(input.spySpot, "SPY spot");
  requireFinite(input.portfolioBetaDelta, "Portfolio beta-delta");
  requireFinite(input.portfolioGamma, "Portfolio gamma");
  requireFinite(input.portfolioTheta, "Portfolio theta");
  requireFinite(input.portfolioVega, "Portfolio vega");
  requirePositive(input.hedgeSpreadWidth, "Hedge spread width");
  requirePositive(input.hedgeSpreadDebit, "Hedge spread debit");
  requirePositive(input.hedgeSpreadNetDelta, "Hedge spread net delta");
  requirePositive(input.accountNlv, "Account NLV");
  if (input.hedgeSpreadDebit >= input.hedgeSpreadWidth)
    throw new RangeError("Spread debit must be smaller than spread width.");
  if (input.hedgeSpreadNetDelta > 1)
    throw new RangeError("Spread net delta magnitude must be <= 1.");

  const spyNotionalExposure = input.portfolioBetaDelta * input.spySpot;
  const direction: HedgeStructureDirection =
    input.portfolioBetaDelta > 0
      ? "put-debit-spread"
      : input.portfolioBetaDelta < 0
        ? "call-debit-spread"
        : "balanced";

  const deltaPerContract = input.hedgeSpreadNetDelta * CONTRACT_MULTIPLIER;
  // Exposures smaller than half a spread contract stay at 0 rather than flipping exposure sign.
  const rawContracts =
    direction === "balanced"
      ? 0
      : Math.round(Math.abs(input.portfolioBetaDelta) / deltaPerContract);
  const maxRiskDollars = input.accountNlv * VERTEX_MAX_LOSS_NLV_PCT;
  const debitPerContract = input.hedgeSpreadDebit * CONTRACT_MULTIPLIER;
  const capContracts = Math.floor(maxRiskDollars / debitPerContract);
  const recommendedContracts = Math.min(rawContracts, capContracts);
  const cappedByRiskGate = rawContracts > capContracts;

  const hedgeCostDollars = recommendedContracts * debitPerContract;
  const hedgeCostNlvPct = hedgeCostDollars / input.accountNlv;
  const maxHedgePayoffDollars =
    recommendedContracts *
    (input.hedgeSpreadWidth - input.hedgeSpreadDebit) *
    CONTRACT_MULTIPLIER;
  const hedgedDelta = recommendedContracts * deltaPerContract;
  const sign = direction === "put-debit-spread" ? -1 : 1;
  const residualBetaDelta =
    direction === "balanced"
      ? 0
      : input.portfolioBetaDelta + sign * hedgedDelta;
  const hedgeEfficiencyPct =
    direction === "balanced"
      ? 1
      : Math.max(
          0,
          1 - Math.abs(residualBetaDelta) / Math.abs(input.portfolioBetaDelta)
        );
  const onePctSpyDeltaShift = input.portfolioGamma * (input.spySpot * 0.01);

  return {
    capContracts,
    cappedByRiskGate,
    direction,
    hedgeCostDollars,
    hedgeCostNlvPct,
    hedgeEfficiencyPct,
    maxHedgePayoffDollars,
    onePctSpyDeltaShift,
    portfolioGamma: input.portfolioGamma,
    portfolioTheta: input.portfolioTheta,
    portfolioVega: input.portfolioVega,
    rawContracts,
    recommendedContracts,
    residualBetaDelta,
    spyNotionalExposure,
  };
};

/* -------------------------------------------------------------------------- */
/* 3. VIX Term-Structure & Defined-Risk Tail-Hedge Comparator                 */
/* -------------------------------------------------------------------------- */

export type VixTailHedgeInput = Readonly<{
  portfolioValue: number;
  budgetPct: number;
  vixSpot: number;
  vix3m: number;
  spySpot: number;
  spyIv: number;
  hedgeDays: number;
  rate: number;
}>;

export type VixCurveRegime = "contango" | "flat" | "backwardation";

export type TailHedgeScenarioRow = Readonly<{
  shockPct: number;
  portfolioLossDollars: number;
  putSpreadPayoff: number;
  vixCallSpreadPayoff: number;
  deepOtmPutPayoff: number;
}>;

export type TailHedgeOptionSummary = Readonly<{
  id: "put-debit-spread" | "vix-call-spread" | "deep-otm-put";
  label: string;
  costPerContract: number;
  contracts: number;
  spendDollars: number;
  payoffAt20Drop: number;
  multipleAt20Drop: number;
  payoffAt30Drop: number;
  multipleAt30Drop: number;
}>;

export type VixTailHedgeReport = Readonly<{
  vixRatio: number;
  regime: VixCurveRegime;
  budgetDollars: number;
  effectiveBudgetPct: number;
  budgetCappedByPolicy: boolean;
  strategies: readonly TailHedgeOptionSummary[];
  scenarios: readonly TailHedgeScenarioRow[];
  bestAt20Drop: TailHedgeOptionSummary["label"];
}>;

const CRASH_SHOCKS = [0.1, 0.2, 0.3] as const;

export const vixTailHedgeComparison = (
  input: VixTailHedgeInput
): VixTailHedgeReport => {
  requirePositive(input.portfolioValue, "Portfolio value");
  requirePositive(input.budgetPct, "Hedge budget fraction");
  requirePositive(input.vixSpot, "VIX spot");
  requirePositive(input.vix3m, "VIX3M");
  requirePositive(input.spySpot, "SPY spot");
  requirePositive(input.spyIv, "SPY IV");
  requirePositive(input.hedgeDays, "Hedge days");

  const budgetCappedByPolicy = input.budgetPct > VERTEX_MAX_LOSS_NLV_PCT;
  const effectiveBudgetPct = Math.min(input.budgetPct, VERTEX_MAX_LOSS_NLV_PCT);
  const budgetDollars = input.portfolioValue * effectiveBudgetPct;

  const vixRatio = input.vixSpot / input.vix3m;
  const regime: VixCurveRegime =
    vixRatio < 0.96 ? "contango" : vixRatio > 1.04 ? "backwardation" : "flat";

  const years = input.hedgeDays / DAYS_PER_YEAR;
  // Structure 1: SPY 10% / 25% OTM Put Debit Spread
  const kLongPut = input.spySpot * 0.9;
  const kShortPut = input.spySpot * 0.75;
  const putSpreadDebit = Math.max(
    0.05,
    blackScholes({
      dividendYield: 0,
      rate: input.rate,
      spot: input.spySpot,
      strike: kLongPut,
      volatility: input.spyIv * 1.15,
      years,
    }).put.price -
      blackScholes({
        dividendYield: 0,
        rate: input.rate,
        spot: input.spySpot,
        strike: kShortPut,
        volatility: input.spyIv * 1.3,
        years,
      }).put.price
  );

  // Structure 2: VIX OTM Call Debit Spread (1.35x to 2.4x VIX spot)
  const kVixLong = input.vixSpot * 1.35;
  const kVixShort = input.vixSpot * 2.4;
  const vixSpreadDebit = Math.max(
    0.05,
    blackScholes({
      dividendYield: 0,
      rate: input.rate,
      spot: input.vix3m,
      strike: kVixLong,
      volatility: 0.85,
      years,
    }).call.price -
      blackScholes({
        dividendYield: 0,
        rate: input.rate,
        spot: input.vix3m,
        strike: kVixShort,
        volatility: 0.95,
        years,
      }).call.price
  );

  // Structure 3: SPY Deep-OTM 15% Long Crash Put
  const kDeepPut = input.spySpot * 0.85;
  const deepPutDebit = Math.max(
    0.05,
    blackScholes({
      dividendYield: 0,
      rate: input.rate,
      spot: input.spySpot,
      strike: kDeepPut,
      volatility: input.spyIv * 1.25,
      years,
    }).put.price
  );

  const nPutSpread = Math.floor(
    budgetDollars / (putSpreadDebit * CONTRACT_MULTIPLIER)
  );
  const nVixSpread = Math.floor(
    budgetDollars / (vixSpreadDebit * CONTRACT_MULTIPLIER)
  );
  const nDeepPut = Math.floor(
    budgetDollars / (deepPutDebit * CONTRACT_MULTIPLIER)
  );

  const scenarios: TailHedgeScenarioRow[] = CRASH_SHOCKS.map((shock) => {
    const crashedSpy = input.spySpot * (1 - shock);
    // Empirical VIX surge proxy: +2.0x per 10% shock, capped cleanly.
    const crashedVix = input.vixSpot * (1 + shock * 7.5);
    const putSpreadIntrinsic =
      Math.max(0, kLongPut - crashedSpy) - Math.max(0, kShortPut - crashedSpy);
    const vixSpreadIntrinsic =
      Math.max(0, crashedVix - kVixLong) - Math.max(0, crashedVix - kVixShort);
    const deepPutIntrinsic = Math.max(0, kDeepPut - crashedSpy);

    return {
      deepOtmPutPayoff: deepPutIntrinsic * CONTRACT_MULTIPLIER * nDeepPut,
      portfolioLossDollars: input.portfolioValue * shock,
      putSpreadPayoff: putSpreadIntrinsic * CONTRACT_MULTIPLIER * nPutSpread,
      shockPct: shock,
      vixCallSpreadPayoff:
        vixSpreadIntrinsic * CONTRACT_MULTIPLIER * nVixSpread,
    };
  });

  const s20 = scenarios[1] as TailHedgeScenarioRow;
  const s30 = scenarios[2] as TailHedgeScenarioRow;

  const buildSummary = (
    id: TailHedgeOptionSummary["id"],
    label: string,
    debit: number,
    contracts: number,
    payoff20: number,
    payoff30: number
  ): TailHedgeOptionSummary => {
    const costPerContract = debit * CONTRACT_MULTIPLIER;
    const spendDollars = costPerContract * contracts;
    return {
      contracts,
      costPerContract,
      id,
      label,
      multipleAt20Drop: spendDollars > 0 ? payoff20 / spendDollars : 0,
      multipleAt30Drop: spendDollars > 0 ? payoff30 / spendDollars : 0,
      payoffAt20Drop: payoff20,
      payoffAt30Drop: payoff30,
      spendDollars,
    };
  };

  const strategies: TailHedgeOptionSummary[] = [
    buildSummary(
      "put-debit-spread",
      "SPY 10%/25% Put Debit Spread",
      putSpreadDebit,
      nPutSpread,
      s20.putSpreadPayoff,
      s30.putSpreadPayoff
    ),
    buildSummary(
      "vix-call-spread",
      "VIX Call Debit Spread",
      vixSpreadDebit,
      nVixSpread,
      s20.vixCallSpreadPayoff,
      s30.vixCallSpreadPayoff
    ),
    buildSummary(
      "deep-otm-put",
      "SPY 15% OTM Long Crash Put",
      deepPutDebit,
      nDeepPut,
      s20.deepOtmPutPayoff,
      s30.deepOtmPutPayoff
    ),
  ];

  const bestAt20 = [...strategies].sort(
    (a, b) => b.payoffAt20Drop - a.payoffAt20Drop
  )[0] as TailHedgeOptionSummary;

  return {
    bestAt20Drop: bestAt20.label,
    budgetCappedByPolicy,
    budgetDollars,
    effectiveBudgetPct,
    regime,
    scenarios,
    strategies,
    vixRatio,
  };
};

/* -------------------------------------------------------------------------- */
/* 4. Earnings Implied-Move & IV-Crush Analyzer                               */
/* -------------------------------------------------------------------------- */

export type EarningsIvCrushInput = Readonly<{
  spot: number;
  daysToExpiry: number;
  preEarningsIv: number;
  postEarningsIv: number;
  historicalMovesPct: readonly number[];
  rate: number;
  dividendYield: number;
  accountNlv: number;
}>;

export type EarningsScenarioPoint = Readonly<{
  moveMultiple: number;
  spotAfter: number;
  debitSpreadValue: number;
  debitSpreadPnlPct: number;
}>;

export type EarningsIvCrushReport = Readonly<{
  atmStraddlePrice: number;
  impliedMovePct: number;
  historicalMeanMovePct: number;
  historicalMedianMovePct: number;
  impliedToRealizedRatio: number;
  pricingStance: "rich" | "fair" | "cheap";
  debitSpreadEntryCost: number;
  maxContractsWithin2PctNlv: number;
  shortOptionsPolicyStatus: "BLOCKED";
  shortOptionsPolicyNote: string;
  scenarios: readonly EarningsScenarioPoint[];
}>;

export const earningsIvCrushAnalysis = (
  input: EarningsIvCrushInput
): EarningsIvCrushReport => {
  requirePositive(input.spot, "Spot price");
  requirePositive(input.daysToExpiry, "Days to expiry");
  requirePositive(input.preEarningsIv, "Pre-earnings IV");
  requirePositive(input.postEarningsIv, "Post-earnings IV");
  requirePositive(input.accountNlv, "Account NLV");
  if (input.historicalMovesPct.length === 0)
    throw new RangeError("Provide at least one historical earnings move (%).");
  for (const move of input.historicalMovesPct) {
    requireNonNegative(move, "Historical earnings move (%)");
  }

  const yearsPre = input.daysToExpiry / DAYS_PER_YEAR;
  const postDays =
    input.daysToExpiry > 1 ? input.daysToExpiry - 1 : input.daysToExpiry * 0.5;
  const yearsPost = postDays / DAYS_PER_YEAR;

  const preAtm = blackScholes({
    dividendYield: input.dividendYield,
    rate: input.rate,
    spot: input.spot,
    strike: input.spot,
    volatility: input.preEarningsIv,
    years: yearsPre,
  });
  const atmStraddlePrice = preAtm.call.price + preAtm.put.price;
  const impliedMovePct = (atmStraddlePrice / input.spot) * 100;

  const sortedHist = [...input.historicalMovesPct].sort((a, b) => a - b);
  const historicalMeanMovePct =
    sortedHist.reduce((s, x) => s + x, 0) / sortedHist.length;
  const mid = Math.floor(sortedHist.length / 2);
  const historicalMedianMovePct =
    sortedHist.length % 2 === 1
      ? (sortedHist[mid] as number)
      : ((sortedHist[mid - 1] as number) + (sortedHist[mid] as number)) / 2;

  const impliedToRealizedRatio =
    historicalMedianMovePct > 0
      ? impliedMovePct / historicalMedianMovePct
      : impliedMovePct;
  const pricingStance: EarningsIvCrushReport["pricingStance"] =
    impliedToRealizedRatio > 1.15
      ? "rich"
      : impliedToRealizedRatio < 0.85
        ? "cheap"
        : "fair";

  // Model defined-risk long ATM to +1x implied-move call debit spread across IV crush.
  const upperStrike = input.spot * (1 + impliedMovePct / 100);
  const preUpper = blackScholes({
    dividendYield: input.dividendYield,
    rate: input.rate,
    spot: input.spot,
    strike: upperStrike,
    volatility: input.preEarningsIv,
    years: yearsPre,
  });
  const debitSpreadEntryCost = Math.max(
    0.05,
    preAtm.call.price - preUpper.call.price
  );
  const maxContractsWithin2PctNlv = Math.floor(
    (input.accountNlv * VERTEX_MAX_LOSS_NLV_PCT) /
      (debitSpreadEntryCost * CONTRACT_MULTIPLIER)
  );

  const multiples = [0, 0.5, 1.0, 1.5] as const;
  const scenarios: EarningsScenarioPoint[] = multiples.map((mult) => {
    const spotAfter = input.spot * (1 + (impliedMovePct / 100) * mult);
    const longAfter = blackScholes({
      dividendYield: input.dividendYield,
      rate: input.rate,
      spot: spotAfter,
      strike: input.spot,
      volatility: input.postEarningsIv,
      years: yearsPost,
    }).call.price;
    const shortAfter = blackScholes({
      dividendYield: input.dividendYield,
      rate: input.rate,
      spot: spotAfter,
      strike: upperStrike,
      volatility: input.postEarningsIv,
      years: yearsPost,
    }).call.price;
    const debitSpreadValue = Math.max(0, longAfter - shortAfter);
    return {
      debitSpreadPnlPct:
        (debitSpreadValue - debitSpreadEntryCost) / debitSpreadEntryCost,
      debitSpreadValue,
      moveMultiple: mult,
      spotAfter,
    };
  });

  return {
    atmStraddlePrice,
    debitSpreadEntryCost,
    historicalMeanMovePct,
    historicalMedianMovePct,
    impliedMovePct,
    impliedToRealizedRatio,
    maxContractsWithin2PctNlv,
    pricingStance,
    scenarios,
    shortOptionsPolicyNote:
      "Short options / credit spreads / strangles are blocked during earnings week (owner rule 2026-12-12). Only defined-risk debit structures or research reads apply.",
    shortOptionsPolicyStatus: "BLOCKED",
  };
};

/* -------------------------------------------------------------------------- */
/* 5. Fixed-Risk Multi-Leg Option Scaling & Trailing Planner                  */
/* -------------------------------------------------------------------------- */

export type OptionScalingPlanInput = Readonly<{
  accountNlv: number;
  riskBudgetPct: number;
  entryPrice: number;
  stopPrice: number;
  target1Price: number;
  target2Price: number;
  trailingStopPct: number;
  daysToExpiry: number;
}>;

export type OptionScalingTranche = Readonly<{
  tranche: number;
  contracts: number;
  entryCostDollars: number;
  stopRiskDollars: number;
  targetPrice: number;
  rMultiple: number;
}>;

export type OptionScalingPlanReport = Readonly<{
  effectiveBudgetPct: number;
  actualPremiumNlvPct: number;
  cappedBy2PctGate: boolean;
  maxGapRiskDollars: number;
  totalContracts: number;
  totalPremiumDollars: number;
  totalStopRiskDollars: number;
  tranches: readonly OptionScalingTranche[];
  trailingStopTriggerPrice: number;
  loserExitDte: number;
  policyNote: string;
}>;

export const optionScalingPlanAnalysis = (
  input: OptionScalingPlanInput
): OptionScalingPlanReport => {
  requirePositive(input.accountNlv, "Account NLV");
  requirePositive(input.riskBudgetPct, "Risk budget fraction");
  requirePositive(input.entryPrice, "Option entry price");
  requireNonNegative(input.stopPrice, "Stop price");
  requirePositive(input.target1Price, "Target 1 price");
  requirePositive(input.target2Price, "Target 2 price");
  requirePositive(input.trailingStopPct, "Trailing stop fraction");
  requirePositive(input.daysToExpiry, "Days to expiry");

  if (input.stopPrice >= input.entryPrice)
    throw new RangeError("Stop price must be below option entry price.");
  if (input.target1Price <= input.entryPrice)
    throw new RangeError("Target 1 price must be above option entry price.");
  if (input.target2Price <= input.target1Price)
    throw new RangeError("Target 2 price must be above Target 1 price.");
  if (input.trailingStopPct >= 1)
    throw new RangeError("Trailing stop fraction must be < 1.");

  const cappedBy2PctGate = input.riskBudgetPct > VERTEX_MAX_LOSS_NLV_PCT;
  const effectiveBudgetPct = Math.min(
    input.riskBudgetPct,
    VERTEX_MAX_LOSS_NLV_PCT
  );
  // Gap-through worst-case loss is 100% of premium paid; cap total premium inside 2% NLV.
  const maxGapRiskDollars = input.accountNlv * effectiveBudgetPct;
  const costPerContract = input.entryPrice * CONTRACT_MULTIPLIER;
  const stopRiskPerContract =
    (input.entryPrice - input.stopPrice) * CONTRACT_MULTIPLIER;
  const totalContracts = Math.floor(maxGapRiskDollars / costPerContract);

  const c1 = Math.ceil(totalContracts * 0.4);
  const remAfter1 = Math.max(0, totalContracts - c1);
  const c2 = Math.ceil(remAfter1 * 0.58);
  const c3 = Math.max(0, totalContracts - c1 - c2);

  const trailingStopTriggerPrice =
    input.target2Price * (1 - input.trailingStopPct);
  const riskPerShare = input.entryPrice - input.stopPrice;

  const counts = [
    { contracts: c1, target: input.target1Price },
    { contracts: c2, target: input.target2Price },
    { contracts: c3, target: trailingStopTriggerPrice },
  ];

  const tranches: OptionScalingTranche[] = counts.map((item, idx) => ({
    contracts: item.contracts,
    entryCostDollars: item.contracts * costPerContract,
    rMultiple: (item.target - input.entryPrice) / riskPerShare,
    stopRiskDollars: item.contracts * stopRiskPerContract,
    targetPrice: item.target,
    tranche: idx + 1,
  }));

  const loserExitDte = Math.max(
    0,
    input.daysToExpiry - VERTEX_LOSER_EXIT_DAYS_BEFORE_EXPIRY
  );

  const totalPremiumDollars = totalContracts * costPerContract;

  return {
    actualPremiumNlvPct: totalPremiumDollars / input.accountNlv,
    cappedBy2PctGate,
    effectiveBudgetPct,
    loserExitDte,
    maxGapRiskDollars,
    policyNote:
      "Defined-risk options only: full premium capped <= 2% NLV for gap risk; close losing options 3 trading days before expiry and winners by 15:45 ET on expiry day.",
    totalContracts,
    totalPremiumDollars,
    totalStopRiskDollars: totalContracts * stopRiskPerContract,
    trailingStopTriggerPrice,
    tranches,
  };
};
