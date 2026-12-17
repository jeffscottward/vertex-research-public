import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
  OpenbbRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  MACRO_REENTRY_HY_OAS_FRED_ID,
  MACRO_REENTRY_RESEARCH_GRADE,
  MACRO_REENTRY_RESEARCH_ONLY_NOTE,
  type MacroReentryOutput,
  MacroReentryOutputSchema,
} from "./contracts/macro-reentry.ts";
import {
  computeMacroReentryChecklist,
  MACRO_REENTRY_DAILY_FAILED_REASON,
  MACRO_REENTRY_DAILY_UNCONFIGURED_REASON,
  MACRO_REENTRY_OPENBB_FAILED_REASON,
  MACRO_REENTRY_OPENBB_UNCONFIGURED_REASON,
  type MacroReentryHyOasInput,
} from "./macro-reentry.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { setMacroReentryOptionsForTesting } from "./server/macro-reentry.ts";

// 2026-12-16 15:00 UTC is 10:00 on Wednesday 2026-12-16 in New York.
const NOW = new Date("2026-12-16T15:00:00.000Z");
const AS_OF = "2026-12-16";
const GENERATED_AT = NOW.toISOString();

const daily = (
  points: readonly (readonly [string, number])[]
): MarketDailyColumns => ({
  adjClose: points.map(() => null),
  close: points.map(([, close]) => close),
  dates: points.map(([date]) => date),
  high: points.map(() => null),
  low: points.map(() => null),
  open: points.map(() => null),
});

const hySeries = (
  points: readonly (readonly [string, number])[],
  unit = "percent",
  lastDate: string | null = points.at(-1)?.[0] ?? null
): MacroReentryHyOasInput => ({
  lastDate,
  points: points.map(([date, value]) => ({ date, value })),
  unit,
});

const alignedInput = () => ({
  asOf: AS_OF,
  dxy: daily([
    ["2026-12-08", 103.5],
    ["2026-12-11", 103.1],
    ["2026-12-15", 102.25],
  ]),
  generatedAt: GENERATED_AT,
  hyOas: hySeries([
    ["2026-12-07", 3.52],
    ["2026-12-10", 3.44],
    ["2026-12-14", 3.34],
  ]),
  kre: daily([
    ["2026-12-08", 60.0],
    ["2026-12-11", 61.0],
    ["2026-12-15", 62.1],
  ]),
  spy: daily([
    ["2026-12-08", 600.0],
    ["2026-12-11", 603.0],
    ["2026-12-15", 606.0],
  ]),
});

