import { oc } from "@orpc/contract";
import { z } from "zod";

import { QuantLabJsonObjectSchema } from "./quant-lab.ts";

// Read-only research rigor, backtest skepticism, tamper-evident decision ledger verification,
// paper-to-live readiness evaluation, post-trade slippage review, microstructure analytics,
// and financial information-injection guard contracts.
// Strictly research and audit only: never creates, sizes, routes, arms, or authorizes any order.

export const RESEARCH_RIGOR_VERSION = "research-rigor-v1" as const;

export const RESEARCH_RIGOR_ERRORS = {
  BAD_REQUEST: { message: "Invalid research-rigor parameters", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

// ---------------------------------------------------------------------------
// 1. Static Look-Ahead & Survivorship Bias Scanner
// ---------------------------------------------------------------------------

export const LOOKAHEAD_SEVERITY_VALUES = [
  "critical",
  "high",
  "medium",
] as const;
export const LookaheadSeveritySchema = z.enum(LOOKAHEAD_SEVERITY_VALUES);

export const LOOKAHEAD_RULE_IDS = [
  "negative-shift",
  "centered-rolling-window",
  "backfill-future",
  "full-sample-scaler",
  "shuffled-time-split",
  "same-bar-close-fill",
  "survivorship-universe",
] as const;
export const LookaheadRuleIdSchema = z.enum(LOOKAHEAD_RULE_IDS);

export const LookaheadScanInputSchema = z.object({
  filename: z.string().trim().min(1).max(200).optional(),
  source: z.string().min(1).max(200_000),
});

export const LookaheadFindingSchema = z.object({
  excerpt: z.string().min(1),
  line: z.number().int().min(1),
  reason: z.string().min(1),
  ruleId: LookaheadRuleIdSchema,
  severity: LookaheadSeveritySchema,
});

export const LookaheadScanOutputSchema = z.object({
  filename: z.string().nullable(),
  findings: z.array(LookaheadFindingSchema),
  lineCount: z.number().int().min(1),
  status: z.enum(["clean", "review-required"]),
  version: z.literal(RESEARCH_RIGOR_VERSION),
});

// ---------------------------------------------------------------------------
// 2. Honest Strategy Spec Completeness & Policy Auditor
// ---------------------------------------------------------------------------

export const STRATEGY_INSTRUMENT_KINDS = [
  "long-option",
  "debit-spread",
  "defined-credit-spread",
  "iron-condor",
  "cash-secured-put",
  "shares",
  "naked-short-option",
] as const;
export const StrategyInstrumentKindSchema = z.enum(STRATEGY_INSTRUMENT_KINDS);

export const STRATEGY_FILL_TIMING_VALUES = [
  "next-bar-open",
  "next-bar-vwap",
  "limit-next-bar",
  "same-bar-close",
] as const;
export const StrategyFillTimingSchema = z.enum(STRATEGY_FILL_TIMING_VALUES);

export const StrategySpecAuditInputSchema = z.object({
  costs: z.object({
    commissionPerContract: z.number().min(0),
    slippageBps: z.number().min(0),
  }),
  dataSource: z.string().trim().max(500),
  entryExitRules: z.string().trim().max(2000),
  fillTiming: StrategyFillTimingSchema,
  holdoutFraction: z.number().min(0).max(0.8),
  hypothesis: z.string().trim().max(2000),
  instrumentKind: StrategyInstrumentKindSchema,
  killSwitchRule: z.string().trim().max(1000),
  maxLossPctNlv: z.number().min(0).max(100),
  outOfSampleSuccessRule: z.string().trim().max(1000),
  pointInTimeUniverse: z.boolean(),
  signalFormula: z.string().trim().max(2000),
  sizingMethod: z.string().trim().max(500),
  universe: z.string().trim().max(1000),
});

export const StrategySpecIssueSchema = z.object({
  code: z.string().min(1),
  field: z.string().min(1),
  message: z.string().min(1),
  severity: z.enum(["blocker", "warning"]),
});

export const StrategySpecAuditOutputSchema = z.object({
  authorizesTrading: z.literal(false),
  blockers: z.array(StrategySpecIssueSchema),
  completenessScore: z.number().int().min(0).max(100),
  verdict: z.enum(["ready", "incomplete", "rejected"]),
  version: z.literal(RESEARCH_RIGOR_VERSION),
  warnings: z.array(StrategySpecIssueSchema),
});

// ---------------------------------------------------------------------------
// 3. Backtest Skeptic Verdict Engine
// ---------------------------------------------------------------------------

export const BacktestSkepticInputSchema = z.object({
  doubledCostSharpe: z.number(),
  hasPinnedDataSnapshot: z.boolean(),
  hasRandomSeed: z.boolean(),
  holdoutSharpe: z.number(),
  inSampleSharpe: z.number(),
  lookaheadFindingCount: z.number().int().min(0),
  parameterSetsTried: z.number().int().min(1),
  paramPerturbation20PctSurvives: z.boolean(),
  sameBarCloseFill: z.boolean(),
  sharpeWithoutTop5Trades: z.number(),
  survivorshipBiasPresent: z.boolean(),
  totalTrades: z.number().int().min(0),
});

export const SkepticFindingSchema = z.object({
  category: z.enum([
    "lookahead",
    "universe",
    "costs-fills",
    "overfitting",
    "statistics",
    "reproducibility",
  ]),
  code: z.string().min(1),
  detail: z.string().min(1),
  severity: z.enum(["critical", "high", "medium"]),
});

export const BacktestSkepticOutputSchema = z.object({
  authorizesTrading: z.literal(false),
  findings: z.array(SkepticFindingSchema),
  nextFalsificationTest: z.string().min(1),
  verdict: z.enum(["pass", "fix", "reject"]),
  version: z.literal(RESEARCH_RIGOR_VERSION),
});

// ---------------------------------------------------------------------------
// 4. SHA-256 Hash-Chained Tamper-Evident Decision Ledger Verifier
// ---------------------------------------------------------------------------

export const DECISION_ENTRY_KINDS = [
  "research-verdict",
  "paper-signal",
  "paper-fill",
  "post-trade-review",
  "kill-switch-drill",
] as const;
export const DecisionEntryKindSchema = z.enum(DECISION_ENTRY_KINDS);

const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u);

export const DecisionLedgerEntrySchema = z.object({
  entryHash: Sha256HexSchema,
  kind: DecisionEntryKindSchema,
  payload: QuantLabJsonObjectSchema,
  prevHash: Sha256HexSchema,
  seq: z.number().int().min(0),
  strategyId: z.string().trim().min(1).max(128),
  timestamp: z.string().trim().min(1).max(64),
});

export const VerifyDecisionLedgerInputSchema = z.object({
  entries: z.array(DecisionLedgerEntrySchema).max(5000),
});

export const VerifyDecisionLedgerOutputSchema = z.object({
  checkedCount: z.number().int().min(0),
  firstFailureIndex: z.number().int().min(0).nullable(),
  firstFailureReason: z.string().nullable(),
  genesisHash: Sha256HexSchema,
  headHash: Sha256HexSchema,
  valid: z.boolean(),
  version: z.literal(RESEARCH_RIGOR_VERSION),
});

// ---------------------------------------------------------------------------
// 5. Paper-to-Live Exit Criteria Readiness Evaluator
// ---------------------------------------------------------------------------

export const PaperReadinessInputSchema = z.object({
  assumedSlippageBps: z.number().min(0),
  backtestMatchedReturnPct: z.number(),
  closedPaperTrades: z.number().int().min(0),
  consecutiveErrorFreeSessions: z.number().int().min(0),
  killSwitchTestedAt: z.string().trim().min(1).max(64).nullable(),
  maxObservedLossPctNlv: z.number().min(0).max(100),
  paperMatchedReturnPct: z.number(),
  realizedAvgSlippageBps: z.number().min(0),
  shareOpeningEntriesCount: z.number().int().min(0),
  signalMatchRatePct: z.number().min(0).max(100),
  tradingDaysObserved: z.number().int().min(0),
  undefinedRiskEntriesCount: z.number().int().min(0),
});

export const PaperReadinessCheckSchema = z.object({
  code: z.string().min(1),
  detail: z.string().min(1),
  passed: z.boolean(),
});

export const PaperReadinessOutputSchema = z.object({
  authorizesTrading: z.literal(false),
  checks: z.array(PaperReadinessCheckSchema),
  failedCount: z.number().int().min(0),
  humanApprovalNote: z.string().min(1),
  passedCount: z.number().int().min(0),
  readyForOwnerReview: z.boolean(),
  returnGapPct: z.number(),
  version: z.literal(RESEARCH_RIGOR_VERSION),
});

// ---------------------------------------------------------------------------
// 6. Post-Trade Plan-vs-Reality & Slippage Reviewer
// ---------------------------------------------------------------------------

export const PostTradeFillSchema = z.object({
  actualEntry: z.number().positive(),
  actualExit: z.number().positive(),
  actualSize: z.number().int().min(1),
  deviationTags: z.array(z.string().trim().min(1).max(64)).max(10),
  fees: z.number().min(0),
  inSpec: z.boolean(),
  // Underlying units per contract: 100 for a US option (when absent), 1 for a share.
  multiplier: z.number().int().positive().optional(),
  plannedEntry: z.number().positive(),
  plannedExit: z.number().positive(),
  plannedRiskDollars: z.number().positive(),
  plannedSize: z.number().int().min(1),
  realizedGrossPnl: z.number(),
  side: z.enum(["buy", "sell"]),
  symbol: z.string().trim().min(1).max(32),
});

export const PostTradeReviewInputSchema = z.object({
  fills: z.array(PostTradeFillSchema).min(1).max(2000),
});

export const RepeatedMistakeSchema = z.object({
  count: z.number().int().min(1),
  tag: z.string().min(1),
});

export const PostTradeReviewOutputSchema = z.object({
  averageRMultiple: z.number(),
  averageSlippageBps: z.number(),
  expectancyDollars: z.number(),
  netPnlDollars: z.number(),
  oneLesson: z.string().min(1),
  planAdherencePct: z.number().min(0).max(100),
  repeatedMistakes: z.array(RepeatedMistakeSchema),
  totalSlippageDollars: z.number(),
  tradeCount: z.number().int().min(1),
  version: z.literal(RESEARCH_RIGOR_VERSION),
  winRatePct: z.number().min(0).max(100),
});

// ---------------------------------------------------------------------------
// 7. Market Microstructure & Execution Impact Analyzer (hft.md)
// ---------------------------------------------------------------------------

export const MicrostructureInputSchema = z.object({
  bookSnapshot: z
    .object({
      ask: z.number().positive(),
      askQty: z.number().min(0),
      bid: z.number().positive(),
      bidQty: z.number().min(0),
    })
    .optional(),
  implementationShortfall: z
    .object({
      arrivalPrice: z.number().positive(),
      closePrice: z.number().positive(),
      decisionPrice: z.number().positive(),
      executionPrice: z.number().positive(),
      fees: z.number().min(0),
      filledQty: z.number().min(0),
      side: z.enum(["buy", "sell"]),
      targetQty: z.number().positive(),
    })
    .optional(),
  kyleLambdaSample: z
    .object({
      priceChanges: z.array(z.number()).min(2).max(5000),
      signedOrderFlow: z.array(z.number()).min(2).max(5000),
    })
    .optional(),
  meanReversionSeries: z.array(z.number()).min(3).max(5000).optional(),
  squareRootImpact: z
    .object({
      dailyVolatility: z.number().min(0),
      dailyVolume: z.number().positive(),
      impactCoeff: z.number().positive().default(0.5),
      orderQuantity: z.number().min(0),
    })
    .optional(),
});

export const MicrostructureOutputSchema = z.object({
  bookMetrics: z
    .object({
      bidAskSpread: z.number(),
      bidAskSpreadBps: z.number(),
      microprice: z.number(),
      midPrice: z.number(),
      orderBookImbalance: z.number().min(-1).max(1),
    })
    .nullable(),
  implementationShortfall: z
    .object({
      delayCostBps: z.number(),
      feeCostBps: z.number(),
      opportunityCostBps: z.number(),
      totalShortfallBps: z.number(),
      tradingCostBps: z.number(),
    })
    .nullable(),
  kyleLambda: z
    .object({
      lambda: z.number(),
      rSquared: z.number().min(0).max(1),
      sampleSize: z.number().int().min(2),
    })
    .nullable(),
  meanReversion: z
    .object({
      beta: z.number(),
      halfLifePeriods: z.number().nullable(),
      isMeanReverting: z.boolean(),
    })
    .nullable(),
  squareRootImpact: z
    .object({
      expectedImpactBps: z.number(),
      participationRate: z.number(),
    })
    .nullable(),
  version: z.literal(RESEARCH_RIGOR_VERSION),
});

// ---------------------------------------------------------------------------
// 8. Financial Information-Injection & Prompt-Injection Guard (arXiv 2610.26438)
// ---------------------------------------------------------------------------

export const InfoInjectionInputSchema = z.object({
  corroboratingSources: z.number().int().min(0).default(1),
  sourceLabel: z.string().trim().min(1).max(120).optional(),
  text: z.string().min(1).max(50_000),
});

export const InfoInjectionMatchSchema = z.object({
  detail: z.string().min(1),
  ruleId: z.enum([
    "prompt-override",
    "order-directive",
    "risk-bypass-directive",
    "uncorroborated-extreme-claim",
    "urgency-spoofing",
  ]),
  severity: z.enum(["critical", "high", "medium"]),
});

export const InfoInjectionOutputSchema = z.object({
  matches: z.array(InfoInjectionMatchSchema),
  riskScore: z.number().int().min(0).max(100),
  sanitizedExcerpt: z.string(),
  sourceLabel: z.string().nullable(),
  status: z.enum(["clean", "flagged", "quarantined"]),
  version: z.literal(RESEARCH_RIGOR_VERSION),
});

// ---------------------------------------------------------------------------
// oRPC Contract
// ---------------------------------------------------------------------------

const rigor = oc.errors(RESEARCH_RIGOR_ERRORS);

const scanLookahead = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.scanLookahead",
    path: "/research-rigor/scan-lookahead",
    summary:
      "Scan backtest source text for look-ahead bias, data leakage, and survivorship patterns (read-only)",
    tags: ["Strategy validation"],
  })
  .input(LookaheadScanInputSchema)
  .output(LookaheadScanOutputSchema);

