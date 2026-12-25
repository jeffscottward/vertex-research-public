import { z } from "zod";

// Free EDGAR & Fed research catalyst contracts (card vertex-quants-md-free-edgar-fed-catalysts).
// Research context only; nothing here opens share positions or places orders.

export const OPENBB_FOMC_DOT_VARIABLES = [
  "fed_funds_rate",
  "real_gdp",
  "unemployment_rate",
  "pce_inflation",
  "core_pce_inflation",
] as const;

export const OPENBB_SEC_FORENSIC_FORMS = ["10-K", "10-Q"] as const;

export const OPENBB_SEC_FORENSIC_SECTIONS = [
  "risk_factors",
  "mda",
  "auditor_controls",
] as const;

export const OPENBB_SEC_CATALYST_KINDS = [
  "ipo_lockup_expiry",
  "shelf_registration",
  "atm_offering",
  "secondary_offering",
  "resale_registration",
] as const;

export const OPENBB_SEC_CATALYST_FORMS = [
  "S-1",
  "S-1/A",
  "F-1",
  "424B4",
  "S-3",
  "S-3ASR",
  "S-3/A",
  "F-3",
  "424B5",
] as const;

export const OPENBB_LOCKUP_BASES = [
  "explicit_prospectus",
  "assumed_180d",
] as const;

export const OPENBB_CATALYST_DEFAULT_LIMIT = 100;
export const OPENBB_CATALYST_MAX_LIMIT = 500;

export const OPENBB_NO_SHARES_RESEARCH_NOTE =
  "Research context only; Vertex does not open share positions or place orders from catalyst or squeeze scores.";

const PG_INT4_MAX = 2_147_483_647;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
    );
  }, "Expected a real YYYY-MM-DD calendar date");

const finite = z.number().refine(Number.isFinite, "Expected a finite number");
const nonNegInt4 = z.number().int().min(0).max(PG_INT4_MAX);
const posInt4 = z.number().int().min(1).max(PG_INT4_MAX);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/u);
const httpsUrl = z
  .string()
  .regex(/^https:\/\/[\x21-\x7e]{1,492}$/u)
  .max(500);
const symbol = z.string().regex(/^[A-Z0-9.^=-]{1,16}$/u);
const inputSymbol = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  symbol
);
const cik = z.string().regex(/^[0-9]{1,10}$/u);
const accession = z.string().regex(/^\d{10}-\d{2}-\d{6}$/u);
const dotHorizon = z.string().regex(/^(?:[0-9]{4}|longer_run)$/u);
const utf16Safe = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes("\0"), "NUL bytes are not allowed");
const trimmedLabel = (max: number) => utf16Safe(max).trim().min(1);

// ── Ingest row schemas ──────────────────────────────────────────────────────

export const OpenbbFomcStatementRowSchema = z
  .strictObject({
    bodySha256: sha256,
    bodyText: trimmedLabel(32_000),
    meetingDate: isoDate,
    source: z.literal("federal_reserve"),
    sourceUrl: httpsUrl,
    targetRateHigh: finite.min(0).max(30).nullable(),
    targetRateLow: finite.min(0).max(30).nullable(),
    title: trimmedLabel(300),
    wordCount: posInt4,
  })
  .refine(
    (row) => (row.targetRateLow === null) === (row.targetRateHigh === null),
    "targetRateLow and targetRateHigh must both be set or both null"
  )
  .refine(
    (row) =>
      row.targetRateLow === null ||
      row.targetRateHigh === null ||
      row.targetRateHigh >= row.targetRateLow,
    "targetRateHigh must be >= targetRateLow"
  );

export const OpenbbFomcDotPlotRowSchema = z
  .strictObject({
    horizon: dotHorizon,
    median: finite,
    meetingDate: isoDate,
    rangeHigh: finite.nullable(),
    rangeLow: finite.nullable(),
    source: z.literal("federal_reserve"),
    sourceUrl: httpsUrl,
    variable: z.enum(OPENBB_FOMC_DOT_VARIABLES),
  })
  .refine(
    (row) =>
      row.rangeLow === null ||
      row.rangeHigh === null ||
      row.rangeLow <= row.rangeHigh,
    "rangeLow must be <= rangeHigh"
  );

