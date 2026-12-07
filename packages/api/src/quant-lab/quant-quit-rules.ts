// Ulcer Index, underwater-duration percentiles and pre-committed quit rules.
// Research output only: pre-committed quit rules are advisory thresholds derived from a
// backtest's Monte Carlo distribution and realized drawdown profile; they never arm trading,
// submit or cancel orders, or change live risk caps or execution units.

import { at, quantile, sorted } from "./quant-arrays.ts";

// Pre-live risk-of-ruin ceiling: strategies exceeding 1% simulated ruin probability are flagged.
const MAX_ACCEPTABLE_RUIN_PROBABILITY = 0.01;
// Realized calendar stagnation multiplier: 1.5x longest observed underwater period.
const CALENDAR_UNDERWATER_QUIT_MULTIPLIER = 1.5;

export type DurationPercentiles = Readonly<{
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p99: number;
}>;

export type TailCountPercentiles = Readonly<
  DurationPercentiles & {
    worst: number;
  }
>;

export type QuitRuleSeverity = "ok" | "warning" | "quit";

export type QuitRuleUnit =
  | "fraction"
  | "trades"
  | "bars"
  | "ms"
  | "probability";

export type QuitRuleAction =
  | "review_and_reduce"
  | "halt_and_retire"
  | "reject_before_live";

export type QuitRuleItem = Readonly<{
  id:
    | "drawdown"
    | "underwater_steps"
    | "underwater_duration"
    | "losing_streak"
    | "risk_of_ruin";
  label: string;
  basis: string;
  warningThreshold: number | null;
  quitThreshold: number;
  unit: QuitRuleUnit;
  action: QuitRuleAction;
}>;

export type PreCommittedQuitRules = Readonly<{
  advisoryOnly: true;
  basis: "mc_p99";
  pnlSource: "trades" | "equity";
  stepUnit: "trades" | "bars";
  paths: number;
  seed: number;
  drawdown: Readonly<{
    warning: number;
    quit: number;
    mcWorst: number;
    historicalMax: number | null;
    ulcerIndex: number | null;
  }>;
  underwater: Readonly<{
    unit: "trades" | "bars";
    warningSteps: number;
    quitSteps: number;
    mcWorstSteps: number;
    historicalLongestMs: number | null;
    historicalP95Ms: number | null;
    historicalP99Ms: number | null;
    quitMs: number | null;
  }>;
  losingStreak: Readonly<{
    unit: "trades" | "bars";
    warning: number;
    quit: number;
    mcWorst: number;
    historicalMax: number | null;
  }>;
  riskOfRuin: Readonly<{
    ruinFraction: number;
    worstMethodProbability: number;
    maxAcceptable: number;
    exceeded: boolean;
  }>;
  checklist: QuitRuleItem[];
}>;

export type QuitRuleMonteCarloRunSummary = Readonly<{
  drawdownP5: number;
  drawdownP99: number;
  worstMaxDrawdown: number;
  riskOfRuin: number;
  maxUnderwaterSteps: TailCountPercentiles;
  maxConsecutiveLosses: TailCountPercentiles;
}>;

export type QuitRuleMonteCarloInput = Readonly<{
  paths: number;
  seed: number;
  pnlSource: "trades" | "equity";
  reshuffle: QuitRuleMonteCarloRunSummary;
  bootstrap: QuitRuleMonteCarloRunSummary;
}>;

export type PreCommittedQuitRulesInput = Readonly<{
  monteCarlo: QuitRuleMonteCarloInput;
  ruinFraction: number;
  historicalMaxDrawdown: number | null;
  ulcerIndex: number | null;
  historicalLongestUnderwaterMs: number | null;
  historicalUnderwaterPercentiles: DurationPercentiles | null;
  historicalMaxConsecutiveLosses: number | null;
}>;

export type QuitRuleObservation = Readonly<{
  // Signed <= 0 drawdown fraction from live peak (e.g. -0.18 = -18% from peak).
  currentDrawdown?: number | undefined;
  underwaterSteps?: number | undefined;
  underwaterMs?: number | undefined;
  consecutiveLosses?: number | undefined;
}>;

