// What: Pure option payoff curve (both sides: long leg, short leg, combined net) and
// standing Vertex safety-gate evaluation for daily redeployment proposals.
// Used by: packages/api/src/contracts/daily-redeployment.ts, packages/api/src/server/daily-redeployment.ts,
// and apps/web/src/components/portal/daily-redeployment-*.tsx.
// Proposal-only math: zero broker, execution, order, or arming dependencies.
import {
  GOLIVE_EXIT_RULE,
  GOLIVE_STANDING_MAX_LOSS_PCT,
} from "./contracts/golive-drafts.ts";
import { OWNER_RISK_CAPS } from "./risk-allocator.ts";

export const DAILY_REDEPLOYMENT_STRUCTURES = [
  "callDebitVertical",
  "putDebitVertical",
  "putCreditVertical",
  "callCreditVertical",
  "longCall",
  "longPut",
] as const;

export type DailyRedeploymentStructure =
  (typeof DAILY_REDEPLOYMENT_STRUCTURES)[number];

export const DAILY_REDEPLOYMENT_SHORT_OPTION_STRUCTURES: ReadonlySet<DailyRedeploymentStructure> =
  new Set(["putCreditVertical", "callCreditVertical"]);

/**
 * Canonical fallback denylist of 3x leveraged ETFs / volatility ETPs where short
 * options are prohibited (owner decision 2026-12-12, owner Discord message (private)).
 * Server ingest unions this set with `leveraged_etf_universe` rows where |leverage| >= 3.
 */
export const LEVERAGED_3X_ETF_DENYLIST: ReadonlySet<string> = new Set([
  "FNGD",
  "FNGU",
  "LABD",
  "LABU",
  "SDOW",
  "SOXL",
  "SOXS",
  "SPXL",
  "SPXS",
  "SQQQ",
  "TECL",
  "TECS",
  "TQQQ",
  "UDOW",
  "UPRO",
  "UVXY",
]);

export const CONTRACT_MULTIPLIER = 100;
const FLOAT_EPS = 1e-6;
const PAYOFF_GRID_STEPS = 40;

export type OptionPayoffLegInput = Readonly<{
  side: "long" | "short";
  optionType: "call" | "put";
  strike: number;
  expiry: string;
  premium: number;
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  iv?: number | null;
}>;

export type OptionPayoffPoint = Readonly<{
  underlyingPrice: number;
  longLegPnlUsd: number;
  shortLegPnlUsd: number;
  netPnlUsd: number;
}>;

export type AggregateGreeks = Readonly<{
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  ivAvg: number | null;
}>;

export type OptionPayoffProfile = Readonly<{
  scaleMode: "position" | "per_contract";
  effectiveContracts: number;
  perContractNetDebitOrCreditUsd: number;
  netDebitOrCreditUsd: number;
  perContractMaxLossUsd: number;
  maxLossUsd: number;
  perContractMaxProfitUsd: number | null;
  maxProfitUsd: number | null;
  breakevens: readonly number[];
  points: readonly OptionPayoffPoint[];
  greeks: AggregateGreeks;
}>;

export type LegGeometryValidation =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; message: string }>;

const validateSingleLegStructure = (
  structure: "longCall" | "longPut",
  legs: readonly OptionPayoffLegInput[]
): LegGeometryValidation => {
  const expectedType = structure === "longCall" ? "call" : "put";
  const [leg] = legs;
  if (legs.length !== 1 || leg === undefined) {
    return { message: `${structure} requires exactly 1 leg`, ok: false };
  }
  if (leg.side !== "long" || leg.optionType !== expectedType) {
    return {
      message: `${structure} requires one long ${expectedType} leg`,
      ok: false,
    };
  }
  return { ok: true };
};