export const OpenbbSecForensicSectionRowSchema = z.strictObject({
  accessionNumber: accession,
  auditorChangeHits: nonNegInt4,
  cik,
  excerpt: utf16Safe(400_000),
  filedOn: isoDate,
  formType: z.enum(OPENBB_SEC_FORENSIC_FORMS),
  goingConcernHits: nonNegInt4,
  liquidityStressHits: nonNegInt4,
  materialWeaknessHits: nonNegInt4,
  offBalanceSheetHits: nonNegInt4,
  relatedPartyHits: nonNegInt4,
  reportDate: isoDate.nullable(),
  restatementHits: nonNegInt4,
  secInquiryHits: nonNegInt4,
  sectionKey: z.enum(OPENBB_SEC_FORENSIC_SECTIONS),
  sectionSha256: sha256,
  source: z.literal("sec_edgar"),
  sourceUrl: httpsUrl,
  symbol,
  wordCount: nonNegInt4,
});

export const OpenbbSecEquityCatalystRowSchema = z
  .strictObject({
    accessionNumber: accession,
    catalystKind: z.enum(OPENBB_SEC_CATALYST_KINDS),
    cik,
    companyName: trimmedLabel(240),
    eventDate: isoDate.nullable(),
    filedOn: isoDate,
    formType: z.enum(OPENBB_SEC_CATALYST_FORMS),
    lockupBasis: z.enum(OPENBB_LOCKUP_BASES).nullable(),
    lockupDays: z.number().int().min(1).max(1825).nullable(),
    offeringAmountUsd: finite.positive().nullable(),
    sharesOffered: finite.positive().nullable(),
    source: z.literal("sec_edgar"),
    sourceUrl: httpsUrl,
    summary: trimmedLabel(500).nullable(),
    symbol: symbol.nullable(),
  })
  .refine(
    (row) => (row.lockupDays === null) === (row.lockupBasis === null),
    "lockupDays and lockupBasis must both be set or both null"
  );

// ── 1. FOMC Statement Diff & SEP Dot-Plot Shift ────────────────────────────

export const OpenbbFomcDiffInputSchema = z.object({
  compareMeetingDate: isoDate.optional(),
  meetingDate: isoDate.optional(),
});

export const OpenbbFomcRateRangeSchema = z.object({
  high: finite,
  low: finite,
});

export const OpenbbFomcStatementDiffSchema = z.object({
  /** All added sentences; `addedSentences` lists the first 25. */
  addedCount: z.number().int().min(0),
  addedSentences: z.array(z.string()),
  currentMeetingDate: isoDate,
  currentSourceUrl: httpsUrl,
  currentTitle: z.string(),
  currentWordCount: z.number().int().min(0),
  dovishHitsDelta: z.number().int(),
  hawkishHitsDelta: z.number().int(),
  previousMeetingDate: isoDate.nullable(),
  previousSourceUrl: httpsUrl.nullable(),
  previousTitle: z.string().nullable(),
  previousWordCount: z.number().int().min(0).nullable(),
  removedCount: z.number().int().min(0),
  removedSentences: z.array(z.string()),
  targetRateChangeBps: finite.nullable(),
  targetRateCurrent: OpenbbFomcRateRangeSchema.nullable(),
  targetRatePrevious: OpenbbFomcRateRangeSchema.nullable(),
  toneScoreDelta: z.number().int(),
  /** Null without an earlier statement to compare. */
  toneShift: z.enum(["hawkish", "dovish", "neutral"]).nullable(),
  unchangedCount: z.number().int().min(0),
  wordCountDelta: z.number().int().nullable(),
});

export const OpenbbFomcDotShiftItemSchema = z.object({
  currentMedian: finite,
  currentRangeHigh: finite.nullable(),
  currentRangeLow: finite.nullable(),
  deltaBps: finite.nullable(),
  horizon: dotHorizon,
  previousMedian: finite.nullable(),
  variable: z.enum(OPENBB_FOMC_DOT_VARIABLES),
});

export const OpenbbFomcDotPlotShiftSchema = z.object({
  avgFedFundsShiftBps: finite.nullable(),
  currentMeetingDate: isoDate,
  currentSourceUrl: httpsUrl,
  previousMeetingDate: isoDate.nullable(),
  previousSourceUrl: httpsUrl.nullable(),
  shifts: z.array(OpenbbFomcDotShiftItemSchema),
  stance: z.enum([
    "hawkish_shift",
    "dovish_shift",
    "unchanged",
    "insufficient_data",
  ]),
});

export const OpenbbFomcDiffOutputSchema = z.object({
  availableMeetings: z.array(isoDate),
  dotPlotShift: OpenbbFomcDotPlotShiftSchema.nullable(),
  note: z.string(),
  researchOnly: z.literal(true),
  statementDiff: OpenbbFomcStatementDiffSchema.nullable(),
});

// ── 2. SEC 10-K / 10-Q Forensic Red-Flag Diff ──────────────────────────────

