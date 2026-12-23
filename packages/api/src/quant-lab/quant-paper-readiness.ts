import {
  type PaperReadinessCheck,
  type PaperReadinessInput,
  type PaperReadinessOutput,
  type PostTradeReviewInput,
  type PostTradeReviewOutput,
  RESEARCH_RIGOR_VERSION,
  type RepeatedMistake,
} from "../contracts/research-rigor.ts";

// Paper-to-live exit criteria readiness evaluator (paper-trading-runbook) and post-trade
// plan-vs-reality slippage reviewer (post-trade-reviewer).
// Strictly read-only evaluation: NEVER arms trading, places orders, or modifies risk settings.

const MIN_PAPER_TRADING_DAYS = 20;
const MIN_PAPER_TRADES = 50;
const MIN_SIGNAL_MATCH_PCT = 95;
const MAX_RETURN_GAP_PCT = 10;
const MIN_ERROR_FREE_SESSIONS = 10;
const VERTEX_MAX_LOSS_PCT_CAP = 2;

export const evaluatePaperToLiveReadiness = (
  input: PaperReadinessInput
): PaperReadinessOutput => {
  const returnGapPct = Math.abs(
    input.paperMatchedReturnPct - input.backtestMatchedReturnPct
  );

  const checks: PaperReadinessCheck[] = [
    {
      code: "sample-horizon",
      detail:
        input.tradingDaysObserved >= MIN_PAPER_TRADING_DAYS ||
        input.closedPaperTrades >= MIN_PAPER_TRADES
          ? `${input.tradingDaysObserved} trading days and ${input.closedPaperTrades} closed paper trades satisfy the minimum horizon.`
          : `Need at least ${MIN_PAPER_TRADING_DAYS} trading days or ${MIN_PAPER_TRADES} closed paper trades (currently ${input.tradingDaysObserved}d / ${input.closedPaperTrades} trades).`,
      passed:
        input.tradingDaysObserved >= MIN_PAPER_TRADING_DAYS ||
        input.closedPaperTrades >= MIN_PAPER_TRADES,
    },
    {
      code: "signal-match",
      detail:
        input.signalMatchRatePct >= MIN_SIGNAL_MATCH_PCT
          ? `Signal match rate ${input.signalMatchRatePct.toFixed(1)}% meets the >=95% requirement.`
          : `Signal match rate ${input.signalMatchRatePct.toFixed(1)}% is below 95%.`,
      passed: input.signalMatchRatePct >= MIN_SIGNAL_MATCH_PCT,
    },
    {
      code: "slippage-within-assumption",
      detail:
        input.realizedAvgSlippageBps <= input.assumedSlippageBps
          ? `Realized slippage (${input.realizedAvgSlippageBps.toFixed(1)} bps) is within assumed ${input.assumedSlippageBps.toFixed(1)} bps.`
          : `Realized slippage (${input.realizedAvgSlippageBps.toFixed(1)} bps) exceeds assumed ${input.assumedSlippageBps.toFixed(1)} bps.`,
      passed: input.realizedAvgSlippageBps <= input.assumedSlippageBps,
    },
    {
      code: "return-gap-within-10pct",
      detail:
        returnGapPct <= MAX_RETURN_GAP_PCT
          ? `Matched-period return divergence (${returnGapPct.toFixed(2)}%) is within the 10% tolerance.`
          : `Matched-period return divergence (${returnGapPct.toFixed(2)}%) exceeds 10% and must be explained.`,
      passed: returnGapPct <= MAX_RETURN_GAP_PCT,
    },
    {
      code: "error-free-sessions",
      detail:
        input.consecutiveErrorFreeSessions >= MIN_ERROR_FREE_SESSIONS
          ? `${input.consecutiveErrorFreeSessions} consecutive unhandled-error-free sessions satisfy the >=10 session bar.`
          : `Only ${input.consecutiveErrorFreeSessions} consecutive error-free sessions observed (minimum 10).`,
      passed: input.consecutiveErrorFreeSessions >= MIN_ERROR_FREE_SESSIONS,
    },
    {
      code: "kill-switch-drill",
      detail:
        input.killSwitchTestedAt === null
          ? "Kill switch has not been intentionally tested during paper trading."
          : `Kill switch drill verified on ${input.killSwitchTestedAt}.`,
      passed: input.killSwitchTestedAt !== null,
    },
    {
      code: "options-only-defined-risk",
      detail:
        input.shareOpeningEntriesCount === 0 &&
        input.undefinedRiskEntriesCount === 0
          ? "Zero share-opening entries and zero undefined-risk option legs observed."
          : `Policy breach: ${input.shareOpeningEntriesCount} share-opening and ${input.undefinedRiskEntriesCount} undefined-risk entries observed.`,
      passed:
        input.shareOpeningEntriesCount === 0 &&
        input.undefinedRiskEntriesCount === 0,
    },
    {
      code: "max-loss-within-2pct-nlv",
      detail:
        input.maxObservedLossPctNlv <= VERTEX_MAX_LOSS_PCT_CAP
          ? `Max observed per-position loss (${input.maxObservedLossPctNlv.toFixed(2)}% NLV) is within the 2% cap.`
          : `Max observed per-position loss (${input.maxObservedLossPctNlv.toFixed(2)}% NLV) breaches the 2% cap.`,
      passed: input.maxObservedLossPctNlv <= VERTEX_MAX_LOSS_PCT_CAP,
    },
  ];

  const passedCount = checks.filter((check) => check.passed).length;
  const failedCount = checks.length - passedCount;

  return {
    authorizesTrading: false,
    checks,
    failedCount,
    humanApprovalNote:
      "Read-only readiness check only. Live trading and arming always require explicit written owner approval.",
    passedCount,
    readyForOwnerReview: failedCount === 0,
    returnGapPct: Number(returnGapPct.toFixed(4)),
    version: RESEARCH_RIGOR_VERSION,
  };
};

