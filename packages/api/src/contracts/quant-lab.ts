import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  ResearchPaperStageSchema,
  ResearchPaperVerdictSchema,
} from "./agent-ops.ts";
import { StrategyStatusSchema } from "./strategy-library.ts";

// Quant Lab read side (P2b): frozen strategy specs from SSRN papers, each with its paper, strategy
// and newest backtest, plus recent SSRN captures. Read-only and operator-only. Records are written by
// the local recorder (`bun run vertex:quantlab:record`), never through oRPC. Research only: a
// verdict does not authorize a trade.

export const QUANT_LAB_STUDIES_MAX = 50;
export const QUANT_LAB_CAPTURES_MAX = 20;
export const QUANT_LAB_PAPER_CLAIMS_MAX = 50;
const QUANT_LAB_JSON_KEYS_MAX = 40;
const QUANT_LAB_JSON_ITEMS_MAX = 100;
const QUANT_LAB_JSON_TEXT_MAX = 4000;

export const QUANT_LAB_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid Quant Lab parameters", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  STORAGE_ERROR: {
    message:
      "Quant Lab storage: database request failed; no record was read; retry",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

// Stored JSON (paper_claims, our_reading) is bounded to two levels: an object whose values are
// scalars, arrays of scalars or flat objects of scalars. Deeper or larger values fail validation.
const JsonKeySchema = z.string().min(1).max(64);
const JsonScalarSchema = z.union([
  z.string().max(QUANT_LAB_JSON_TEXT_MAX),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const boundedKeys = <T extends z.ZodType<Record<string, unknown>>>(schema: T) =>
  schema.refine(
    (value) => Object.keys(value).length <= QUANT_LAB_JSON_KEYS_MAX,
    { message: `At most ${QUANT_LAB_JSON_KEYS_MAX} keys` }
  );
const JsonValueSchema = z.union([
  JsonScalarSchema,
  z.array(JsonScalarSchema).max(QUANT_LAB_JSON_ITEMS_MAX),
  boundedKeys(z.record(JsonKeySchema, JsonScalarSchema)),
]);
export const QuantLabJsonObjectSchema = boundedKeys(
  z.record(JsonKeySchema, JsonValueSchema)
);
export type QuantLabJsonObject = z.infer<typeof QuantLabJsonObjectSchema>;

export const QuantLabStudyPaperSchema = z.object({
  id: z.string().min(1),
  // DOI for SSRN papers (10.2139/ssrn.<id>).
  identifier: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  stage: ResearchPaperStageSchema,
  title: z.string(),
  verdict: ResearchPaperVerdictSchema,
});

export const QuantLabStudyStrategySchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  status: StrategyStatusSchema,
});

export const QuantLabStudyBacktestSchema = z.object({
  createdAt: z.date(),
  id: z.string().min(1),
  instruments: z.string(),
  maxDrawdown: z.number().nullable(),
  metrics: z.record(z.string(), z.union([z.number(), z.string()])),
  // One line per preregistered criterion (PASS/FAIL) plus provenance lines.
  notes: z.string().nullable(),
  periodEnd: z.string(),
  periodStart: z.string(),
});

export const QuantLabStudySchema = z.object({
  backtest: QuantLabStudyBacktestSchema.nullable(),
  createdAt: z.date(),
  hypothesis: z.string(),
  id: z.string().min(1),
  name: z.string(),
  // Our interpretation, gaps, assumptions and deviations.
  ourReading: QuantLabJsonObjectSchema,
  paper: QuantLabStudyPaperSchema.nullable(),
  // Verbatim quotes from the paper, usually { quote, locator }.
  paperClaims: z
    .array(QuantLabJsonObjectSchema)
    .max(QUANT_LAB_PAPER_CLAIMS_MAX),
  specKey: z.string().min(1),
  specSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  strategy: QuantLabStudyStrategySchema.nullable(),
});
export type QuantLabStudy = z.infer<typeof QuantLabStudySchema>;

export const QuantLabCaptureSchema = z.object({
  capturedAt: z.date(),
  doi: z.string(),
  id: z.string().min(1),
  // "retained" or "metadata_only:<reason>".
  pdfStatus: z.string(),
  ssrnId: z.string(),
  title: z.string(),
  topic: z.string(),
  url: z.string(),
  version: z.string(),
});
export type QuantLabCapture = z.infer<typeof QuantLabCaptureSchema>;

export const QuantLabListInputSchema = z.object({}).strict();
export const QuantLabListOutputSchema = z.object({
  captures: z.array(QuantLabCaptureSchema).max(QUANT_LAB_CAPTURES_MAX),
  studies: z.array(QuantLabStudySchema).max(QUANT_LAB_STUDIES_MAX),
});
export type QuantLabListOutput = z.infer<typeof QuantLabListOutputSchema>;

const list = oc
  .errors(QUANT_LAB_API_ERRORS)
  .route({
    method: "GET",
    operationId: "quantLab.list",
    path: "/quant-lab",
    summary:
      "List Quant Lab studies (spec, paper, strategy, newest backtest) and recent SSRN captures",
    tags: ["Quant Lab"],
  })
  .input(QuantLabListInputSchema)
  .output(QuantLabListOutputSchema);