export type QuitRuleTrigger = Readonly<{
  ruleId: QuitRuleItem["id"];
  severity: "warning" | "quit";
  observed: number;
  threshold: number;
  action: QuitRuleAction;
}>;

export type QuitRuleEvaluation = Readonly<{
  advisoryOnly: true;
  status: QuitRuleSeverity;
  triggers: QuitRuleTrigger[];
}>;

// Ulcer Index (Martin & McCann, 1989): root-mean-square percentage drawdown from running peak,
// returned as a non-negative decimal fraction (0.05 = 5% RMS drawdown; multiply by 100 for points).
export const ulcerIndexOf = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  let peak = Number.NEGATIVE_INFINITY;
  let sumSquared = 0;
  for (const value of values) {
    if (value > peak) peak = value;
    const drawdown = peak > 0 ? Math.min(0, value / peak - 1) : 0;
    sumSquared += drawdown * drawdown;
  }
  return Math.sqrt(sumSquared / values.length);
};

// Ulcer Performance Index (Martin ratio, risk-free rate 0): CAGR / Ulcer Index.
export const ulcerPerformanceIndex = (
  cagr: number,
  ulcerIndex: number
): number | null => (ulcerIndex > 0 ? cagr / ulcerIndex : null);

export const durationPercentiles = (
  samples: readonly number[]
): DurationPercentiles | null => {
  if (samples.length === 0) return null;
  const ordered = sorted(samples);
  return {
    p50: quantile(ordered, 0.5),
    p75: quantile(ordered, 0.75),
    p90: quantile(ordered, 0.9),
    p95: quantile(ordered, 0.95),
    p99: quantile(ordered, 0.99),
  };
};

export const tailCountPercentiles = (
  samples: readonly number[]
): TailCountPercentiles => {
  if (samples.length === 0) {
    return { p50: 0, p75: 0, p90: 0, p95: 0, p99: 0, worst: 0 };
  }
  const ordered = sorted(samples);
  return {
    p50: quantile(ordered, 0.5),
    p75: quantile(ordered, 0.75),
    p90: quantile(ordered, 0.9),
    p95: quantile(ordered, 0.95),
    p99: quantile(ordered, 0.99),
    worst: at(ordered, ordered.length - 1),
  };
};

const buildChecklist = (params: {
  readonly stepUnit: "trades" | "bars";
  readonly drawdownWarning: number;
  readonly drawdownQuit: number;
  readonly warningSteps: number;
  readonly quitSteps: number;
  readonly historicalP95Ms: number | null;
  readonly quitMs: number | null;
  readonly streakWarning: number;
  readonly streakQuit: number;
}): QuitRuleItem[] => {
  const items: QuitRuleItem[] = [
    {
      id: "drawdown",
      label: "Max drawdown stop",
      basis: "MC p95 warning / MC p99 quit (worst of reshuffle and bootstrap)",
      warningThreshold: params.drawdownWarning,
      quitThreshold: params.drawdownQuit,
      unit: "fraction",
      action: "halt_and_retire",
    },
    {
      id: "underwater_steps",
      label: "Underwater streak stop",
      basis: `MC p95 warning / MC p99 quit consecutive underwater ${params.stepUnit}`,
      warningThreshold: params.warningSteps,
      quitThreshold: params.quitSteps,
      unit: params.stepUnit,
      action: "halt_and_retire",
    },
  ];
  if (params.quitMs !== null) {
    items.push({
      id: "underwater_duration",
      label: "Calendar underwater stop",
      basis:
        "Realized p95 warning / 1.5x longest realized underwater duration quit",
      warningThreshold: params.historicalP95Ms,
      quitThreshold: params.quitMs,
      unit: "ms",
      action: "halt_and_retire",
    });
  }
  items.push(
    {
      id: "losing_streak",
      label: "Consecutive losses stop",
      basis: `MC p95 warning / MC p99 quit consecutive losing ${params.stepUnit}`,
      warningThreshold: params.streakWarning,
      quitThreshold: params.streakQuit,
      unit: params.stepUnit,
      action: "review_and_reduce",
    },
    {
      id: "risk_of_ruin",
      label: "Pre-live risk-of-ruin gate",
      basis: "Worst-method simulated ruin probability <= 1%",
      warningThreshold: null,
      quitThreshold: MAX_ACCEPTABLE_RUIN_PROBABILITY,
      unit: "probability",
      action: "reject_before_live",
    }
  );
  return items;
};