export const evaluatePostTradeReview = (
  input: PostTradeReviewInput
): PostTradeReviewOutput => {
  const fills = input.fills;
  let wins = 0;
  let inSpecCount = 0;
  let totalR = 0;
  let netPnlDollars = 0;
  let totalSlippageBps = 0;
  let totalSlippageDollars = 0;
  const mistakeCounts = new Map<string, number>();

  for (const fill of fills) {
    const netTradePnl = fill.realizedGrossPnl - fill.fees;
    netPnlDollars += netTradePnl;
    if (netTradePnl > 0) wins += 1;

    const rMultiple = netTradePnl / fill.plannedRiskDollars;
    totalR += rMultiple;

    const sizeMatched = fill.actualSize === fill.plannedSize;
    if (fill.inSpec && sizeMatched) {
      inSpecCount += 1;
    }

    // Adverse entry slippage: positive bps means worse fill than planned
    const rawEntryDiff =
      fill.side === "buy"
        ? fill.actualEntry - fill.plannedEntry
        : fill.plannedEntry - fill.actualEntry;
    const slippageBps = (rawEntryDiff / fill.plannedEntry) * 10_000;
    totalSlippageBps += slippageBps;
    totalSlippageDollars += rawEntryDiff * fill.actualSize;

    for (const tag of fill.deviationTags) {
      mistakeCounts.set(tag, (mistakeCounts.get(tag) ?? 0) + 1);
    }
    if (!fill.inSpec) {
      mistakeCounts.set(
        "off-spec-entry",
        (mistakeCounts.get("off-spec-entry") ?? 0) + 1
      );
    }
    if (!sizeMatched) {
      mistakeCounts.set(
        "size-deviation",
        (mistakeCounts.get("size-deviation") ?? 0) + 1
      );
    }
  }

  const tradeCount = fills.length;
  const winRatePct = (wins / tradeCount) * 100;
  const averageRMultiple = totalR / tradeCount;
  const expectancyDollars = netPnlDollars / tradeCount;
  const planAdherencePct = (inSpecCount / tradeCount) * 100;
  const averageSlippageBps = totalSlippageBps / tradeCount;

  const repeatedMistakes: RepeatedMistake[] = [...mistakeCounts.entries()]
    .map(([tag, count]) => ({ count, tag }))
    .sort(
      (left, right) =>
        right.count - left.count || left.tag.localeCompare(right.tag)
    );

  const topMistake = repeatedMistakes[0];
  let oneLesson: string;
  if (topMistake !== undefined) {
    oneLesson = `Eliminate "${topMistake.tag}" (${topMistake.count}/${tradeCount} trades) with a mandatory pre-entry check before the next session.`;
  } else if (averageSlippageBps > 10) {
    oneLesson = `Average entry slippage reached ${averageSlippageBps.toFixed(1)} bps; tighten limit pricing or avoid wide-spread windows.`;
  } else {
    oneLesson =
      "Plan adherence was 100% with controlled slippage; maintain current execution rules and keep logging every fill.";
  }

  return {
    averageRMultiple: Number(averageRMultiple.toFixed(4)),
    averageSlippageBps: Number(averageSlippageBps.toFixed(2)),
    expectancyDollars: Number(expectancyDollars.toFixed(2)),
    netPnlDollars: Number(netPnlDollars.toFixed(2)),
    oneLesson,
    planAdherencePct: Number(planAdherencePct.toFixed(2)),
    repeatedMistakes,
    totalSlippageDollars: Number(totalSlippageDollars.toFixed(2)),
    tradeCount,
    version: RESEARCH_RIGOR_VERSION,
    winRatePct: Number(winRatePct.toFixed(2)),
  };
};