export const OpenbbSecForensicDiffInputSchema = z.object({
  formType: z.enum(OPENBB_SEC_FORENSIC_FORMS).optional(),
  symbol: inputSymbol,
});

export const OpenbbForensicFilingRefSchema = z.object({
  accessionNumber: accession,
  filedOn: isoDate,
  formType: z.enum(OPENBB_SEC_FORENSIC_FORMS),
  reportDate: isoDate.nullable(),
  sourceUrl: httpsUrl,
});

export const OpenbbForensicRedFlagDeltaSchema = z.object({
  category: z.enum([
    "going_concern",
    "material_weakness",
    "restatement",
    "auditor_change",
    "sec_inquiry",
    "liquidity_stress",
    "related_party",
    "off_balance_sheet",
  ]),
  currentHits: z.number().int().min(0),
  delta: z.number().int(),
  previousHits: z.number().int().min(0),
});

export const OpenbbForensicSectionDiffSchema = z.object({
  /** All added sentences; `addedSentences` lists the first 25. */
  addedCount: z.number().int().min(0),
  addedSentences: z.array(z.string()),
  contentChanged: z.boolean(),
  currentWordCount: z.number().int().min(0),
  previousWordCount: z.number().int().min(0).nullable(),
  redFlagDeltas: z.array(OpenbbForensicRedFlagDeltaSchema),
  removedCount: z.number().int().min(0),
  removedSentences: z.array(z.string()),
  sectionKey: z.enum(OPENBB_SEC_FORENSIC_SECTIONS),
  wordCountDelta: z.number().int().nullable(),
  wordGrowthPct: finite.nullable(),
});

export const OpenbbForensicQuantChecksSchema = z.object({
  accrualsFlag: z.boolean(),
  accrualsRatio: finite.nullable(),
  cashToDebtRatio: finite.nullable(),
  netIncome: finite.nullable(),
  operatingCashFlow: finite.nullable(),
  periodEnd: isoDate.nullable(),
  shareDilutionYoYPct: finite.nullable(),
  totalAssets: finite.nullable(),
});

export const OpenbbForensicRedFlagItemSchema = z.object({
  code: z.string(),
  detail: z.string(),
  severity: z.enum(["info", "warning", "high"]),
});

export const OpenbbSecForensicDiffOutputSchema = z.object({
  currentFiling: OpenbbForensicFilingRefSchema.nullable(),
  forensicRiskScore: z.number().int().min(0).max(100),
  formTypeFilter: z.enum(OPENBB_SEC_FORENSIC_FORMS).nullable(),
  /** Sections of the current filing that the collector could not read; they are not "clean". */
  missingSections: z.array(z.enum(OPENBB_SEC_FORENSIC_SECTIONS)),
  note: z.string(),
  previousFiling: OpenbbForensicFilingRefSchema.nullable(),
  quantitativeChecks: OpenbbForensicQuantChecksSchema,
  redFlags: z.array(OpenbbForensicRedFlagItemSchema),
  researchOnly: z.literal(true),
  sectionDiffs: z.array(OpenbbForensicSectionDiffSchema),
  severity: z.enum([
    "low",
    "moderate",
    "elevated",
    "high",
    "insufficient_data",
  ]),
  symbol,
});

// ── 3. IPO Lockup & Secondary Offering Calendar ────────────────────────────

const catalystKindsInput = z.preprocess((value) => {
  if (typeof value === "string") {
    const parts = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    return parts.length > 0 ? parts : undefined;
  }
  return value;
}, z
  .array(z.enum(OPENBB_SEC_CATALYST_KINDS))
  .min(1)
  .max(OPENBB_SEC_CATALYST_KINDS.length)
  .optional());

export const OpenbbIpoLockupCalendarInputSchema = z.object({
  fromDate: isoDate.optional(),
  kinds: catalystKindsInput,
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(OPENBB_CATALYST_MAX_LIMIT)
    .default(OPENBB_CATALYST_DEFAULT_LIMIT),
  symbol: inputSymbol.optional(),
  toDate: isoDate.optional(),
});

export const OPENBB_CATALYST_URGENCIES = [
  "imminent_7d",
  "upcoming_30d",
  "upcoming_90d",
  "beyond_90d",
  "passed",
  "undated",
] as const;