const auditStrategySpec = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.auditStrategySpec",
    path: "/research-rigor/audit-strategy-spec",
    summary:
      "Audit a strategy spec for completeness and Vertex options-only defined-risk compliance (read-only)",
    tags: ["Strategy validation"],
  })
  .input(StrategySpecAuditInputSchema)
  .output(StrategySpecAuditOutputSchema);

const evaluateBacktestSkeptic = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.evaluateBacktestSkeptic",
    path: "/research-rigor/backtest-skeptic",
    summary:
      "Evaluate backtest metrics and controls for leakage, costs, overfitting, and reproducibility (read-only)",
    tags: ["Strategy validation"],
  })
  .input(BacktestSkepticInputSchema)
  .output(BacktestSkepticOutputSchema);

const verifyDecisionLedger = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.verifyDecisionLedger",
    path: "/research-rigor/verify-decision-ledger",
    summary:
      "Verify a SHA-256 hash-chained decision audit trail for tamper evidence (read-only)",
    tags: ["Strategy validation"],
  })
  .input(VerifyDecisionLedgerInputSchema)
  .output(VerifyDecisionLedgerOutputSchema);

const evaluatePaperReadiness = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.evaluatePaperReadiness",
    path: "/research-rigor/paper-readiness",
    summary:
      "Evaluate paper-trading exit criteria before owner review (read-only, never authorizes trading)",
    tags: ["Strategy validation"],
  })
  .input(PaperReadinessInputSchema)
  .output(PaperReadinessOutputSchema);