export const preCommittedQuitRules = (
  input: PreCommittedQuitRulesInput
): PreCommittedQuitRules => {
  const { reshuffle, bootstrap, pnlSource, paths, seed } = input.monteCarlo;
  const stepUnit: "trades" | "bars" =
    pnlSource === "trades" ? "trades" : "bars";

  const drawdownWarning = Math.min(reshuffle.drawdownP5, bootstrap.drawdownP5);
  const drawdownQuit = Math.min(reshuffle.drawdownP99, bootstrap.drawdownP99);
  const mcWorstDrawdown = Math.min(
    reshuffle.worstMaxDrawdown,
    bootstrap.worstMaxDrawdown
  );

  const warningSteps = Math.ceil(
    Math.max(reshuffle.maxUnderwaterSteps.p95, bootstrap.maxUnderwaterSteps.p95)
  );
  const quitSteps = Math.ceil(
    Math.max(reshuffle.maxUnderwaterSteps.p99, bootstrap.maxUnderwaterSteps.p99)
  );
  const mcWorstSteps = Math.max(
    reshuffle.maxUnderwaterSteps.worst,
    bootstrap.maxUnderwaterSteps.worst
  );

  const historicalLongestMs =
    input.historicalLongestUnderwaterMs !== null &&
    input.historicalLongestUnderwaterMs > 0
      ? input.historicalLongestUnderwaterMs
      : null;
  const historicalP95Ms =
    historicalLongestMs === null
      ? null
      : (input.historicalUnderwaterPercentiles?.p95 ?? null);
  const historicalP99Ms =
    historicalLongestMs === null
      ? null
      : (input.historicalUnderwaterPercentiles?.p99 ?? null);
  const quitMs =
    historicalLongestMs === null
      ? null
      : Math.round(historicalLongestMs * CALENDAR_UNDERWATER_QUIT_MULTIPLIER);

  const streakWarning = Math.ceil(
    Math.max(
      reshuffle.maxConsecutiveLosses.p95,
      bootstrap.maxConsecutiveLosses.p95
    )
  );
  const streakQuit = Math.ceil(
    Math.max(
      reshuffle.maxConsecutiveLosses.p99,
      bootstrap.maxConsecutiveLosses.p99
    )
  );
  const streakWorst = Math.max(
    reshuffle.maxConsecutiveLosses.worst,
    bootstrap.maxConsecutiveLosses.worst
  );

  const worstRuinProbability = Math.max(
    reshuffle.riskOfRuin,
    bootstrap.riskOfRuin
  );

  return {
    advisoryOnly: true,
    basis: "mc_p99",
    pnlSource,
    stepUnit,
    paths,
    seed,
    drawdown: {
      warning: drawdownWarning,
      quit: drawdownQuit,
      mcWorst: mcWorstDrawdown,
      historicalMax: input.historicalMaxDrawdown,
      ulcerIndex: input.ulcerIndex,
    },
    underwater: {
      unit: stepUnit,
      warningSteps,
      quitSteps,
      mcWorstSteps,
      historicalLongestMs,
      historicalP95Ms,
      historicalP99Ms,
      quitMs,
    },
    losingStreak: {
      unit: stepUnit,
      warning: streakWarning,
      quit: streakQuit,
      mcWorst: streakWorst,
      historicalMax: input.historicalMaxConsecutiveLosses,
    },
    riskOfRuin: {
      ruinFraction: input.ruinFraction,
      worstMethodProbability: worstRuinProbability,
      maxAcceptable: MAX_ACCEPTABLE_RUIN_PROBABILITY,
      exceeded: worstRuinProbability > MAX_ACCEPTABLE_RUIN_PROBABILITY,
    },
    checklist: buildChecklist({
      stepUnit,
      drawdownWarning,
      drawdownQuit,
      warningSteps,
      quitSteps,
      historicalP95Ms,
      quitMs,
      streakWarning,
      streakQuit,
    }),
  };
};

