import {
  type BacktestSkepticInput,
  type BacktestSkepticOutput,
  type LookaheadFinding,
  type LookaheadRuleId,
  type LookaheadScanInput,
  type LookaheadScanOutput,
  type LookaheadSeverity,
  RESEARCH_RIGOR_VERSION,
  type SkepticFinding,
  type StrategySpecAuditInput,
  type StrategySpecAuditOutput,
  type StrategySpecIssue,
} from "../contracts/research-rigor.ts";

// Deterministic backtest skepticism, static look-ahead leakage scanner, and honest strategy-spec
// auditor. Strictly research-only: returns diagnostics and verdicts, never authorizes trading.

type LookaheadRule = Readonly<{
  pattern: RegExp;
  reason: string;
  ruleId: LookaheadRuleId;
  severity: LookaheadSeverity;
}>;

const LOOKAHEAD_RULES: readonly LookaheadRule[] = Object.freeze([
  {
    pattern: /\.shift\(\s*-\s*\d+/gu,
    reason:
      "Negative shift pulls future rows backward; safe only for a target label, never a signal feature.",
    ruleId: "negative-shift",
    severity: "critical",
  },
  {
    pattern: /center\s*=\s*True/gu,
    reason:
      "Centered rolling windows include future bars after the current observation.",
    ruleId: "centered-rolling-window",
    severity: "critical",
  },
  {
    pattern: /\.bfill\(|fillna\([^)]*method\s*=\s*["'](?:bfill|backfill)["']/gu,
    reason: "Backfill copies future values into past timestamps.",
    ruleId: "backfill-future",
    severity: "critical",
  },
  {
    pattern:
      /(?:StandardScaler|MinMaxScaler|RobustScaler)\(\)\.fit(?:_transform)?\(\s*(?:X|df|data)\b/gu,
    reason:
      "Fitting a scaler on the full dataset leaks test-set distribution statistics into training.",
    ruleId: "full-sample-scaler",
    severity: "high",
  },
  {
    pattern: /train_test_split\((?![^)]*shuffle\s*=\s*False)/gu,
    reason:
      "Shuffled train_test_split leaks future regimes into training; use chronological or walk-forward splits.",
    ruleId: "shuffled-time-split",
    severity: "high",
  },
  {
    pattern: /fill_at_signal_close|same_bar_close\s*=\s*(?:True|true)/gu,
    reason:
      "Filling at the same bar close that generated the signal assumes knowledge of the close before it occurs.",
    ruleId: "same-bar-close-fill",
    severity: "critical",
  },
  {
    pattern:
      /(?:\bcurrent_constituents\b|\bsp500_tickers\(\)|\bnasdaq100_now\b)/giu,
    reason:
      "Using current index constituents for historical dates introduces survivorship bias.",
    ruleId: "survivorship-universe",
    severity: "high",
  },
]);

const SEVERITY_ORDER: Readonly<Record<LookaheadSeverity, number>> =
  Object.freeze({
    critical: 0,
    high: 1,
    medium: 2,
  });

export const scanBacktestSourceForLookahead = (
  input: LookaheadScanInput
): LookaheadScanOutput => {
  const lines = input.source.split(/\r?\n/u);
  const findings: LookaheadFinding[] = [];

  for (const [index, rawLine] of lines.entries()) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;

    for (const rule of LOOKAHEAD_RULES) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(rawLine)) {
        findings.push({
          excerpt: trimmed.slice(0, 120),
          line: index + 1,
          reason: rule.reason,
          ruleId: rule.ruleId,
          severity: rule.severity,
        });
      }
    }
  }

  findings.sort(
    (left, right) =>
      SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
      left.line - right.line ||
      left.ruleId.localeCompare(right.ruleId)
  );

  return {
    filename: input.filename ?? null,
    findings,
    lineCount: lines.length,
    status: findings.length === 0 ? "clean" : "review-required",
    version: RESEARCH_RIGOR_VERSION,
  };
};

const VERTEX_MAX_LOSS_PCT_CAP = 2;
const RECOMMENDED_MIN_HOLDOUT_FRACTION = 0.2;

export const auditStrategySpec = (
  input: StrategySpecAuditInput
): StrategySpecAuditOutput => {
  const blockers: StrategySpecIssue[] = [];
  const warnings: StrategySpecIssue[] = [];

  // Standing Vertex policy checks (no shares ever, defined-risk options, 2% max-loss cap)
  if (input.instrumentKind === "shares") {
    blockers.push({
      code: "no-shares-ever",
      field: "instrumentKind",
      message:
        "Vertex never opens share positions; express the thesis with a defined-risk option structure.",
      severity: "blocker",
    });
  } else if (input.instrumentKind === "naked-short-option") {
    blockers.push({
      code: "undefined-risk-structure",
      field: "instrumentKind",
      message:
        "Naked short options have undefined risk and are blocked under Vertex standing rules.",
      severity: "blocker",
    });
  }

  if (
    input.maxLossPctNlv <= 0 ||
    input.maxLossPctNlv > VERTEX_MAX_LOSS_PCT_CAP
  ) {
    blockers.push({
      code: "max-loss-cap-exceeded",
      field: "maxLossPctNlv",
      message:
        "Per-position max loss must be greater than 0% and at most 2% of NLV.",
      severity: "blocker",
    });
  }

  if (input.fillTiming === "same-bar-close") {
    blockers.push({
      code: "same-bar-close-fill",
      field: "fillTiming",
      message:
        "Signals computed on bar t must fill on bar t+1 (next-bar open/VWAP/limit), not bar t close.",
      severity: "blocker",
    });
  }

  // Required text fields for an honest strategy spec (9 core items)
  const requiredFields: readonly (readonly [
    field: keyof StrategySpecAuditInput,
    code: string,
    label: string,
  ])[] = [
    ["hypothesis", "missing-hypothesis", "Economic hypothesis"],
    ["universe", "missing-universe", "Universe definition"],
    ["dataSource", "missing-data-source", "Data source and adjustments"],
    ["signalFormula", "missing-signal", "Exact signal formula"],
    ["entryExitRules", "missing-entry-exit", "Entry and exit rules"],
    ["sizingMethod", "missing-sizing", "Position sizing rule"],
    ["killSwitchRule", "missing-kill-switch", "Kill switch condition"],
    [
      "outOfSampleSuccessRule",
      "missing-oos-rule",
      "Out-of-sample pass/fail criterion",
    ],
  ];

  let filledRequired = 0;
  for (const [field, code, label] of requiredFields) {
    const value = String(input[field]).trim();
    if (value.length >= 10) {
      filledRequired += 1;
    } else {
      warnings.push({
        code,
        field,
        message: `${label} is missing or too vague (provide at least 10 characters).`,
        severity: "warning",
      });
    }
  }

  if (!input.pointInTimeUniverse) {
    warnings.push({
      code: "non-pit-universe",
      field: "pointInTimeUniverse",
      message:
        "Universe is not point-in-time; survivorship bias must be disclosed and tested.",
      severity: "warning",
    });
  }

  if (input.holdoutFraction < RECOMMENDED_MIN_HOLDOUT_FRACTION) {
    warnings.push({
      code: "small-holdout",
      field: "holdoutFraction",
      message:
        "Reserve at least 20% of history as an untouched out-of-sample hold-out.",
      severity: "warning",
    });
  }

  if (
    input.costs.commissionPerContract === 0 &&
    input.costs.slippageBps === 0
  ) {
    warnings.push({
      code: "zero-cost-assumption",
      field: "costs",
      message:
        "Zero commission and zero slippage overstate edge; include realistic transaction costs.",
      severity: "warning",
    });
  }

  // Completeness score: 8 required text fields + PIT + holdout + costs = 11 weighted checks
  const extraChecks =
    (input.pointInTimeUniverse ? 1 : 0) +
    (input.holdoutFraction >= RECOMMENDED_MIN_HOLDOUT_FRACTION ? 1 : 0) +
    (input.costs.commissionPerContract > 0 || input.costs.slippageBps > 0
      ? 1
      : 0);
  const completenessScore = Math.round(
    ((filledRequired + extraChecks) / 11) * 100
  );

  let verdict: StrategySpecAuditOutput["verdict"];
  if (blockers.length > 0) {
    verdict = "rejected";
  } else if (warnings.length > 0) {
    verdict = "incomplete";
  } else {
    verdict = "ready";
  }

  return {
    authorizesTrading: false,
    blockers,
    completenessScore,
    verdict,
    version: RESEARCH_RIGOR_VERSION,
    warnings,
  };
};

const nextFalsificationTestFor = (
  topFinding: SkepticFinding | undefined
): string => {
  if (topFinding === undefined) {
    return "Run a 20-day paper-trading shadow window and compare live signal match and realized slippage against the backtest.";
  }
  switch (topFinding.category) {
    case "lookahead":
      return "Remove all flagged future-peeking features, re-run with strict bar t -> t+1 lag, and check whether hold-out Sharpe remains positive.";
    case "costs-fills":
      return "Re-run with next-bar open fills and 2x bid-ask/commission costs; reject if net Sharpe turns negative.";
    case "overfitting":
      return "Run CSCV PBO and ±20% parameter-plateau stress on the sealed hold-out window without retuning.";
    case "universe":
      return "Re-run on a point-in-time historical universe including delisted tickers and compare drawdown and CAGR.";
    case "statistics":
      return "Extend history or broaden the liquid options universe to reach >=100 trades and verify Sharpe survives excluding the top 5 trades.";
    case "reproducibility":
      return "Pin the exact market-bar snapshot SHA-256 and PRNG seed, then confirm two independent runs produce byte-identical trade logs.";
  }
};

export const evaluateBacktestSkeptic = (
  input: BacktestSkepticInput
): BacktestSkepticOutput => {
  const findings: SkepticFinding[] = [];

  if (input.lookaheadFindingCount > 0) {
    findings.push({
      category: "lookahead",
      code: "lookahead-leakage",
      detail: `Static audit flagged ${input.lookaheadFindingCount} unresolved look-ahead leakage pattern(s).`,
      severity: "critical",
    });
  }

  if (input.sameBarCloseFill) {
    findings.push({
      category: "costs-fills",
      code: "same-bar-close-fill",
      detail:
        "Backtest fills on the same bar close that generated the signal; rerun with t+1 open fills.",
      severity: "critical",
    });
  }

  if (input.survivorshipBiasPresent) {
    findings.push({
      category: "universe",
      code: "survivorship-bias",
      detail:
        "Universe uses current constituents rather than point-in-time membership including delistings.",
      severity: "high",
    });
  }

  if (input.doubledCostSharpe <= 0) {
    findings.push({
      category: "costs-fills",
      code: "fails-2x-cost-stress",
      detail: `Sharpe drops to ${input.doubledCostSharpe.toFixed(2)} under 2x transaction costs; edge does not clear friction.`,
      severity: "critical",
    });
  }

  if (input.inSampleSharpe > 3) {
    findings.push({
      category: "overfitting",
      code: "suspicious-high-sharpe",
      detail: `In-sample Sharpe of ${input.inSampleSharpe.toFixed(2)} exceeds 3.0; inspect for leakage or unrealistic fills.`,
      severity: "high",
    });
  }

  if (input.holdoutSharpe <= 0) {
    findings.push({
      category: "overfitting",
      code: "holdout-collapse",
      detail: `Hold-out Sharpe (${input.holdoutSharpe.toFixed(2)}) is non-positive; strategy shows no out-of-sample edge.`,
      severity: "critical",
    });
  } else if (
    input.inSampleSharpe > 0 &&
    input.holdoutSharpe < input.inSampleSharpe * 0.5
  ) {
    findings.push({
      category: "overfitting",
      code: "holdout-collapse",
      detail: `Hold-out Sharpe (${input.holdoutSharpe.toFixed(2)}) is below half of in-sample Sharpe (${input.inSampleSharpe.toFixed(2)}).`,
      severity: "critical",
    });
  }

  if (!input.paramPerturbation20PctSurvives) {
    findings.push({
      category: "overfitting",
      code: "fragile-parameters",
      detail:
        "Performance collapses when key parameters shift by ±20%, indicating an overfit peak.",
      severity: "high",
    });
  }

  if (input.parameterSetsTried >= 50) {
    findings.push({
      category: "overfitting",
      code: "high-multiple-testing",
      detail: `${input.parameterSetsTried} parameter variants were tested; apply Deflated Sharpe Ratio and PBO before trusting the winner.`,
      severity: "medium",
    });
  }

  if (input.totalTrades < 30) {
    findings.push({
      category: "statistics",
      code: "very-thin-sample",
      detail: `Only ${input.totalTrades} trades observed (< 30); statistical confidence is insufficient.`,
      severity: "critical",
    });
  } else if (input.totalTrades < 100) {
    findings.push({
      category: "statistics",
      code: "thin-sample",
      detail: `${input.totalTrades} trades observed (< 100); treat return estimates as tentative.`,
      severity: "medium",
    });
  }

  if (input.sharpeWithoutTop5Trades <= 0) {
    findings.push({
      category: "statistics",
      code: "top5-concentration",
      detail: `Sharpe falls to ${input.sharpeWithoutTop5Trades.toFixed(2)} when the best 5 trades are removed.`,
      severity: "high",
    });
  }

  if (!(input.hasPinnedDataSnapshot && input.hasRandomSeed)) {
    findings.push({
      category: "reproducibility",
      code: "missing-reproducibility-pin",
      detail:
        "Pin both the data snapshot hash/date and random seed so any rerun reproduces identical trades.",
      severity: "medium",
    });
  }

  findings.sort(
    (left, right) =>
      SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
      left.code.localeCompare(right.code)
  );

  const hasCritical = findings.some((item) => item.severity === "critical");
  let verdict: BacktestSkepticOutput["verdict"];
  if (hasCritical) {
    verdict = "reject";
  } else if (findings.length > 0) {
    verdict = "fix";
  } else {
    verdict = "pass";
  }

  return {
    authorizesTrading: false,
    findings,
    nextFalsificationTest: nextFalsificationTestFor(findings[0]),
    verdict,
    version: RESEARCH_RIGOR_VERSION,
  };
};
