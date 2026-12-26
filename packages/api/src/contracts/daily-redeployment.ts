import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  DAILY_REDEPLOYMENT_STRUCTURES,
  validateOptionStructureLegs,
} from "../daily-redeployment-math.ts";
import { CalendarDateSchema } from "./calendar-date.ts";
import { GOLIVE_EXIT_RULE } from "./golive-drafts.ts";
import { REGIME_SUMMARY_STATES } from "./market-regime.ts";
import {
  DailyRedeploymentHoldingsOverlapInputSchema,
  DailyRedeploymentHoldingsOverlapOutputSchema,
} from "./redeployment-overlap.ts";
import { RISK_ALLOCATOR_SYMBOL_PATTERN } from "./risk-allocator.ts";

// Proposal-only daily midnight redeployment & rebalancing contract (dailyRedeployment.*).
// Strictly advisory / draft / operator preference storage: no procedure here places orders,
// touches an order bridge, arms trading, or modifies live risk caps.

export const DAILY_REDEPLOYMENT_MAX_POSITIONS = 50;
export const DAILY_REDEPLOYMENT_MAX_BUCKETS = 20;
export const DAILY_REDEPLOYMENT_MAX_PHASES = 12;
export const DAILY_REDEPLOYMENT_MAX_MARKET_NOTES = 40;
export const DAILY_REDEPLOYMENT_MAX_BLOCKED_PROPOSALS = 50;
export const DAILY_REDEPLOYMENT_NOTE_MAX_LENGTH = 500;
export const DAILY_REDEPLOYMENT_POSITION_KEY_PATTERN =
  /^[a-z0-9][a-z0-9_-]{0,63}$/u;

const isStorableText = (value: string): boolean =>
  !/[\0\uD800-\uDFFF]/u.test(value);

const storableString = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine(isStorableText, {
    message: "Text must not contain NUL bytes or lone surrogates",
  });

export const DailyRedeploymentNlvSourceSchema = z.enum([
  "configured_reference",
  "model_reference",
]);

export const DailyRedeploymentBucketStatusSchema = z.enum([
  "funded",
  "underweight",
  "overweight",
  "paused",
]);

export const DailyRedeploymentActionSchema = z.enum([
  "open",
  "add",
  "rebalance",
  "roll",
  "hold",
  "trim",
]);

export const DailyRedeploymentStructureSchema = z.enum(
  DAILY_REDEPLOYMENT_STRUCTURES
);

export const DailyRedeploymentExecutionModeSchema = z.enum([
  "manual_approval",
  "auto_eligible_intraday",
]);

export const DailyRedeploymentPreferenceSchema = z.enum([
  "manual_pending",
  "approved_proposal",
  "auto_rebalance_eligible",
  "skipped",
]);

export const DailyRedeploymentLegSchema = z
  .object({
    delta: z.number().finite().min(-1).max(1).nullable().default(null),
    expiry: CalendarDateSchema,
    gamma: z.number().finite().min(-10).max(10).nullable().default(null),
    iv: z.number().finite().nonnegative().max(10).nullable().default(null),
    optionType: z.enum(["call", "put"]),
    premium: z.number().finite().positive().max(1e6),
    side: z.enum(["long", "short"]),
    strike: z.number().finite().positive().max(1e6),
    theta: z.number().finite().min(-1000).max(1000).nullable().default(null),
    vega: z.number().finite().min(-1000).max(1000).nullable().default(null),
  })
  .strict();

export const DailyRedeploymentBucketInputSchema = z
  .object({
    currentPct: z.number().finite().min(0).max(100),
    id: storableString(1, 64),
    name: storableString(1, 120),
    status: DailyRedeploymentBucketStatusSchema,
    targetPct: z.number().finite().min(0).max(100),
  })
  .strict();

export const DailyRedeploymentBucketOutputSchema =
  DailyRedeploymentBucketInputSchema.extend({
    deltaPct: z.number().finite(),
  });

export const DailyRedeploymentPhaseSchema = z
  .object({
    durationDays: z.number().int().min(1).max(365),
    executionMode: DailyRedeploymentExecutionModeSchema,
    id: storableString(1, 64),
    label: storableString(1, 120),
    startDayOffset: z.number().int().min(0).max(365),
    triggerCondition: storableString(1, 240),
  })
  .strict();