export const validateOptionStructureLegs = (
  structure: DailyRedeploymentStructure,
  legs: readonly OptionPayoffLegInput[]
): LegGeometryValidation => {
  if (structure === "longCall" || structure === "longPut") {
    return validateSingleLegStructure(structure, legs);
  }
  if (legs.length !== 2) {
    return { message: `${structure} requires exactly 2 legs`, ok: false };
  }

  const expectedType =
    structure === "callDebitVertical" || structure === "callCreditVertical"
      ? "call"
      : "put";
  const longLeg = legs.find((leg) => leg.side === "long");
  const shortLeg = legs.find((leg) => leg.side === "short");

  if (longLeg === undefined || shortLeg === undefined) {
    return {
      message: `${structure} requires one long leg and one short leg`,
      ok: false,
    };
  }
  if (
    longLeg.optionType !== expectedType ||
    shortLeg.optionType !== expectedType
  ) {
    return {
      message: `${structure} legs must both be ${expectedType} options`,
      ok: false,
    };
  }
  if (longLeg.expiry !== shortLeg.expiry) {
    return {
      message: `${structure} legs must share the same expiry`,
      ok: false,
    };
  }

  const strikesValid =
    structure === "callDebitVertical" || structure === "putCreditVertical"
      ? longLeg.strike < shortLeg.strike
      : longLeg.strike > shortLeg.strike;

  return strikesValid
    ? { ok: true }
    : {
        message: `${structure} strikes are in invalid order (long=${longLeg.strike}, short=${shortLeg.strike})`,
        ok: false,
      };
};

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const legExpirationPnl = (
  leg: OptionPayoffLegInput,
  price: number,
  contracts: number
): number => {
  const intrinsic =
    leg.optionType === "call"
      ? Math.max(price - leg.strike, 0)
      : Math.max(leg.strike - price, 0);
  const perShare =
    leg.side === "long" ? intrinsic - leg.premium : leg.premium - intrinsic;
  return perShare * CONTRACT_MULTIPLIER * contracts;
};

const aggregateLegsAtPrice = (
  legs: readonly OptionPayoffLegInput[],
  price: number,
  contracts: number
): OptionPayoffPoint => {
  let longLegPnlUsd = 0;
  let shortLegPnlUsd = 0;
  for (const leg of legs) {
    const pnl = legExpirationPnl(leg, price, contracts);
    if (leg.side === "long") {
      longLegPnlUsd += pnl;
    } else {
      shortLegPnlUsd += pnl;
    }
  }
  return {
    longLegPnlUsd: round2(longLegPnlUsd),
    netPnlUsd: round2(longLegPnlUsd + shortLegPnlUsd),
    shortLegPnlUsd: round2(shortLegPnlUsd),
    underlyingPrice: round2(price),
  };
};

const computeAggregateGreeks = (
  legs: readonly OptionPayoffLegInput[],
  effectiveContracts: number
): AggregateGreeks => {
  const sumGreek = (
    pick: (leg: OptionPayoffLegInput) => number | null | undefined
  ): number | null => {
    let seen = false;
    let total = 0;
    for (const leg of legs) {
      const value = pick(leg);
      if (value !== null && value !== undefined) {
        seen = true;
        const sign = leg.side === "long" ? 1 : -1;
        total += sign * value * effectiveContracts;
      }
    }
    return seen ? round4(total) : null;
  };

  let ivCount = 0;
  let ivTotal = 0;
  for (const leg of legs) {
    if (leg.iv !== null && leg.iv !== undefined) {
      ivCount += 1;
      ivTotal += leg.iv;
    }
  }

  return {
    delta: sumGreek((leg) => leg.delta),
    gamma: sumGreek((leg) => leg.gamma),
    ivAvg: ivCount > 0 ? round4(ivTotal / ivCount) : null,
    theta: sumGreek((leg) => leg.theta),
    vega: sumGreek((leg) => leg.vega),
  };
};

const findAnalyticalBreakevens = (
  knots: readonly number[],
  knotPnls: readonly number[]
): readonly number[] => {
  const breakevenSet = new Set<number>();
  for (let i = 0; i < knots.length - 1; i += 1) {
    const x0 = knots[i] as number;
    const x1 = knots[i + 1] as number;
    const y0 = knotPnls[i] as number;
    const y1 = knotPnls[i + 1] as number;
    if (Math.abs(y0) <= FLOAT_EPS && x0 > 0) {
      breakevenSet.add(round2(x0));
    }
    if ((y0 < 0 && y1 > 0) || (y0 > 0 && y1 < 0)) {
      const crossing = x0 + ((0 - y0) * (x1 - x0)) / (y1 - y0);
      breakevenSet.add(round2(crossing));
    }
  }
  return [...breakevenSet];
};