export const QUANT_ROADMAP_MIN_SLEEVES = 2;
export const QUANT_ROADMAP_MAX_SLEEVES = 6;
export const QUANT_ROADMAP_MIN_OBSERVATIONS = 12;
export const QUANT_ROADMAP_MAX_OBSERVATIONS = 600;
export const QUANT_ROADMAP_MAX_SIMULATIONS = 20_000;

export const QuantRoadmapSleeveInputSchema = z
  .object({
    name: z.string().trim().min(1).max(48),
    returns: z
      .array(z.number().finite().min(-0.95).max(5))
      .min(QUANT_ROADMAP_MIN_OBSERVATIONS)
      .max(QUANT_ROADMAP_MAX_OBSERVATIONS),
  })
  .strict();

export const QuantRoadmapRiskReportInputSchema = z
  .object({
    confidence: z.number().finite().min(0.8).max(0.995).default(0.95),
    horizonPeriods: z.number().int().min(1).max(60).default(12),
    maxWeight: z.number().finite().min(0.2).max(1).default(0.5),
    periodsPerYear: z.number().int().min(1).max(365).default(12),
    riskFreeAnnual: z.number().finite().min(-0.1).max(0.5).default(0.04),
    seed: z.number().int().min(1).max(2_147_483_646).default(19),
    simulations: z
      .number()
      .int()
      .min(100)
      .max(QUANT_ROADMAP_MAX_SIMULATIONS)
      .default(2000),
    sleeves: z
      .array(QuantRoadmapSleeveInputSchema)
      .min(QUANT_ROADMAP_MIN_SLEEVES)
      .max(QUANT_ROADMAP_MAX_SLEEVES),
    tailDf: z.number().finite().min(2.5).max(100).default(5),
  })
  .strict();
export type QuantRoadmapRiskReportInput = z.infer<
  typeof QuantRoadmapRiskReportInputSchema
>;

export const QuantRoadmapSleeveSummarySchema = z.object({
  annualCagr: z.number().finite(),
  annualMean: z.number().finite(),
  annualVolatility: z.number().finite(),
  betaToFirst: z.number().finite(),
  ci95High: z.number().finite(),
  ci95Low: z.number().finite(),
  excessKurtosis: z.number().finite(),
  marginOfError95: z.number().finite(),
  name: z.string(),
  pValue: z.number().finite(),
  sharpe: z.number().finite(),
  skewness: z.number().finite(),
  tStatistic: z.number().finite(),
  volatilityDrag: z.number().finite(),
});

export const QuantRoadmapMixSchema = z.object({
  annualReturn: z.number().finite(),
  annualVolatility: z.number().finite(),
  betaToFirst: z.number().finite(),
  sharpe: z.number().finite(),
  weights: z.array(z.number().finite()),
});

export const QuantRoadmapFrontierPointSchema = z.object({
  annualReturn: z.number().finite(),
  annualVolatility: z.number().finite(),
  sharpe: z.number().finite(),
  weights: z.array(z.number().finite()),
});

export const QuantRoadmapFanStepSchema = z.object({
  p5: z.number().finite(),
  p25: z.number().finite(),
  p50: z.number().finite(),
  p75: z.number().finite(),
  p95: z.number().finite(),
  step: z.number().int().min(0),
});

export const QuantRoadmapMonteCarloSchema = z.object({
  confidence: z.number().finite(),
  fanSteps: z.array(QuantRoadmapFanStepSchema),
  horizonPeriods: z.number().int().positive(),
  lossProbability: z.number().finite(),
  meanMultiple: z.number().finite(),
  medianMultiple: z.number().finite(),
  normalEs: z.number().finite(),
  normalVar: z.number().finite(),
  p5Multiple: z.number().finite(),
  p25Multiple: z.number().finite(),
  p75Multiple: z.number().finite(),
  p95Multiple: z.number().finite(),
  simulations: z.number().int().positive(),
  studentTEs: z.number().finite(),
  studentTVar: z.number().finite(),
  tailDf: z.number().finite(),
});

export const QuantRoadmapRiskReportOutputSchema = z.object({
  correlationMatrix: z.array(z.array(z.number().finite())),
  definedRiskNotice: z.string(),
  equalWeight: QuantRoadmapMixSchema,
  frontier: z.array(QuantRoadmapFrontierPointSchema),
  maxSharpe: QuantRoadmapMixSchema,
  minVariance: QuantRoadmapMixSchema,
  monteCarlo: QuantRoadmapMonteCarloSchema,
  observations: z.number().int().positive(),
  periodsPerYear: z.number().int().positive(),
  researchOnly: z.literal(true),
  sleeves: z.array(QuantRoadmapSleeveSummarySchema),
});
export type QuantRoadmapRiskReportOutput = z.infer<
  typeof QuantRoadmapRiskReportOutputSchema
>;

const roadmapRiskReport = oc
  .errors(QUANT_LAB_API_ERRORS)
  .route({
    method: "POST",
    operationId: "quantLab.roadmapRiskReport",
    path: "/quant-lab/roadmap-risk-report",
    summary:
      "Compute a multi-sleeve constrained Markowitz frontier, return error bars, and fat-tail Student-t Monte Carlo risk report (research only)",
    tags: ["Quant Lab"],
  })
  .input(QuantRoadmapRiskReportInputSchema)
  .output(QuantRoadmapRiskReportOutputSchema);

export const quantLabContract = { list, roadmapRiskReport };