export const DailyRedeploymentMarketNoteSchema = z
  .object({
    claimCounts: z
      .object({
        cannotCheck: z.number().int().nonnegative(),
        contradicted: z.number().int().nonnegative(),
        supported: z.number().int().nonnegative(),
        unverified: z.number().int().nonnegative(),
      })
      .strict(),
    confidence: z.enum(["low", "medium", "high"]),
    id: storableString(1, 80),
    reviewBy: CalendarDateSchema.nullable().default(null),
    stance: z.enum(["risk-on", "risk-off", "neutral"]),
    theme: storableString(1, 240),
  })
  .strict();

export const DailyRedeploymentGateInputsSchema = z
  .object({
    earningsWithin7Days: z.boolean(),
    existingOpenPremiumUsd: z.number().finite().nonnegative().max(1e12),
    qualityHoldPassed: z.boolean(),
  })
  .strict();

export const DailyRedeploymentGateInputsOutputSchema = z
  .object({
    earningsWithin7Days: z.boolean(),
    existingOpenPremiumUsd: z
      .number()
      .finite()
      .nonnegative()
      .max(1e12)
      .nullable(),
    qualityHoldPassed: z.boolean(),
  })
  .strict();

export const DailyRedeploymentBidAskStatusSchema = z.enum([
  "pass",
  "blocked",
  "not_live",
]);

export const DailyRedeploymentBidAskCheckSchema = z
  .object({
    detail: storableString(1, 400),
    status: DailyRedeploymentBidAskStatusSchema,
  })
  .strict();

export const DailyRedeploymentBottomVerdictSchema = z
  .object({
    reason: storableString(1, 400),
    verdict: z.enum(["wait", "confirmed_bottom"]),
  })
  .strict();

export const DailyRedeploymentBlockedProposalSchema = z
  .object({
    positionKey: z.string().regex(DAILY_REDEPLOYMENT_POSITION_KEY_PATTERN),
    reason: storableString(1, 400),
    structure: DailyRedeploymentStructureSchema,
    symbol: z.string().regex(RISK_ALLOCATOR_SYMBOL_PATTERN),
  })
  .strict();

export const DailyRedeploymentGateVerdictSchema = z
  .object({
    detail: storableString(1, 400),
    id: z.enum([
      "defined_risk_options_only",
      "max_loss_2pct_nlv",
      "premium_cap_per_name",
      "short_option_exclusions",
      "standing_exit_rule",
      "bid_ask_spread",
    ]),
    label: storableString(1, 120),
    passed: z.boolean(),
    // Set only on bid_ask_spread; "not_live" always comes with passed: false.
    status: DailyRedeploymentBidAskStatusSchema.optional(),
  })
  .strict();

export const DailyRedeploymentPositionInputSchema = z
  .object({
    action: DailyRedeploymentActionSchema,
    // Absent or null: the generator did not run the bid/ask check.
    bidAskCheck: DailyRedeploymentBidAskCheckSchema.nullish(),
    bucketId: storableString(1, 64),
    contracts: z.number().int().min(0).max(10_000),
    currentNlvPct: z.number().finite().min(0).max(100),
    dte: z.number().int().min(0).max(3650),
    executionMode: DailyRedeploymentExecutionModeSchema,
    exitRule: z.literal(GOLIVE_EXIT_RULE),
    gateInputs: DailyRedeploymentGateInputsSchema,
    legs: z.array(DailyRedeploymentLegSchema).min(1).max(2),
    phaseId: storableString(1, 64),
    positionKey: z.string().regex(DAILY_REDEPLOYMENT_POSITION_KEY_PATTERN),
    rank: z.number().int().min(1).max(DAILY_REDEPLOYMENT_MAX_POSITIONS),
    rationale: storableString(1, 1000),
    spotPrice: z.number().finite().positive().max(1e6),
    structure: DailyRedeploymentStructureSchema,
    symbol: z.string().regex(RISK_ALLOCATOR_SYMBOL_PATTERN),
    targetNlvPct: z.number().finite().min(0).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    const check = validateOptionStructureLegs(value.structure, value.legs);
    if (!check.ok) {
      ctx.addIssue({
        code: "custom",
        message: check.message,
        path: ["legs"],
      });
    }
  });