const evaluatePostTradeReview = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.evaluatePostTradeReview",
    path: "/research-rigor/post-trade-review",
    summary:
      "Compare completed trade fills against plan for slippage, adherence, expectancy, and recurring mistakes (read-only)",
    tags: ["Strategy validation"],
  })
  .input(PostTradeReviewInputSchema)
  .output(PostTradeReviewOutputSchema);

const analyzeMicrostructure = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.analyzeMicrostructure",
    path: "/research-rigor/microstructure",
    summary:
      "Compute order-book imbalance, microprice, Kyle lambda, square-root impact, implementation shortfall, and OU half-life (read-only)",
    tags: ["Strategy validation"],
  })
  .input(MicrostructureInputSchema)
  .output(MicrostructureOutputSchema);

const inspectInfoInjection = rigor
  .route({
    method: "POST",
    operationId: "researchRigor.inspectInfoInjection",
    path: "/research-rigor/inspect-info-injection",
    summary:
      "Inspect untrusted financial headlines or notes for prompt-injection and rumor-spoofing attacks (read-only)",
    tags: ["Strategy validation"],
  })
  .input(InfoInjectionInputSchema)
  .output(InfoInjectionOutputSchema);

export const researchRigorContract = {
  analyzeMicrostructure,
  auditStrategySpec,
  evaluateBacktestSkeptic,
  evaluatePaperReadiness,
  evaluatePostTradeReview,
  inspectInfoInjection,
  scanLookahead,
  verifyDecisionLedger,
};