export const computeOptionPayoffProfile = (
  input: Readonly<{
    structure: DailyRedeploymentStructure;
    spotPrice: number;
    contracts: number;
    legs: readonly OptionPayoffLegInput[];
  }>
): OptionPayoffProfile => {
  const scaleMode = input.contracts > 0 ? "position" : "per_contract";
  const effectiveContracts = input.contracts > 0 ? input.contracts : 1;

  const strikes = input.legs.map((leg) => leg.strike);
  const minRef = Math.min(input.spotPrice, ...strikes);
  const maxRef = Math.max(input.spotPrice, ...strikes);
  const lowerBound = Math.max(0.01, round2(minRef * 0.85));
  const upperBound = Math.max(lowerBound + 1, round2(maxRef * 1.15));

  const gridSet = new Set<number>([
    lowerBound,
    upperBound,
    round2(input.spotPrice),
    ...strikes.map(round2),
  ]);
  for (let idx = 1; idx < PAYOFF_GRID_STEPS; idx += 1) {
    const price =
      lowerBound + ((upperBound - lowerBound) * idx) / PAYOFF_GRID_STEPS;
    gridSet.add(round2(price));
  }
  const sortedPrices = [...gridSet].sort((a, b) => a - b);
  const points = sortedPrices.map((price) =>
    aggregateLegsAtPrice(input.legs, price, effectiveContracts)
  );

  const uniqueStrikes = [...new Set(strikes)].sort((a, b) => a - b);
  const highProbe = Math.max(upperBound, maxRef * 2 + 100);
  const knots = [0, ...uniqueStrikes, highProbe];
  const knotPnls = knots.map(
    (price) =>
      aggregateLegsAtPrice(input.legs, price, effectiveContracts).netPnlUsd
  );
  const breakevens = findAnalyticalBreakevens(knots, knotPnls);

  const perContractKnotPnls = knots.map(
    (price) => aggregateLegsAtPrice(input.legs, price, 1).netPnlUsd
  );
  const perContractMaxLossUsd = round2(
    Math.max(0, -Math.min(...perContractKnotPnls))
  );
  const positionMaxLossUsd =
    input.contracts > 0 ? round2(perContractMaxLossUsd * input.contracts) : 0;

  const perContractMaxProfitUsd =
    input.structure === "longCall"
      ? null
      : round2(Math.max(0, ...perContractKnotPnls));
  const maxProfitUsd =
    perContractMaxProfitUsd === null
      ? null
      : input.contracts > 0
        ? round2(perContractMaxProfitUsd * input.contracts)
        : 0;

  let netCashflowPerShare = 0;
  for (const leg of input.legs) {
    netCashflowPerShare += leg.side === "short" ? leg.premium : -leg.premium;
  }
  const perContractNetDebitOrCreditUsd = round2(
    netCashflowPerShare * CONTRACT_MULTIPLIER
  );
  const netDebitOrCreditUsd =
    input.contracts > 0
      ? round2(perContractNetDebitOrCreditUsd * input.contracts)
      : 0;

  return {
    breakevens,
    effectiveContracts,
    greeks: computeAggregateGreeks(input.legs, effectiveContracts),
    maxLossUsd: positionMaxLossUsd,
    maxProfitUsd,
    netDebitOrCreditUsd,
    perContractMaxLossUsd,
    perContractMaxProfitUsd,
    perContractNetDebitOrCreditUsd,
    points,
    scaleMode,
  };
};

export type RedeploymentBidAskCheck = Readonly<{
  status: "pass" | "blocked" | "not_live";
  detail: string;
}>;

export type GateEvaluationPositionInput = Readonly<{
  positionKey: string;
  symbol: string;
  structure: DailyRedeploymentStructure;
  spotPrice: number;
  contracts: number;
  dte: number;
  exitRule: string;
  legs: readonly OptionPayoffLegInput[];
  gateInputs: Readonly<{
    existingOpenPremiumUsd: number;
    earningsWithin7Days: boolean;
    qualityHoldPassed: boolean;
  }>;
  /** Generator-reported; absent or null when the generator did not run the check. */
  bidAskCheck?: RedeploymentBidAskCheck | null | undefined;
}>;

export type RedeploymentGateVerdict = Readonly<{
  id:
    | "defined_risk_options_only"
    | "max_loss_2pct_nlv"
    | "premium_cap_per_name"
    | "short_option_exclusions"
    | "standing_exit_rule"
    | "bid_ask_spread";
  label: string;
  passed: boolean;
  detail: string;
  /** Set only on `bid_ask_spread`, the one gate with a third state. */
  status?: RedeploymentBidAskCheck["status"] | undefined;
}>;

