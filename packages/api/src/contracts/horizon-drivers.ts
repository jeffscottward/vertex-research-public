import {
  HORIZON_ALIGNMENT_STATUSES,
  HORIZON_INFERENCE_CONFIDENCES,
  HORIZON_MISMATCH_SEVERITIES,
  HORIZON_OPTION_STRUCTURES,
  OPTION_DTE_ALIGNMENT_STATUSES,
  OPTION_HORIZON_BUCKETS,
  PRICE_DRIVER_IDS,
} from "@darkfactory/shared/horizon-drivers";
import { z } from "zod";

// Zod contract schemas for Time-Horizon Price Driver alignment metadata across
// Vertex Research strategies, Strategy DSL validation, research lenses, pick-list proposals,
// and the research screen. Read-only research metadata: no order, arming or risk-cap authority.

const PriceDriverIdSchema = z.enum(PRICE_DRIVER_IDS);
const OptionHorizonBucketSchema = z.enum(OPTION_HORIZON_BUCKETS);
const HorizonOptionStructureSchema = z.enum(HORIZON_OPTION_STRUCTURES);
const HorizonMismatchSeveritySchema = z.enum(HORIZON_MISMATCH_SEVERITIES);
const HorizonAlignmentStatusSchema = z.enum(HORIZON_ALIGNMENT_STATUSES);
const OptionDteAlignmentStatusSchema = z.enum(OPTION_DTE_ALIGNMENT_STATUSES);
const HorizonInferenceConfidenceSchema = z.enum(HORIZON_INFERENCE_CONFIDENCES);

const HorizonMismatchWarningSchema = z.object({
  code: z.enum([
    "dte-invalid",
    "dte-near-loser-cut",
    "dte-outside-optimal-band",
    "dte-horizon-mismatch",
    "signal-horizon-mismatch",
  ]),
  driver: PriceDriverIdSchema.optional(),
  message: z.string(),
  severity: HorizonMismatchSeveritySchema,
});

const OptionDteAlignmentSchema = z.object({
  dte: z.number(),
  dteBucket: OptionHorizonBucketSchema.nullable(),
  expectedHorizon: OptionHorizonBucketSchema,
  recommendedMaxDte: z.number().int().positive(),
  recommendedMinDte: z.number().int().positive(),
  recommendedTargetDte: z.number().int().positive(),
  status: OptionDteAlignmentStatusSchema,
  warning: HorizonMismatchWarningSchema.nullable(),
});

export const HorizonAlignmentSummarySchema = z.object({
  alignmentRatio: z.number().min(0).max(1),
  confidence: HorizonInferenceConfidenceSchema,
  detectedDrivers: z.array(PriceDriverIdSchema).readonly(),
  dteAlignment: OptionDteAlignmentSchema.nullable(),
  horizon: OptionHorizonBucketSchema,
  isLeaps: z.boolean(),
  mismatches: z.array(HorizonMismatchWarningSchema).readonly(),
  note: z.string().nullable(),
  preferredStructures: z.array(HorizonOptionStructureSchema).readonly(),
  primaryDrivers: z.array(PriceDriverIdSchema).readonly(),
  recommendedDte: z.object({
    max: z.number().int().positive(),
    min: z.number().int().positive(),
    target: z.number().int().positive(),
  }),
  status: HorizonAlignmentStatusSchema,
  timingDrivers: z.array(PriceDriverIdSchema).readonly(),
  weightedScore: z.number().min(0).max(1).nullable(),
});