// Check a non-negative count/duration metric (higher is worse) against warning and quit thresholds.
const checkUpperThreshold = (
  observed: number,
  warningThreshold: number | null,
  quitThreshold: number
): Readonly<{ severity: "warning" | "quit"; threshold: number }> | null => {
  if (quitThreshold === 0)
    return observed > 0 ? { severity: "quit", threshold: 0 } : null;
  if (observed >= quitThreshold)
    return { severity: "quit", threshold: quitThreshold };
  if (
    warningThreshold !== null &&
    warningThreshold > 0 &&
    observed >= warningThreshold
  )
    return { severity: "warning", threshold: warningThreshold };
  return null;
};

// Check signed <= 0 drawdown fraction (more negative is worse) against warning and quit thresholds.
const checkDrawdownThreshold = (
  observed: number,
  warningThreshold: number,
  quitThreshold: number
): "warning" | "quit" | null => {
  if (quitThreshold === 0) return observed < 0 ? "quit" : null;
  if (observed <= quitThreshold) return "quit";
  if (warningThreshold < 0 && observed <= warningThreshold) return "warning";
  return null;
};

const evaluateUpperRule = (params: {
  readonly ruleId: QuitRuleItem["id"];
  readonly observed: number | undefined;
  readonly warning: number | null;
  readonly quit: number;
  readonly quitAction: QuitRuleAction;
}): QuitRuleTrigger | null => {
  if (params.observed === undefined || !Number.isFinite(params.observed))
    return null;
  const hit = checkUpperThreshold(params.observed, params.warning, params.quit);
  if (hit === null) return null;
  return {
    ruleId: params.ruleId,
    severity: hit.severity,
    observed: params.observed,
    threshold: hit.threshold,
    action: hit.severity === "quit" ? params.quitAction : "review_and_reduce",
  };
};

const evaluateDrawdownRule = (
  observed: number | undefined,
  drawdown: PreCommittedQuitRules["drawdown"]
): QuitRuleTrigger | null => {
  if (observed === undefined || !Number.isFinite(observed)) return null;
  const severity = checkDrawdownThreshold(
    observed,
    drawdown.warning,
    drawdown.quit
  );
  if (severity === null) return null;
  return {
    ruleId: "drawdown",
    severity,
    observed,
    threshold: severity === "quit" ? drawdown.quit : drawdown.warning,
    action: severity === "quit" ? "halt_and_retire" : "review_and_reduce",
  };
};

const worstSeverity = (
  triggers: readonly QuitRuleTrigger[]
): QuitRuleSeverity => {
  if (triggers.some((trigger) => trigger.severity === "quit")) return "quit";
  return triggers.length > 0 ? "warning" : "ok";
};

// Pure advisory evaluator comparing observed live/paper metrics against frozen pre-committed rules.
export const evaluateQuitRules = (
  rules: PreCommittedQuitRules,
  observed: QuitRuleObservation
): QuitRuleEvaluation => {
  const candidates: Array<QuitRuleTrigger | null> = [
    rules.riskOfRuin.exceeded
      ? {
          ruleId: "risk_of_ruin",
          severity: "quit",
          observed: rules.riskOfRuin.worstMethodProbability,
          threshold: rules.riskOfRuin.maxAcceptable,
          action: "reject_before_live",
        }
      : null,
    evaluateDrawdownRule(observed.currentDrawdown, rules.drawdown),
    evaluateUpperRule({
      ruleId: "underwater_steps",
      observed: observed.underwaterSteps,
      warning: rules.underwater.warningSteps,
      quit: rules.underwater.quitSteps,
      quitAction: "halt_and_retire",
    }),
    rules.underwater.quitMs === null
      ? null
      : evaluateUpperRule({
          ruleId: "underwater_duration",
          observed: observed.underwaterMs,
          warning: rules.underwater.historicalP95Ms,
          quit: rules.underwater.quitMs,
          quitAction: "halt_and_retire",
        }),
    evaluateUpperRule({
      ruleId: "losing_streak",
      observed: observed.consecutiveLosses,
      warning: rules.losingStreak.warning,
      quit: rules.losingStreak.quit,
      quitAction: "review_and_reduce",
    }),
  ];
  const triggers = candidates.filter(
    (item): item is QuitRuleTrigger => item !== null
  );
  return {
    advisoryOnly: true,
    status: worstSeverity(triggers),
    triggers,
  };
};