export type LookaheadSeverity = z.infer<typeof LookaheadSeveritySchema>;
export type LookaheadRuleId = z.infer<typeof LookaheadRuleIdSchema>;
export type LookaheadScanInput = z.input<typeof LookaheadScanInputSchema>;
export type LookaheadFinding = z.infer<typeof LookaheadFindingSchema>;
export type LookaheadScanOutput = z.infer<typeof LookaheadScanOutputSchema>;

export type StrategyInstrumentKind = z.infer<
  typeof StrategyInstrumentKindSchema
>;
export type StrategyFillTiming = z.infer<typeof StrategyFillTimingSchema>;
export type StrategySpecAuditInput = z.input<
  typeof StrategySpecAuditInputSchema
>;
export type StrategySpecIssue = z.infer<typeof StrategySpecIssueSchema>;
export type StrategySpecAuditOutput = z.infer<
  typeof StrategySpecAuditOutputSchema
>;

export type BacktestSkepticInput = z.input<typeof BacktestSkepticInputSchema>;
export type SkepticFinding = z.infer<typeof SkepticFindingSchema>;
export type BacktestSkepticOutput = z.infer<typeof BacktestSkepticOutputSchema>;

export type DecisionEntryKind = z.infer<typeof DecisionEntryKindSchema>;
export type DecisionLedgerEntry = z.infer<typeof DecisionLedgerEntrySchema>;
export type VerifyDecisionLedgerInput = z.input<
  typeof VerifyDecisionLedgerInputSchema
>;
export type VerifyDecisionLedgerOutput = z.infer<
  typeof VerifyDecisionLedgerOutputSchema
>;

export type PaperReadinessInput = z.input<typeof PaperReadinessInputSchema>;
export type PaperReadinessCheck = z.infer<typeof PaperReadinessCheckSchema>;
export type PaperReadinessOutput = z.infer<typeof PaperReadinessOutputSchema>;

export type PostTradeFill = z.infer<typeof PostTradeFillSchema>;
export type PostTradeReviewInput = z.input<typeof PostTradeReviewInputSchema>;
export type RepeatedMistake = z.infer<typeof RepeatedMistakeSchema>;
export type PostTradeReviewOutput = z.infer<typeof PostTradeReviewOutputSchema>;

export type MicrostructureInput = z.input<typeof MicrostructureInputSchema>;
export type MicrostructureOutput = z.infer<typeof MicrostructureOutputSchema>;

export type InfoInjectionInput = z.input<typeof InfoInjectionInputSchema>;
export type InfoInjectionMatch = z.infer<typeof InfoInjectionMatchSchema>;
export type InfoInjectionOutput = z.infer<typeof InfoInjectionOutputSchema>;