export type EvaluatedPositionRisk = Readonly<{
  positionKey: string;
  maxLossUsd: number;
  maxLossNlvPct: number;
  maxProfitUsd: number | null;
  gates: readonly RedeploymentGateVerdict[];
  allGatesPassed: boolean;
  profile: OptionPayoffProfile;
}>;

const LEAPS_POLICY_CAP_PCT = 6;

const evaluateShortOptionGate = (
  pos: GateEvaluationPositionInput,
  sym: string,
  denied3x: ReadonlySet<string>
): RedeploymentGateVerdict => {
  const isShortStructure = DAILY_REDEPLOYMENT_SHORT_OPTION_STRUCTURES.has(
    pos.structure
  );
  if (!isShortStructure) {
    return {
      detail:
        "Long/debit option structure (short-option selling exclusions not triggered)",
      id: "short_option_exclusions",
      label: "Options selling exclusions",
      passed: true,
    };
  }
  const reasons: string[] = [];
  if (denied3x.has(sym)) {
    reasons.push(`${sym} is a 3x leveraged/volatility ETF`);
  }
  if (pos.gateInputs.earningsWithin7Days) {
    reasons.push(`${sym} is in earnings week`);
  }
  if (!pos.gateInputs.qualityHoldPassed) {
    reasons.push(`${sym} failed quality 30% drawdown hold screen`);
  }
  const passed = reasons.length === 0;
  return {
    detail: passed
      ? `Short-option spread on ${sym} cleared 3x ETF, earnings-week, and 30%-drawdown quality screens`
      : `Blocked: ${reasons.join("; ")}`,
    id: "short_option_exclusions",
    label: "Options selling exclusions",
    passed,
  };
};

/**
 * One verdict for a whole gate list: a blocked gate wins, then quotes that were
 * not live, then pass. Only "pass" means that every gate passed.
 */
export const summarizeRedeploymentGates = (
  gates: readonly Pick<RedeploymentGateVerdict, "passed" | "status">[]
): RedeploymentBidAskCheck["status"] => {
  const open = gates.filter((gate) => !gate.passed);
  if (open.length === 0) return "pass";
  return open.every((gate) => gate.status === "not_live")
    ? "not_live"
    : "blocked";
};

/**
 * Sixth gate. The payload carries no bid/ask quotes, so the generator's verdict is
 * recorded as reported. "not_live" is unverified, so it never counts as passed.
 * Payloads without the check keep their five gates instead of an invented verdict.
 */
const evaluateBidAskGate = (
  check: RedeploymentBidAskCheck | null | undefined
): readonly RedeploymentGateVerdict[] =>
  check === undefined || check === null
    ? []
    : [
        {
          detail: check.detail,
          id: "bid_ask_spread",
          label: "Bid/ask spread",
          passed: check.status === "pass",
          status: check.status,
        },
      ];