export const OpenbbIpoLockupCalendarItemSchema = z.object({
  accessionNumber: accession,
  catalystKind: z.enum(OPENBB_SEC_CATALYST_KINDS),
  cik,
  companyName: z.string(),
  daysUntilEvent: z.number().int().nullable(),
  eventDate: isoDate.nullable(),
  filedOn: isoDate,
  formType: z.enum(OPENBB_SEC_CATALYST_FORMS),
  lockupBasis: z.enum(OPENBB_LOCKUP_BASES).nullable(),
  lockupDays: z.number().int().nullable(),
  offeringAmountUsd: finite.nullable(),
  sharesOffered: finite.nullable(),
  sourceUrl: httpsUrl,
  summary: z.string().nullable(),
  symbol: symbol.nullable(),
  urgency: z.enum(OPENBB_CATALYST_URGENCIES),
});

export const OpenbbIpoLockupCalendarOutputSchema = z.object({
  asOfDate: isoDate,
  countsByKind: z.object({
    atm_offering: z.number().int().min(0),
    ipo_lockup_expiry: z.number().int().min(0),
    resale_registration: z.number().int().min(0),
    secondary_offering: z.number().int().min(0),
    shelf_registration: z.number().int().min(0),
  }),
  items: z.array(OpenbbIpoLockupCalendarItemSchema),
  note: z.string(),
  researchOnly: z.literal(true),
});

// ── 4. Short-Squeeze & Dilution Overhang Scorer ────────────────────────────

export const OpenbbShortSqueezeDilutionInputSchema = z.object({
  symbol: inputSymbol,
});

export const OpenbbSqueezeDilutionFactorSchema = z.object({
  code: z.string(),
  detail: z.string(),
  dimension: z.enum(["squeeze", "dilution"]),
  maxPoints: z.number().int().min(1),
  points: z.number().int().min(0),
  source: z.enum(["finra", "sec_edgar"]),
});

export const OpenbbShortSqueezeDilutionOutputSchema = z.object({
  asOfDate: isoDate,
  availableSignals: z.array(z.string()),
  confidence: z.enum(["high", "partial", "insufficient"]),
  dilutionBand: z.enum([
    "low",
    "moderate",
    "elevated",
    "high",
    "insufficient_data",
  ]),
  dilutionScore: z.number().int().min(0).max(100).nullable(),
  factors: z.array(OpenbbSqueezeDilutionFactorSchema),
  metrics: z.object({
    /** Null when it is not known that S-3 and 424B5 filings were read: not the same as 0. */
    activeShelfOrAtmCount: z.number().int().min(0).nullable(),
    avgShortVolumeRatio20d: finite.nullable(),
    avgShortVolumeRatio5d: finite.nullable(),
    daysToCover: finite.nullable(),
    impliedCashRunwayMonths: finite.nullable(),
    latestShortPosition: finite.nullable(),
    recentFtdMaxQty: finite.nullable(),
    recentFtdPeakValueUsd: finite.nullable(),
    shareCountYoYGrowthPct: finite.nullable(),
    shortInterestChangePct: finite.nullable(),
    shortInterestPctShares: finite.nullable(),
    upcomingLockupDays: z.number().int().nullable(),
  }),
  missingSignals: z.array(z.string()),
  noSharesNote: z.string(),
  /** Set when no stored row shows that S-3 and 424B5 filings were read: offerings are unscored or a minimum. */
  note: z.string().optional(),
  quadrant: z.enum([
    "squeeze_with_low_dilution",
    "squeeze_capped_by_dilution",
    "dilution_overhang",
    "quiet",
    "insufficient_data",
  ]),
  researchOnly: z.literal(true),
  squeezeBand: z.enum([
    "low",
    "moderate",
    "elevated",
    "high",
    "insufficient_data",
  ]),
  squeezeScore: z.number().int().min(0).max(100).nullable(),
  symbol,
});

export type OpenbbFomcStatementRow = z.infer<
  typeof OpenbbFomcStatementRowSchema
>;
export type OpenbbFomcDotPlotRow = z.infer<typeof OpenbbFomcDotPlotRowSchema>;
export type OpenbbSecForensicSectionRow = z.infer<
  typeof OpenbbSecForensicSectionRowSchema
>;
export type OpenbbSecEquityCatalystRow = z.infer<
  typeof OpenbbSecEquityCatalystRowSchema
>;
export type OpenbbFomcDiffOutput = z.infer<typeof OpenbbFomcDiffOutputSchema>;
export type OpenbbSecForensicDiffOutput = z.infer<
  typeof OpenbbSecForensicDiffOutputSchema
>;
export type OpenbbIpoLockupCalendarOutput = z.infer<
  typeof OpenbbIpoLockupCalendarOutputSchema
>;
export type OpenbbShortSqueezeDilutionOutput = z.infer<
  typeof OpenbbShortSqueezeDilutionOutputSchema
>;