export const DailyRedeploymentIngestInputSchema = z
  .object({
    // blockedProposals and bottomVerdict may be absent or null, so older payloads stay valid.
    blockedProposals: z
      .array(DailyRedeploymentBlockedProposalSchema)
      .max(DAILY_REDEPLOYMENT_MAX_BLOCKED_PROPOSALS)
      .nullish(),
    bottomVerdict: DailyRedeploymentBottomVerdictSchema.nullish(),
    buckets: z
      .array(DailyRedeploymentBucketInputSchema)
      .max(DAILY_REDEPLOYMENT_MAX_BUCKETS),
    currentAtRiskPct: z.number().finite().min(0).max(100),
    generatedAt: z.iso.datetime(),
    marketNotes: z
      .array(DailyRedeploymentMarketNoteSchema)
      .max(DAILY_REDEPLOYMENT_MAX_MARKET_NOTES),
    nlvReferenceUsd: z.number().finite().positive().max(1e12),
    nlvSource: DailyRedeploymentNlvSourceSchema,
    phases: z
      .array(DailyRedeploymentPhaseSchema)
      .max(DAILY_REDEPLOYMENT_MAX_PHASES),
    planDate: CalendarDateSchema,
    positions: z
      .array(DailyRedeploymentPositionInputSchema)
      .max(DAILY_REDEPLOYMENT_MAX_POSITIONS),
    regimeSummary: z.enum(REGIME_SUMMARY_STATES),
    reportUrls: z
      .object({
        htmlUrl: storableString(1, 500).nullable().default(null),
        pdfFilename: storableString(1, 200).nullable().default(null),
      })
      .strict()
      .default({ htmlUrl: null, pdfFilename: null }),
    sourceMetadata: z
      .object({
        generatorVersion: storableString(1, 64),
        optionChainAsOf: storableString(1, 64),
        planId: storableString(1, 100),
        planVersion: z.number().int().nonnegative(),
        regimeAsOf: storableString(1, 64),
        scheduledSlot: storableString(1, 64),
      })
      .strict(),
    summaryHeadline: storableString(1, 280),
    targetAtRiskPct: z.number().finite().min(0).max(100),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const seenKeys = new Set<string>();
    const seenRanks = new Set<number>();
    for (const [i, pos] of plan.positions.entries()) {
      if (seenKeys.has(pos.positionKey)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate positionKey: ${pos.positionKey}`,
          path: ["positions", i, "positionKey"],
        });
      }
      seenKeys.add(pos.positionKey);
      if (seenRanks.has(pos.rank)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate rank: ${pos.rank}`,
          path: ["positions", i, "rank"],
        });
      }
      seenRanks.add(pos.rank);
    }

    const positionByKey = new Map(
      plan.positions.map((pos) => [pos.positionKey, pos])
    );
    const seenBlockedKeys = new Set<string>();
    for (const [i, blocked] of (plan.blockedProposals ?? []).entries()) {
      const key = blocked.positionKey;
      if (seenBlockedKeys.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate blocked positionKey: ${key}`,
          path: ["blockedProposals", i, "positionKey"],
        });
      }
      seenBlockedKeys.add(key);
      const position = positionByKey.get(key);
      if (position === undefined) continue;
      if (position.bidAskCheck?.status !== "blocked") {
        ctx.addIssue({
          code: "custom",
          message: `${key} is on the blocked list but its position is not blocked by the bid/ask check`,
          path: ["blockedProposals", i, "positionKey"],
        });
      }
      if (
        position.symbol !== blocked.symbol ||
        position.structure !== blocked.structure
      ) {
        ctx.addIssue({
          code: "custom",
          message: `${key} has another symbol or structure on the blocked list than in its position`,
          path: ["blockedProposals", i, "positionKey"],
        });
      }
    }
  });

export const DailyRedeploymentIngestOutputSchema = z
  .object({
    allPassedCount: z.number().int().nonnegative(),
    blockedCount: z.number().int().nonnegative(),
    planDate: CalendarDateSchema,
    positionCount: z.number().int().nonnegative(),
    // Positions with no blocked gate whose bid/ask quotes were not live.
    quotesNotLiveCount: z.number().int().nonnegative(),
    storedAt: z.iso.datetime(),
  })
  .strict();

export const DailyRedeploymentPositionOutputSchema = z
  .object({
    action: DailyRedeploymentActionSchema,
    allGatesPassed: z.boolean(),
    bucketId: z.string(),
    bucketName: z.string(),
    contracts: z.number().int().nonnegative().nullable(),
    currentNlvPct: z.number().finite(),
    deltaNlvPct: z.number().finite(),
    dte: z.number().int().nonnegative(),
    executionMode: DailyRedeploymentExecutionModeSchema,
    exitRule: z.literal(GOLIVE_EXIT_RULE),
    gateInputs: DailyRedeploymentGateInputsOutputSchema,
    gates: z.array(DailyRedeploymentGateVerdictSchema),
    greeks: z
      .object({
        delta: z.number().finite().nullable(),
        gamma: z.number().finite().nullable(),
        ivAvg: z.number().finite().nullable(),
        theta: z.number().finite().nullable(),
        vega: z.number().finite().nullable(),
      })
      .strict(),
    isLeaps: z.boolean(),
    legs: z.array(DailyRedeploymentLegSchema),
    maxLossNlvPct: z.number().finite(),
    maxLossUsd: z.number().finite().nullable(),
    maxProfitUsd: z.number().finite().nullable(),
    netDebitOrCreditUsd: z.number().finite().nullable(),
    operatorNote: z.string().nullable(),
    operatorPreference: DailyRedeploymentPreferenceSchema,
    phaseId: z.string(),
    phaseWindowLabel: z.string(),
    planDate: CalendarDateSchema,
    positionKey: z.string(),
    preferenceUpdatedAt: z.iso.datetime().nullable(),
    preferenceUpdatedBy: z.string().nullable(),
    rank: z.number().int().positive(),
    rationale: z.string(),
    spotPrice: z.number().finite().positive(),
    structure: DailyRedeploymentStructureSchema,
    symbol: z.string(),
    targetNlvPct: z.number().finite(),
  })
  .strict();

export const DailyRedeploymentPlanOutputSchema = z
  .object({
    blockedProposals: z.array(DailyRedeploymentBlockedProposalSchema),
    bottomVerdict: DailyRedeploymentBottomVerdictSchema.nullable(),
    buckets: z.array(DailyRedeploymentBucketOutputSchema),
    cashReservePct: z.number().finite(),
    currentAtRiskPct: z.number().finite(),
    generatedAt: z.iso.datetime(),
    marketNotes: z.array(DailyRedeploymentMarketNoteSchema),
    nlvReferenceUsd: z.number().finite().positive().nullable(),
    nlvSource: DailyRedeploymentNlvSourceSchema,
    phases: z.array(DailyRedeploymentPhaseSchema),
    planDate: CalendarDateSchema,
    positions: z.array(DailyRedeploymentPositionOutputSchema),
    regimeSummary: z.enum(REGIME_SUMMARY_STATES),
    reportUrls: z
      .object({
        htmlUrl: z.string().nullable(),
        pdfFilename: z.string().nullable(),
      })
      .strict(),
    sourceMetadata: z
      .object({
        generatorVersion: z.string(),
        optionChainAsOf: z.string(),
        planId: z.string(),
        planVersion: z.number().int().nonnegative(),
        regimeAsOf: z.string(),
        scheduledSlot: z.string(),
      })
      .strict(),
    summaryHeadline: z.string(),
    targetAtRiskPct: z.number().finite(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export const DailyRedeploymentPlanSummarySchema = z
  .object({
    approvedCount: z.number().int().nonnegative(),
    autoEligibleCount: z.number().int().nonnegative(),
    generatedAt: z.iso.datetime(),
    passedGateCount: z.number().int().nonnegative(),
    planDate: CalendarDateSchema,
    positionCount: z.number().int().nonnegative(),
    regimeSummary: z.enum(REGIME_SUMMARY_STATES),
    targetAtRiskPct: z.number().finite(),
  })
  .strict();

export const DailyRedeploymentLatestInputSchema = z
  .object({
    planDate: CalendarDateSchema.optional(),
  })
  .strict();

export const DailyRedeploymentLatestOutputSchema = z
  .object({
    liveExecutionEnabled: z.literal(false),
    plan: DailyRedeploymentPlanOutputSchema.nullable(),
    proposalOnly: z.literal(true),
    recentDates: z.array(DailyRedeploymentPlanSummarySchema),
    viewerReadOnly: z.boolean(),
  })
  .strict();

export const DailyRedeploymentSetPreferenceInputSchema = z
  .object({
    note: storableString(0, DAILY_REDEPLOYMENT_NOTE_MAX_LENGTH)
      .nullable()
      .optional(),
    planDate: CalendarDateSchema,
    positionKey: z.string().regex(DAILY_REDEPLOYMENT_POSITION_KEY_PATTERN),
    preference: DailyRedeploymentPreferenceSchema,
  })
  .strict();

export const DailyRedeploymentSetPreferenceOutputSchema = z
  .object({
    liveExecutionEnabled: z.literal(false),
    position: DailyRedeploymentPositionOutputSchema,
    proposalOnly: z.literal(true),
  })
  .strict();

export const DAILY_REDEPLOYMENT_ERRORS = {
  BAD_REQUEST: { message: "Invalid redeployment request", status: 400 },
  FORBIDDEN: { message: "Operator access required", status: 403 },
  NOT_FOUND: { message: "Redeployment position not found", status: 404 },
  STORAGE_ERROR: {
    message: "Daily redeployment storage is not configured",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const dailyRedeployment = oc.errors(DAILY_REDEPLOYMENT_ERRORS);

const latest = dailyRedeployment
  .route({
    method: "GET",
    operationId: "dailyRedeployment.latest",
    path: "/daily-redeployment/latest",
    summary:
      "Read the latest (or requested date) daily midnight redeployment plan and operator preferences (proposal only)",
    tags: ["Daily redeployment"],
  })
  .input(DailyRedeploymentLatestInputSchema)
  .output(DailyRedeploymentLatestOutputSchema);

const holdingsOverlap = dailyRedeployment
  .route({
    method: "GET",
    operationId: "dailyRedeployment.holdingsOverlap",
    path: "/daily-redeployment/holdings-overlap",
    summary:
      "Read, for each idea of a stored plan, the highest one-year daily-return correlation with a held name and the beta to SPY (read-only information, never a gate)",
    tags: ["Daily redeployment"],
  })
  .input(DailyRedeploymentHoldingsOverlapInputSchema)
  .output(DailyRedeploymentHoldingsOverlapOutputSchema);

const ingest = dailyRedeployment
  .route({
    method: "POST",
    operationId: "dailyRedeployment.ingest",
    path: "/daily-redeployment/ingest",
    summary:
      "Ingest a daily midnight redeployment plan snapshot after server-side safety-gate verification",
    tags: ["Daily redeployment"],
  })
  .input(DailyRedeploymentIngestInputSchema)
  .output(DailyRedeploymentIngestOutputSchema);

const setPreference = dailyRedeployment
  .route({
    method: "POST",
    operationId: "dailyRedeployment.setPreference",
    path: "/daily-redeployment/preference",
    summary:
      "Record proposal-only operator preference (Approve proposal, Auto-rebalance eligible, Skip, or Pending); never places orders or arms trading",
    tags: ["Daily redeployment"],
  })
  .input(DailyRedeploymentSetPreferenceInputSchema)
  .output(DailyRedeploymentSetPreferenceOutputSchema);

export const dailyRedeploymentContract = {
  holdingsOverlap,
  ingest,
  latest,
  setPreference,
};

export type DailyRedeploymentGateVerdict = z.infer<
  typeof DailyRedeploymentGateVerdictSchema
>;
export type DailyRedeploymentIngestInput = z.infer<
  typeof DailyRedeploymentIngestInputSchema
>;
export type DailyRedeploymentIngestOutput = z.infer<
  typeof DailyRedeploymentIngestOutputSchema
>;
export type DailyRedeploymentLatestOutput = z.infer<
  typeof DailyRedeploymentLatestOutputSchema
>;
export type DailyRedeploymentPlanOutput = z.infer<
  typeof DailyRedeploymentPlanOutputSchema
>;
export type DailyRedeploymentPositionOutput = z.infer<
  typeof DailyRedeploymentPositionOutputSchema
>;
export type DailyRedeploymentSetPreferenceInput = z.infer<
  typeof DailyRedeploymentSetPreferenceInputSchema
>;
export type DailyRedeploymentSetPreferenceOutput = z.infer<
  typeof DailyRedeploymentSetPreferenceOutputSchema
>;