const evaluateSinglePositionGates = (
  pos: GateEvaluationPositionInput,
  profile: OptionPayoffProfile,
  nlvReferenceUsd: number,
  existingOpenPremiumUsd: number,
  proposedDebitUsd: number,
  symbolAllLeaps: boolean,
  denied3x: ReadonlySet<string>
): EvaluatedPositionRisk => {
  const sym = pos.symbol.toUpperCase();
  const geometry = validateOptionStructureLegs(pos.structure, pos.legs);

  const gate1: RedeploymentGateVerdict = {
    detail: geometry.ok
      ? `${pos.structure} (${pos.legs.length} defined-risk option leg${pos.legs.length === 1 ? "" : "s"}, zero shares)`
      : geometry.message,
    id: "defined_risk_options_only",
    label: "Defined-risk options only",
    passed: geometry.ok,
  };

  const gatedLossUsd =
    pos.contracts > 0 ? profile.maxLossUsd : profile.perContractMaxLossUsd;
  const maxLossNlvPct = round4((gatedLossUsd / nlvReferenceUsd) * 100);
  const gate2Passed = maxLossNlvPct <= GOLIVE_STANDING_MAX_LOSS_PCT + FLOAT_EPS;
  const gate2: RedeploymentGateVerdict = {
    detail: `${maxLossNlvPct.toFixed(2)}% NLV ($${gatedLossUsd.toFixed(0)} ${pos.contracts > 0 ? `across ${pos.contracts}c` : "per 1c preview"}) vs ${GOLIVE_STANDING_MAX_LOSS_PCT.toFixed(1)}% cap`,
    id: "max_loss_2pct_nlv",
    label: "Max loss <= 2% NLV",
    passed: gate2Passed,
  };

  const capPct = symbolAllLeaps
    ? LEAPS_POLICY_CAP_PCT
    : OWNER_RISK_CAPS.shortPremiumPct;
  const totalNamePremiumUsd = existingOpenPremiumUsd + proposedDebitUsd;
  const totalNamePremiumPct = round4(
    (totalNamePremiumUsd / nlvReferenceUsd) * 100
  );
  const gate3Passed = totalNamePremiumPct <= capPct + FLOAT_EPS;
  const gate3: RedeploymentGateVerdict = {
    detail: `${totalNamePremiumPct.toFixed(2)}% NLV in ${sym} (existing + proposed debit) vs ${capPct.toFixed(1)}% ${symbolAllLeaps ? "LEAPS" : "<365 DTE"} cap`,
    id: "premium_cap_per_name",
    label: "Per-name premium cap",
    passed: gate3Passed,
  };

  const gate4 = evaluateShortOptionGate(pos, sym, denied3x);

  const gate5Passed = pos.exitRule === GOLIVE_EXIT_RULE;
  const gate5: RedeploymentGateVerdict = {
    detail: gate5Passed
      ? "Winners run to expiry (close 15:45 ET expiry day, never exercised); losers close 3 trading days before expiry"
      : `Unsupported exit rule: ${pos.exitRule}`,
    id: "standing_exit_rule",
    label: "Standing options exit rule",
    passed: gate5Passed,
  };

  const gates: readonly RedeploymentGateVerdict[] = [
    gate1,
    gate2,
    gate3,
    gate4,
    gate5,
    ...evaluateBidAskGate(pos.bidAskCheck),
  ];

  return {
    allGatesPassed: gates.every((gate) => gate.passed),
    gates,
    maxLossNlvPct,
    maxLossUsd: profile.maxLossUsd,
    maxProfitUsd: profile.maxProfitUsd,
    positionKey: pos.positionKey,
    profile,
  };
};

/**
 * Evaluates all five standing Vertex safety gates server-side directly from
 * raw legs, contracts, and reference NLV so client payloads cannot spoof risk,
 * then appends the generator-reported bid/ask gate when the payload has one.
 */
export const evaluateRedeploymentGates = (
  positions: readonly GateEvaluationPositionInput[],
  nlvReferenceUsd: number,
  extra3xSymbols: readonly string[] = []
): readonly EvaluatedPositionRisk[] => {
  const denied3x = new Set<string>(LEVERAGED_3X_ETF_DENYLIST);
  for (const sym of extra3xSymbols) {
    denied3x.add(sym.trim().toUpperCase());
  }

  const pairs = positions.map((pos) => ({
    pos,
    profile: computeOptionPayoffProfile({
      contracts: pos.contracts,
      legs: pos.legs,
      spotPrice: pos.spotPrice,
      structure: pos.structure,
    }),
  }));

  const existingOpenBySymbol = new Map<string, number>();
  const proposedDebitBySymbol = new Map<string, number>();
  const allLeapsBySymbol = new Map<string, boolean>();
  for (const { pos, profile } of pairs) {
    const sym = pos.symbol.toUpperCase();
    existingOpenBySymbol.set(
      sym,
      Math.max(
        existingOpenBySymbol.get(sym) ?? 0,
        pos.gateInputs.existingOpenPremiumUsd
      )
    );
    const debitUsd =
      pos.contracts > 0 ? Math.max(0, -profile.netDebitOrCreditUsd) : 0;
    proposedDebitBySymbol.set(
      sym,
      (proposedDebitBySymbol.get(sym) ?? 0) + debitUsd
    );
    const isLeaps = pos.dte >= OWNER_RISK_CAPS.leapsMinDte;
    allLeapsBySymbol.set(sym, (allLeapsBySymbol.get(sym) ?? true) && isLeaps);
  }

  return pairs.map(({ pos, profile }) => {
    const sym = pos.symbol.toUpperCase();
    return evaluateSinglePositionGates(
      pos,
      profile,
      nlvReferenceUsd,
      existingOpenBySymbol.get(sym) as number,
      proposedDebitBySymbol.get(sym) as number,
      allLeapsBySymbol.get(sym) as boolean,
      denied3x
    );
  });
};
