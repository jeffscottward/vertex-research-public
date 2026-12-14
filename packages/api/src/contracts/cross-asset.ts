import { oc } from "@orpc/contract";
import { z } from "zod";

import { CalendarDateSchema } from "./calendar-date.ts";

// crossAsset.get: six read-only @figuringoutmoney cross-asset readouts (#7 #9 #10 #11 #12 #13)
// computed from stored daily series (design docs/vertex-rebuild/designs/fom-cross-asset-series).
// Research context only: nothing here creates, sizes, arms or routes an order.

export const CROSS_ASSET_GRADE_LABELS = [
  "not supported",
  "weak",
  "not graded",
] as const;
export type CrossAssetGradeLabel = (typeof CROSS_ASSET_GRADE_LABELS)[number];

export const CROSS_ASSET_RESEARCH_ONLY_NOTE =
  "Research context only. Not a trade signal.";

const isoDate = CalendarDateSchema;
const finite = z.number();
const nullableFinite = finite.nullable();
const reason = z.string().min(1).max(200);

const CrossAssetInputSchema = z
  .object({ id: z.string().min(1).max(20), lastDate: isoDate.nullable() })
  .strict();

const common = {
  grade: z.enum(CROSS_ASSET_GRADE_LABELS),
  inputs: z.array(CrossAssetInputSchema).min(1).max(21),
  reason: reason.nullable(),
  stale: z.boolean(),
  status: z.enum(["ok", "insufficient_data"]),
};

export const CrossAssetBtcGoldSchema = z
  .object({
    ...common,
    cross: z.enum(["up", "down"]).nullable(),
    lastDownCross: z
      .object({ btcLow: finite, lowBroken: z.boolean(), week: isoDate })
      .strict()
      .nullable(),
    previousRoc4: nullableFinite,
    ratio: nullableFinite,
    roc4: nullableFinite,
    side: z.enum(["above", "below"]).nullable(),
    week: isoDate.nullable(),
  })
  .strict();

export const CrossAssetSpxHgxSchema = z
  .object({
    ...common,
    correlation: nullableFinite,
    previousCorrelation: nullableFinite,
    week: isoDate.nullable(),
    weeksBelowZero: z.number().int().min(0).max(52).nullable(),
  })
  .strict();

export const CrossAssetHgxPeakSchema = z
  .object({
    ...common,
    hgxChangePct: nullableFinite,
    peakClose: nullableFinite,
    peakDate: isoDate.nullable(),
    spxChangePct: nullableFinite,
    tradingDaysSincePeak: z.number().int().min(0).nullable(),
  })
  .strict();

export const CrossAssetUsoScanRowSchema = z
  .object({
    correlation: nullableFinite,
    flagged: z.boolean(),
    id: z.string().min(1).max(20),
  })
  .strict();

export const CrossAssetUsoScanSchema = z
  .object({
    ...common,
    date: isoDate.nullable(),
    flaggedCount: z.number().int().min(0).nullable(),
    rows: z.array(CrossAssetUsoScanRowSchema).max(20),
  })
  .strict();

export const CrossAssetKwebDxySchema = z
  .object({
    ...common,
    correlation20: nullableFinite,
    correlation60: nullableFinite,
    date: isoDate.nullable(),
    dxyChange20Pct: nullableFinite,
    dxyDown: z.boolean().nullable(),
    dxyStretched: z.boolean().nullable(),
    kwebBullishReversal: z.boolean().nullable(),
    kwebNewLow: z.boolean().nullable(),
    setup: z.boolean().nullable(),
  })
  .strict();

export const CrossAssetSpxDbcSchema = z
  .object({
    ...common,
    change52wPct: nullableFinite,
    distancePct: nullableFinite,
    ratio: nullableFinite,
    side: z.enum(["above", "below"]).nullable(),
    trend: nullableFinite,
    week: isoDate.nullable(),
  })
  .strict();

export const CrossAssetOutputSchema = z
  .object({
    asOf: isoDate,
    btcGold: CrossAssetBtcGoldSchema,
    hgxPeak: CrossAssetHgxPeakSchema,
    kwebDxy: CrossAssetKwebDxySchema,
    researchOnlyNote: z.literal(CROSS_ASSET_RESEARCH_ONLY_NOTE),
    spxDbc: CrossAssetSpxDbcSchema,
    spxHgx: CrossAssetSpxHgxSchema,
    usoScan: CrossAssetUsoScanSchema,
  })
  .strict();

export type CrossAssetOutput = z.infer<typeof CrossAssetOutputSchema>;
export type CrossAssetBtcGold = z.infer<typeof CrossAssetBtcGoldSchema>;
export type CrossAssetSpxHgx = z.infer<typeof CrossAssetSpxHgxSchema>;
export type CrossAssetHgxPeak = z.infer<typeof CrossAssetHgxPeakSchema>;
export type CrossAssetUsoScan = z.infer<typeof CrossAssetUsoScanSchema>;
export type CrossAssetUsoScanRow = z.infer<typeof CrossAssetUsoScanRowSchema>;
export type CrossAssetKwebDxy = z.infer<typeof CrossAssetKwebDxySchema>;
export type CrossAssetSpxDbc = z.infer<typeof CrossAssetSpxDbcSchema>;
export type CrossAssetInput = z.infer<typeof CrossAssetInputSchema>;

export const CROSS_ASSET_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const get = oc
  .errors(CROSS_ASSET_API_ERRORS)
  .route({
    method: "GET",
    operationId: "crossAsset.get",
    path: "/cross-asset",
    summary:
      "Read-only cross-asset readouts: BTC/gold ROC(4), SPX/HGX correlation, HGX peak divergence, USO correlation scan, KWEB/DXY, SPX/DBC trend",
    tags: ["Market context"],
  })
  .input(z.object({}).strict())
  .output(CrossAssetOutputSchema);

export const crossAssetContract = { get };
