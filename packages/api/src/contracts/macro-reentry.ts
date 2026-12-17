import { oc } from "@orpc/contract";
import { z } from "zod";

import { CalendarDateSchema } from "./calendar-date.ts";

// macroReentry.get: 3-signal weekly broad macro re-entry checklist (Jay Medrow framework: DXY,
// HY_OAS / FRED BAMLH0A0HYM2, and KRE vs SPY) computed from stored PostgreSQL series.
// Design: docs/vertex-rebuild/designs/vertex-macro-reentry-signals/plan.md.
// Research context only: never places, sizes, or authorizes a trade; broad bullish re-entry
// context applies only to defined-risk option structures under the 2% max-loss gate, never shares.

export const MACRO_REENTRY_SIGNAL_STATUSES = [
  "pass",
  "fail",
  "stale",
  "missing",
] as const;
export type MacroReentrySignalStatus =
  (typeof MACRO_REENTRY_SIGNAL_STATUSES)[number];

export const MACRO_REENTRY_COMPOSITE_STATUSES = [
  "reentry_aligned",
  "not_aligned",
  "stale",
  "incomplete",
] as const;
export type MacroReentryCompositeStatus =
  (typeof MACRO_REENTRY_COMPOSITE_STATUSES)[number];

export const MACRO_REENTRY_LOOKBACK_DAYS = 7;
export const MACRO_REENTRY_MAX_PRIOR_GAP_DAYS = 11;
export const MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS = 2;
export const MACRO_REENTRY_MAX_HY_EQUITY_SKEW_DAYS = 4;
export const MACRO_REENTRY_HY_OAS_FRED_ID = "BAMLH0A0HYM2" as const;
export const MACRO_REENTRY_RESEARCH_GRADE = "not graded" as const;
export const MACRO_REENTRY_RESEARCH_ONLY_NOTE =
  "Research context only. Never places, sizes, or authorizes a trade. Broad bullish re-entry context applies only to defined-risk option structures under the 2% max-loss gate — never share purchases." as const;

const finiteNullable = z.number().nullable();
const nullableDate = CalendarDateSchema.nullable();
const nullableReason = z.string().min(1).max(300).nullable();

const SignalBaseFields = {
  ageDays: z.number().int().nonnegative().nullable(),
  conditionMet: z.boolean().nullable(),
  observationDate: nullableDate,
  priorDate: nullableDate,
  reason: nullableReason,
  stale: z.boolean(),
  status: z.enum(MACRO_REENTRY_SIGNAL_STATUSES),
};

export const MacroReentryDxySignalSchema = z
  .object({
    ...SignalBaseFields,
    change: finiteNullable,
    changePct: finiteNullable,
    latestValue: finiteNullable,
    priorValue: finiteNullable,
  })
  .strict();
export type MacroReentryDxySignal = z.infer<typeof MacroReentryDxySignalSchema>;

export const MacroReentryHyOasSignalSchema = z
  .object({
    ...SignalBaseFields,
    changeBps: finiteNullable,
    changePctPts: finiteNullable,
    fredSeriesId: z.literal(MACRO_REENTRY_HY_OAS_FRED_ID),
    latestValue: finiteNullable,
    priorValue: finiteNullable,
  })
  .strict();
export type MacroReentryHyOasSignal = z.infer<
  typeof MacroReentryHyOasSignalSchema
>;

export const MacroReentryKreVsSpySignalSchema = z
  .object({
    ...SignalBaseFields,
    kreLastDate: nullableDate,
    kreLatest: finiteNullable,
    krePrior: finiteNullable,
    kreReturnPct: finiteNullable,
    kreUp: z.boolean().nullable(),
    outperformingSpy: z.boolean().nullable(),
    relativeReturnPct: finiteNullable,
    spyLastDate: nullableDate,
    spyLatest: finiteNullable,
    spyPrior: finiteNullable,
    spyReturnPct: finiteNullable,
  })
  .strict();
export type MacroReentryKreVsSpySignal = z.infer<
  typeof MacroReentryKreVsSpySignalSchema
>;

export const MacroReentryGetInputSchema = z.object({}).strict();

export const MacroReentryOutputSchema = z
  .object({
    asOf: CalendarDateSchema,
    generatedAt: z.iso.datetime(),
    passedCount: z.number().int().min(0).max(3),
    reentryActive: z.boolean(),
    researchGrade: z.literal(MACRO_REENTRY_RESEARCH_GRADE),
    researchOnlyNote: z.literal(MACRO_REENTRY_RESEARCH_ONLY_NOTE),
    signals: z
      .object({
        dxy: MacroReentryDxySignalSchema,
        hyOas: MacroReentryHyOasSignalSchema,
        kreVsSpy: MacroReentryKreVsSpySignalSchema,
      })
      .strict(),
    skewReason: nullableReason,
    staleLimitDays: z.number().int().positive(),
    status: z.enum(MACRO_REENTRY_COMPOSITE_STATUSES),
    totalCount: z.literal(3),
  })
  .strict()
  .superRefine((data, ctx) => {
    const statuses = [
      data.signals.dxy.status,
      data.signals.hyOas.status,
      data.signals.kreVsSpy.status,
    ];
    const actualPassed = statuses.filter((status) => status === "pass").length;
    if (data.passedCount !== actualPassed) {
      ctx.addIssue({
        code: "custom",
        message: "passedCount must equal the number of passing signals",
        path: ["passedCount"],
      });
    }
    const expectedStatus: MacroReentryCompositeStatus = statuses.includes(
      "missing"
    )
      ? "incomplete"
      : statuses.includes("stale") || data.skewReason !== null
        ? "stale"
        : actualPassed === 3
          ? "reentry_aligned"
          : "not_aligned";
    if (data.status !== expectedStatus) {
      ctx.addIssue({
        code: "custom",
        message: `status must be ${expectedStatus} for the current signal states`,
        path: ["status"],
      });
    }
    const expectedActive = expectedStatus === "reentry_aligned";
    if (data.reentryActive !== expectedActive) {
      ctx.addIssue({
        code: "custom",
        message:
          "reentryActive may be true only when composite status is reentry_aligned",
        path: ["reentryActive"],
      });
    }
  });

export type MacroReentryOutput = z.infer<typeof MacroReentryOutputSchema>;

export const MACRO_REENTRY_API_ERRORS = {
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const macroReentryBase = oc.errors(MACRO_REENTRY_API_ERRORS);

export const macroReentryContract = {
  get: macroReentryBase
    .route({
      description:
        "Read-only weekly broad macro re-entry checklist (DXY 1w lower, FRED HY_OAS 1w narrower, KRE 1w positive and outperforming SPY) from stored PostgreSQL series. Research context only; never authorizes a trade.",
      method: "GET",
      operationId: "macroReentry.get",
      path: "/macro-reentry",
      summary:
        "Read weekly broad macro re-entry checklist (DXY, HY_OAS, KRE vs SPY)",
      tags: ["Market context"],
    })
    .input(MacroReentryGetInputSchema)
    .output(MacroReentryOutputSchema),
};