const session = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: email },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    id: `sess-${email}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: email,
  },
  user: {
    createdAt: NOW,
    email,
    emailVerified: true,
    id: email,
    image: null,
    name: email,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const clientFor = (
  repositories: Partial<Repositories>,
  email: string | null = "operator@domain.test"
) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) =>
      handleApiRequest(
        request,
        createApiContext(request, {
          agentViewerEmails: [],
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          operatorEmails: ["operator@domain.test"],
          repositories: repositories as unknown as Repositories,
          requestId: "req-macro-reentry-1",
          requireRole: async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
              401
            );
          },
          requireSession: async () => {
            if (email === null) {
              throw new AuthAuthorizationError(
                AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
                401
              );
            }
            return session(email);
          },
        })
      ),
  });

afterEach(() => {
  setMacroReentryOptionsForTesting(null);
});

describe("computeMacroReentryChecklist", () => {
  it("returns reentry_aligned (3/3) when all 3 signals pass and are fresh", () => {
    const out = computeMacroReentryChecklist(alignedInput());
    expect(MacroReentryOutputSchema.parse(out)).toEqual(out);
    expect(out.status).toBe("reentry_aligned");
    expect(out.reentryActive).toBe(true);
    expect(out.passedCount).toBe(3);
    expect(out.totalCount).toBe(3);
    expect(out.staleLimitDays).toBe(5);
    expect(out.skewReason).toBeNull();
    expect(out.researchGrade).toBe(MACRO_REENTRY_RESEARCH_GRADE);
    expect(out.researchOnlyNote).toBe(MACRO_REENTRY_RESEARCH_ONLY_NOTE);

    expect(out.signals.dxy).toMatchObject({
      ageDays: 1,
      change: -1.25,
      changePct: -1.21,
      conditionMet: true,
      latestValue: 102.25,
      observationDate: "2026-12-15",
      priorDate: "2026-12-08",
      priorValue: 103.5,
      reason: null,
      stale: false,
      status: "pass",
    });
    expect(out.signals.hyOas).toMatchObject({
      ageDays: 2,
      changeBps: -18,
      changePctPts: -0.18,
      conditionMet: true,
      fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
      latestValue: 3.34,
      observationDate: "2026-12-14",
      priorDate: "2026-12-07",
      priorValue: 3.52,
      reason: null,
      stale: false,
      status: "pass",
    });
    expect(out.signals.kreVsSpy).toMatchObject({
      ageDays: 1,
      conditionMet: true,
      kreLastDate: "2026-12-15",
      kreLatest: 62.1,
      krePrior: 60,
      kreReturnPct: 3.5,
      kreUp: true,
      observationDate: "2026-12-15",
      outperformingSpy: true,
      priorDate: "2026-12-08",
      reason: null,
      relativeReturnPct: 2.5,
      spyLastDate: "2026-12-15",
      spyLatest: 606,
      spyPrior: 600,
      spyReturnPct: 1,
      stale: false,
      status: "pass",
    });
  });

  it("fails each individual signal and reports exact 2/3, 1/3, and 0/3 counts", () => {
    // DXY flat -> 2/3
    const dxyFlat = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-08", 103.0],
        ["2026-12-15", 103.0],
      ]),
    });
    expect(MacroReentryOutputSchema.parse(dxyFlat)).toEqual(dxyFlat);
    expect(dxyFlat.status).toBe("not_aligned");
    expect(dxyFlat.reentryActive).toBe(false);
    expect(dxyFlat.passedCount).toBe(2);
    expect(dxyFlat.signals.dxy.status).toBe("fail");
    expect(dxyFlat.signals.dxy.change).toBe(0);

    // DXY higher + HY_OAS wider -> 1/3
    const oneOfThree = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-08", 102.0],
        ["2026-12-15", 103.1],
      ]),
      hyOas: hySeries([
        ["2026-12-07", 3.3],
        ["2026-12-14", 3.45],
      ]),
    });
    expect(oneOfThree.status).toBe("not_aligned");
    expect(oneOfThree.passedCount).toBe(1);
    expect(oneOfThree.signals.dxy.status).toBe("fail");
    expect(oneOfThree.signals.hyOas.status).toBe("fail");
    expect(oneOfThree.signals.kreVsSpy.status).toBe("pass");

    // HY_OAS flat -> fail; KRE down even though beating SPY -> fail; DXY up -> 0/3
    const zeroOfThree = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-08", 102.0],
        ["2026-12-15", 102.5],
      ]),
      hyOas: hySeries([
        ["2026-12-07", 3.4],
        ["2026-12-14", 3.4],
      ]),
      kre: daily([
        ["2026-12-08", 60.0],
        ["2026-12-15", 59.4], // -1.0%
      ]),
      spy: daily([
        ["2026-12-08", 600.0],
        ["2026-12-15", 582.0], // -3.0%
      ]),
    });
    expect(zeroOfThree.status).toBe("not_aligned");
    expect(zeroOfThree.passedCount).toBe(0);
    expect(zeroOfThree.signals.kreVsSpy).toMatchObject({
      conditionMet: false,
      kreUp: false,
      outperformingSpy: true,
      relativeReturnPct: 2,
      status: "fail",
    });

    // KRE up but lagging SPY -> fail
    const kreLagging = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: daily([
        ["2026-12-08", 60.0],
        ["2026-12-15", 60.6], // +1.0%
      ]),
      spy: daily([
        ["2026-12-08", 600.0],
        ["2026-12-15", 612.0], // +2.0%
      ]),
    });
    expect(kreLagging.signals.kreVsSpy).toMatchObject({
      conditionMet: false,
      kreUp: true,
      outperformingSpy: false,
      relativeReturnPct: -1,
      status: "fail",
    });
    expect(kreLagging.passedCount).toBe(2);
  });

  it("prevents IEEE-754 tie false passes and normalizes -0 rounding", () => {
    // 30 -> 30.3 is ((0.3)/30)*100 = 1.0000000000000009 vs SPY 100 -> 101 = 1.0 (exact tie)
    const tie = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-08", 100.0001],
        ["2026-12-15", 100.0], // tiny drop: changePct rounds to -0 -> normalized to 0
      ]),
      hyOas: hySeries([
        ["2026-12-07", 3.405],
        ["2026-12-14", 3.4], // -0.5 bps -> -0.005 pct pts
      ]),
      kre: daily([
        ["2026-12-08", 30.0],
        ["2026-12-15", 30.3],
      ]),
      spy: daily([
        ["2026-12-08", 100.0],
        ["2026-12-15", 101.0],
      ]),
    });
    expect(tie.signals.kreVsSpy.outperformingSpy).toBe(false);
    expect(tie.signals.kreVsSpy.conditionMet).toBe(false);
    expect(tie.signals.kreVsSpy.status).toBe("fail");
    expect(Object.is(tie.signals.dxy.change, -0)).toBe(false);
    expect(Object.is(tie.signals.dxy.changePct, -0)).toBe(false);
    expect(tie.signals.hyOas.changePctPts).toBe(-0.005);
    expect(tie.signals.hyOas.changeBps).toBe(-0.5);
  });

  it("handles holiday lookback up to 11 calendar days and rejects 12+ day gaps", () => {
    // 11-day prior gap is accepted
    const elevenDays = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-04", 104.0],
        ["2026-12-15", 102.0],
      ]),
    });
    expect(elevenDays.signals.dxy.status).toBe("pass");
    expect(elevenDays.signals.dxy.priorDate).toBe("2026-12-04");

    // 12-day prior gap is rejected as missing
    const twelveDays = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-03", 104.0],
        ["2026-12-15", 102.0],
      ]),
    });
    expect(twelveDays.signals.dxy.status).toBe("missing");
    expect(twelveDays.signals.dxy.reason).toContain("7–11 calendar days");
    expect(twelveDays.status).toBe("incomplete");
    expect(twelveDays.reentryActive).toBe(false);
  });

  it("sorts unsorted points, deduplicates dates, and filters future or non-positive values", () => {
    const messy = computeMacroReentryChecklist({
      asOf: AS_OF,
      dxy: daily([
        ["2026-12-15", 102.0],
        ["2026-12-17", 99.0], // future > asOf, ignored
        ["2026-12-08", 104.0],
        ["2026-12-08", 103.5], // duplicate date -> latest wins
        ["2026-12-14", 0], // non-positive, ignored
        ["2026-12-13", Number.NaN], // non-finite, ignored
      ]),
      generatedAt: GENERATED_AT,
      hyOas: hySeries([
        ["2026-12-14", 3.3],
        ["2026-12-15", 0], // 0.00 glitch ignored!
        ["2026-12-17", 2.9], // future ignored
        ["2026-12-07", 3.5],
      ]),
      kre: daily([
        ["2026-12-15", 62.0],
        ["2026-12-08", 60.0],
      ]),
      spy: daily([
        ["2026-12-15", 606.0],
        ["2026-12-08", 600.0],
      ]),
    });
    expect(messy.status).toBe("reentry_aligned");
    expect(messy.signals.dxy.priorValue).toBe(103.5);
    expect(messy.signals.hyOas.latestValue).toBe(3.3);
    expect(messy.signals.hyOas.observationDate).toBe("2026-12-14");
  });

  it("flags stale signals (HY_OAS, DXY, KRE/SPY) and never turns green", () => {
    // Stale HY_OAS (6 calendar days old)
    const staleHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: hySeries([
        ["2026-12-03", 3.6],
        ["2026-12-10", 3.3],
      ]),
    });
    expect(staleHy.signals.hyOas.status).toBe("stale");
    expect(staleHy.signals.hyOas.stale).toBe(true);
    expect(staleHy.signals.hyOas.ageDays).toBe(6);
    expect(staleHy.signals.hyOas.conditionMet).toBe(true);
    expect(staleHy.signals.hyOas.reason).toContain("FRED HY_OAS");
    expect(staleHy.status).toBe("stale");
    expect(staleHy.reentryActive).toBe(false);
    expect(staleHy.passedCount).toBe(2);

    // Stale DXY (7 days old)
    const staleDxy = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-02", 104.0],
        ["2026-12-09", 102.0],
      ]),
    });
    expect(staleDxy.signals.dxy.status).toBe("stale");
    expect(staleDxy.signals.dxy.reason).toContain("Stale: DXY");
    expect(staleDxy.status).toBe("stale");
    expect(staleDxy.reentryActive).toBe(false);

    // Stale paired KRE/SPY (6 days old)
    const staleKre = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: daily([
        ["2026-12-03", 60.0],
        ["2026-12-10", 62.0],
      ]),
      spy: daily([
        ["2026-12-03", 600.0],
        ["2026-12-10", 606.0],
      ]),
    });
    expect(staleKre.signals.kreVsSpy.status).toBe("stale");
    expect(staleKre.signals.kreVsSpy.reason).toContain("paired KRE/SPY");
    expect(staleKre.status).toBe("stale");
    expect(staleKre.reentryActive).toBe(false);
  });

  it("fails closed to stale when KRE and SPY latest dates diverge or cross-signal skew exceeds limits", () => {
    // KRE stalled on 2026-12-11 while SPY has 2026-12-15 (paired date is 5d old <= limit, still stale due to lag!)
    const kreLag = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: daily([
        ["2026-12-04", 60.0],
        ["2026-12-11", 62.0],
      ]),
      spy: daily([
        ["2026-12-04", 600.0],
        ["2026-12-11", 606.0],
        ["2026-12-15", 610.0],
      ]),
    });
    expect(kreLag.signals.kreVsSpy.status).toBe("stale");
    expect(kreLag.signals.kreVsSpy.stale).toBe(true);
    expect(kreLag.signals.kreVsSpy.kreLastDate).toBe("2026-12-11");
    expect(kreLag.signals.kreVsSpy.spyLastDate).toBe("2026-12-15");
    expect(kreLag.signals.kreVsSpy.reason).toContain("do not match");
    expect(kreLag.status).toBe("stale");
    expect(kreLag.reentryActive).toBe(false);

    // Cross-signal skew: DXY is 3 days behind KRE/SPY (both <= 5d old, limit is 2d)
    const dxySkew = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-05", 104.0],
        ["2026-12-12", 102.0],
      ]),
    });
    expect(dxySkew.signals.dxy.status).toBe("pass");
    expect(dxySkew.skewReason).toContain("Cross-signal skew: DXY");
    expect(dxySkew.status).toBe("stale");
    expect(dxySkew.reentryActive).toBe(false);

    // Cross-signal skew: HY_OAS is 5 days behind KRE/SPY (HY_OAS on 2026-12-11 is 5d <= 5d; KRE/SPY on 2026-12-16 -> 5d lag > 4d)
    const hySkew = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-09", 104.0],
        ["2026-12-16", 102.0],
      ]),
      hyOas: hySeries([
        ["2026-12-04", 3.6],
        ["2026-12-11", 3.3],
      ]),
      kre: daily([
        ["2026-12-09", 60.0],
        ["2026-12-16", 62.0],
      ]),
      spy: daily([
        ["2026-12-09", 600.0],
        ["2026-12-16", 606.0],
      ]),
    });
    expect(hySkew.signals.hyOas.status).toBe("pass");
    expect(hySkew.skewReason).toContain("Cross-signal skew: FRED HY_OAS");
    expect(hySkew.status).toBe("stale");
    expect(hySkew.reentryActive).toBe(false);

    // Cross-signal skew: HY_OAS leads stalled KRE/SPY by 5 days (KRE/SPY age 5d <= 5d, DXY within 2d)
    const hyLeadSkew = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: daily([
        ["2026-12-04", 104.0],
        ["2026-12-11", 102.0],
      ]),
      hyOas: hySeries([
        ["2026-12-09", 3.6],
        ["2026-12-16", 3.3],
      ]),
      kre: daily([
        ["2026-12-04", 60.0],
        ["2026-12-11", 62.0],
      ]),
      spy: daily([
        ["2026-12-04", 600.0],
        ["2026-12-11", 606.0],
      ]),
    });
    expect(hyLeadSkew.signals.hyOas.status).toBe("pass");
    expect(hyLeadSkew.skewReason).toContain("leads KRE/SPY");
    expect(hyLeadSkew.status).toBe("stale");
    expect(hyLeadSkew.reentryActive).toBe(false);
  });

  it("handles missing series, >90-day fallback dates, unexpected HY_OAS unit, and non-overlapping KRE/SPY", () => {
    // Missing KRE only
    const noKre = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: undefined,
    });
    expect(noKre.status).toBe("incomplete");
    expect(noKre.passedCount).toBe(2);
    expect(noKre.signals.kreVsSpy.status).toBe("missing");
    expect(noKre.signals.kreVsSpy.reason).toContain("KRE daily series");

    // Missing SPY only
    const noSpy = computeMacroReentryChecklist({
      ...alignedInput(),
      spy: undefined,
    });
    expect(noSpy.signals.kreVsSpy.reason).toContain("SPY daily series");

    // Missing both KRE and SPY
    const noBoth = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: undefined,
      spy: undefined,
    });
    expect(noBoth.signals.kreVsSpy.reason).toContain("neither KRE nor SPY");

    // Non-overlapping KRE and SPY dates
    const disjoint = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: daily([["2026-12-14", 60.0]]),
      spy: daily([["2026-12-15", 600.0]]),
    });
    expect(disjoint.signals.kreVsSpy.reason).toContain("no overlapping");

    // Overlapping KRE and SPY on single date only (no 1w prior)
    const singleOverlap = computeMacroReentryChecklist({
      ...alignedInput(),
      kre: daily([["2026-12-15", 61.5]]),
      spy: daily([["2026-12-15", 605.0]]),
    });
    expect(singleOverlap.signals.kreVsSpy.kreLatest).toBe(61.5);
    expect(singleOverlap.signals.kreVsSpy.spyLatest).toBe(605);
    expect(singleOverlap.signals.kreVsSpy.reason).toContain("no paired");

    // DXY missing completely vs outside 90-day window (fallback date) vs future fallback ignored
    const noDxy = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: undefined,
      dxyLatestDate: "2026-12-20", // future fallback ignored
    });
    expect(noDxy.signals.dxy.observationDate).toBeNull();
    expect(noDxy.signals.dxy.reason).toContain("no stored DXY");

    const oldDxy = computeMacroReentryChecklist({
      ...alignedInput(),
      dxy: undefined,
      dxyLatestDate: "2026-08-01",
    });
    expect(oldDxy.signals.dxy.observationDate).toBe("2026-08-01");
    expect(oldDxy.signals.dxy.stale).toBe(true);
    expect(oldDxy.signals.dxy.reason).toContain("outside the 90-day");

    // HY_OAS missing, unexpected unit, empty points with lastDate, empty points without lastDate, single point
    const noHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: undefined,
    });
    expect(noHy.signals.hyOas.reason).toContain("not stored");

    const badUnitHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: hySeries([["2026-12-14", 330]], "bps", "2026-12-14"),
    });
    expect(badUnitHy.signals.hyOas.status).toBe("missing");
    expect(badUnitHy.signals.hyOas.reason).toBe(
      "Missing: HY_OAS unit is not percent."
    );

    const oldHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: hySeries([], "percent", "2026-07-15"),
    });
    expect(oldHy.signals.hyOas.observationDate).toBe("2026-07-15");
    expect(oldHy.signals.hyOas.stale).toBe(true);
    expect(oldHy.signals.hyOas.reason).toContain("outside the 90-day");

    const emptyHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: hySeries([], "percent", null),
    });
    expect(emptyHy.signals.hyOas.reason).toContain("no valid positive HY_OAS");

    const allZeroHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: hySeries([["2026-12-14", 0]], "percent", "2026-12-14"),
    });
    expect(allZeroHy.signals.hyOas.status).toBe("missing");
    expect(allZeroHy.signals.hyOas.reason).toBe(
      "Missing: no valid positive HY_OAS observations stored."
    );

    const singleHy = computeMacroReentryChecklist({
      ...alignedInput(),
      hyOas: hySeries([["2026-12-14", 3.4]]),
    });
    expect(singleHy.signals.hyOas.latestValue).toBe(3.4);
    expect(singleHy.signals.hyOas.reason).toContain("7–11 calendar days");
  });
});

describe("MacroReentryOutputSchema invariants", () => {
  it("rejects contradictory composite status, passedCount, or reentryActive flags", () => {
    const valid = computeMacroReentryChecklist(alignedInput());

    expect(
      MacroReentryOutputSchema.safeParse({
        ...valid,
        passedCount: 2,
      }).success
    ).toBe(false);

    expect(
      MacroReentryOutputSchema.safeParse({
        ...valid,
        status: "not_aligned",
      }).success
    ).toBe(false);

    expect(
      MacroReentryOutputSchema.safeParse({
        ...valid,
        reentryActive: false,
      }).success
    ).toBe(false);

    const staleWithActive: MacroReentryOutput = {
      ...valid,
      reentryActive: true,
      skewReason: "Cross-signal skew: test",
      status: "stale",
    };
    expect(MacroReentryOutputSchema.safeParse(staleWithActive).success).toBe(
      false
    );
  });
});

describe("macroReentry.get server procedure", () => {
  const makeDailyRepo = (
    rows: Record<string, MarketDailyColumns>,
    latest: readonly { id: string; lastDate: string }[] = []
  ): MarketDailySeriesRepository => ({
    latestPoints: vi.fn(async (ids: readonly string[]) =>
      latest
        .filter((item) => ids.includes(item.id))
        .map((item) => ({
          adjClose: null,
          close: 1,
          id: item.id,
          lastDate: item.lastDate,
        }))
    ),
    listSeries: vi.fn(),
    loadSeries: vi.fn(async (ids: readonly string[]) => {
      const map = new Map<string, MarketDailyColumns>();
      for (const id of ids) {
        const columns = rows[id];
        if (columns !== undefined) map.set(id, columns);
      }
      return map;
    }),
    replaceSeries: vi.fn(),
    upsertPoints: vi.fn(),
  });

  const makeOpenbbRepo = (
    hyPoints: readonly { date: string; value: number }[] | null,
    lastDate: string | null = hyPoints?.at(-1)?.date ?? null
  ): OpenbbRepository =>
    ({
      macroPoints: vi.fn(async () =>
        (hyPoints ?? []).map((point) => ({
          date: point.date,
          seriesId: "HY_OAS",
          value: point.value,
        }))
      ),
      macroSeries: vi.fn(async () =>
        hyPoints === null
          ? []
          : [
              {
                firstDate: hyPoints[0]?.date ?? null,
                frequency: "daily",
                id: "HY_OAS",
                lastDate,
                name: "ICE BofA US High Yield Index OAS",
                pointCount: hyPoints.length,
                source: "fred",
                unit: "percent",
              },
            ]
      ),
    }) as unknown as OpenbbRepository;

  it("enforces operator authentication and authorization", async () => {
    await expect(clientFor({}, null).macroReentry.get({})).rejects.toThrow(
      ORPCError
    );
    await expect(
      clientFor({}, "other@domain.test").macroReentry.get({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("returns aligned 3/3 checklist for an operator from Postgres repositories", async () => {
    setMacroReentryOptionsForTesting({ now: () => NOW });
    const sample = alignedInput();
    const dailyRepo = makeDailyRepo({
      DXY: sample.dxy,
      KRE: sample.kre,
      SPY: sample.spy,
    });
    const openbbRepo = makeOpenbbRepo(sample.hyOas.points);

    const result = await clientFor({
      marketDailySeries: dailyRepo,
      openbb: openbbRepo,
    }).macroReentry.get({});

    expect(result.status).toBe("reentry_aligned");
    expect(result.reentryActive).toBe(true);
    expect(result.passedCount).toBe(3);
    expect(dailyRepo.latestPoints).not.toHaveBeenCalled();
  });

  it("uses system clock when test seam is cleared and queries latestPoints for >90d empty series", async () => {
    const dailyRepo = makeDailyRepo({}, [
      { id: "DXY", lastDate: "2020-01-01" },
    ]);
    const openbbRepo = makeOpenbbRepo(null);

    const result = await clientFor({
      marketDailySeries: dailyRepo,
      openbb: openbbRepo,
    }).macroReentry.get({});

    expect(result.status).toBe("incomplete");
    expect(dailyRepo.latestPoints).toHaveBeenCalledWith(["DXY", "KRE", "SPY"]);
    expect(result.signals.dxy.observationDate).toBe("2020-01-01");
    expect(result.signals.dxy.stale).toBe(true);
    expect(result.signals.hyOas.status).toBe("missing");
  });

  it("isolates repository unconfigured and read failures per source without leaking errors", async () => {
    setMacroReentryOptionsForTesting({ now: () => NOW });
    const sample = alignedInput();

    // Unconfigured marketDailySeries keeps HY_OAS working
    const noDaily = await clientFor({
      openbb: makeOpenbbRepo(sample.hyOas.points),
    }).macroReentry.get({});
    expect(noDaily.signals.hyOas.status).toBe("pass");
    expect(noDaily.signals.dxy.reason).toBe(
      MACRO_REENTRY_DAILY_UNCONFIGURED_REASON
    );
    expect(noDaily.signals.kreVsSpy.reason).toBe(
      MACRO_REENTRY_DAILY_UNCONFIGURED_REASON
    );

    // Unconfigured openbb keeps DXY and KRE/SPY working
    const noOpenbb = await clientFor({
      marketDailySeries: makeDailyRepo({
        DXY: sample.dxy,
        KRE: sample.kre,
        SPY: sample.spy,
      }),
    }).macroReentry.get({});
    expect(noOpenbb.signals.dxy.status).toBe("pass");
    expect(noOpenbb.signals.kreVsSpy.status).toBe("pass");
    expect(noOpenbb.signals.hyOas.reason).toBe(
      MACRO_REENTRY_OPENBB_UNCONFIGURED_REASON
    );

    // Rejected reads never leak raw error text
    const failingDaily = {
      ...makeDailyRepo({}),
      loadSeries: vi.fn(async () => {
        throw new Error("secret postgres connection string");
      }),
    };
    const failingOpenbb = {
      macroPoints: vi.fn(),
      macroSeries: vi.fn(async () => {
        throw new Error("internal table error");
      }),
    } as unknown as OpenbbRepository;

    const bothFailed = await clientFor({
      marketDailySeries: failingDaily,
      openbb: failingOpenbb,
    }).macroReentry.get({});
    expect(bothFailed.status).toBe("incomplete");
    expect(bothFailed.signals.dxy.reason).toBe(
      MACRO_REENTRY_DAILY_FAILED_REASON
    );
    expect(bothFailed.signals.kreVsSpy.reason).toBe(
      MACRO_REENTRY_DAILY_FAILED_REASON
    );
    expect(bothFailed.signals.hyOas.reason).toBe(
      MACRO_REENTRY_OPENBB_FAILED_REASON
    );
  });
});
