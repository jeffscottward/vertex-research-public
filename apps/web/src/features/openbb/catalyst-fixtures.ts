import {
  buildIpoLockupCalendar,
  computeFomcDiff,
  computeSecForensicDiff,
  computeShortSqueezeDilution,
  type OpenbbFomcDiffOutput,
  type OpenbbIpoLockupCalendarOutput,
  type OpenbbSecForensicDiffOutput,
  type OpenbbShortSqueezeDilutionOutput,
} from "@darkfactory/api";

import type { OpenbbGateway } from "./gateway.ts";

// Made-up Fed and SEC catalyst replies for the panel tests. The real API functions build them from
// made-up rows, so a change of the analyzers reaches these tests.

type FomcArgs = Parameters<typeof computeFomcDiff>;
type Statement = FomcArgs[0][number];
type Dot = FomcArgs[1][number];
type ForensicArgs = Parameters<typeof computeSecForensicDiff>;
type Section = ForensicArgs[2][number];
type Fundamental = ForensicArgs[3][number];
type Catalyst = Parameters<typeof buildIpoLockupCalendar>[0][number];

const UPDATED_AT = new Date("2026-12-23T14:00:00.000Z");
const SHA = { new: "a".repeat(64), old: "b".repeat(64) } as const;
const TODAY = "2026-12-23";

const statement = (
  meetingDate: string,
  bodyText: string,
  range: readonly [low: number, high: number]
): Statement => ({
  bodySha256: SHA.new,
  bodyText,
  meetingDate,
  source: "federal_reserve",
  sourceUrl: `https://www.federalreserve.gov/newsevents/pressreleases/monetary${meetingDate.replaceAll("-", "")}a.htm`,
  targetRateHigh: range[1],
  targetRateLow: range[0],
  title: "Federal Reserve issues FOMC statement",
  updatedAt: UPDATED_AT,
  wordCount: bodyText.split(" ").length,
});

export const STATEMENTS: readonly Statement[] = [
  statement(
    "2026-12-09",
    "Economic activity expanded at a solid pace. Inflation remains elevated and progress has stalled. The Committee decided to lower the target range to 3-1/2 to 3-3/4 percent.",
    [3.5, 3.75]
  ),
  statement(
    "2026-10-28",
    "Economic activity expanded at a solid pace. Inflation has made progress toward the 2 percent objective. The Committee decided to maintain the target range at 3-3/4 to 4 percent.",
    [3.75, 4]
  ),
];

const dot = (
  meetingDate: string,
  variable: Dot["variable"],
  horizon: string,
  median: number
): Dot => ({
  horizon,
  median,
  meetingDate,
  rangeHigh: median + 0.5,
  rangeLow: median - 0.5,
  source: "federal_reserve",
  sourceUrl: `https://www.federalreserve.gov/monetarypolicy/fomcprojtabl${meetingDate.replaceAll("-", "")}.htm`,
  updatedAt: UPDATED_AT,
  variable,
});

export const DOTS: readonly Dot[] = [
  dot("2026-12-09", "fed_funds_rate", "2027", 3.4),
  dot("2026-12-09", "fed_funds_rate", "2029", 3.1),
  dot("2026-12-09", "fed_funds_rate", "longer_run", 3),
  dot("2026-12-09", "core_pce_inflation", "2027", 2.5),
  dot("2026-09-16", "fed_funds_rate", "2027", 3.1),
  dot("2026-09-16", "fed_funds_rate", "longer_run", 3),
  dot("2026-09-16", "core_pce_inflation", "2027", 2.6),
];

export const fomcReply = (
  statements: readonly Statement[] = STATEMENTS,
  dots: readonly Dot[] = DOTS
): OpenbbFomcDiffOutput => computeFomcDiff(statements, dots);

export const catalyst = (overrides: Partial<Catalyst> = {}): Catalyst => ({
  accessionNumber: "0001999999-26-000001",
  catalystKind: "ipo_lockup_expiry",
  cik: "1999999",
  companyName: "Example Tech Inc.",
  eventDate: "2026-12-28",
  filedOn: "2026-07-01",
  formType: "424B4",
  lockupBasis: "explicit_prospectus",
  lockupDays: 180,
  offeringAmountUsd: 250_000_000,
  sharesOffered: 12_500_000,
  source: "sec_edgar",
  sourceUrl:
    "https://www.sec.gov/Archives/edgar/data/1999999/000199999926000001/d424b4.htm",
  summary: "180-day IPO lockup expiry.",
  symbol: "EXMP",
  updatedAt: UPDATED_AT,
  ...overrides,
});

export const LOCKUP = catalyst();
export const OFFERING = catalyst({
  accessionNumber: "0001999999-26-000009",
  catalystKind: "atm_offering",
  eventDate: "2026-12-14",
  filedOn: "2026-12-14",
  formType: "424B5",
  lockupBasis: null,
  lockupDays: null,
  sharesOffered: null,
});

export const calendarReply = (
  rows: readonly Catalyst[] = [LOCKUP]
): OpenbbIpoLockupCalendarOutput => buildIpoLockupCalendar(rows, TODAY);

const section = (overrides: Partial<Section> = {}): Section => ({
  accessionNumber: "0000320193-26-000026",
  auditorChangeHits: 0,
  cik: "320193",
  excerpt:
    "Our auditors raised substantial doubt about our ability to continue. Supply chains stay tight.",
  filedOn: "2026-11-03",
  formType: "10-K",
  goingConcernHits: 2,
  liquidityStressHits: 0,
  materialWeaknessHits: 0,
  offBalanceSheetHits: 1,
  relatedPartyHits: 0,
  reportDate: "2026-09-26",
  restatementHits: 0,
  secInquiryHits: 0,
  sectionKey: "risk_factors",
  sectionSha256: SHA.new,
  source: "sec_edgar",
  sourceUrl: "https://www.sec.gov/Archives/edgar/data/320193/new.htm",
  symbol: "EXMP",
  updatedAt: UPDATED_AT,
  wordCount: 1200,
  ...overrides,
});

export const NEW_RISK_FACTORS = section();
export const OLD_RISK_FACTORS = section({
  accessionNumber: "0000320193-25-000026",
  excerpt: "Supply chains stay tight. Demand was firm across all regions.",
  filedOn: "2025-11-04",
  goingConcernHits: 0,
  sectionSha256: SHA.old,
  sourceUrl: "https://www.sec.gov/Archives/edgar/data/320193/old.htm",
  wordCount: 1000,
});
/** The same text in both filings and no flag. */
export const quietSections = (
  sectionKey: Section["sectionKey"]
): readonly Section[] =>
  [NEW_RISK_FACTORS, OLD_RISK_FACTORS].map((row) => ({
    ...row,
    excerpt: "Nothing to report in this item.",
    goingConcernHits: 0,
    offBalanceSheetHits: 0,
    sectionKey,
    sectionSha256: SHA.new,
    wordCount: 400,
  }));

const fundamental = (
  metric: Fundamental["metric"],
  value: number
): Fundamental => ({
  accessionNumber: "0000320193-26-000026",
  cik: "320193",
  filedOn: "2026-11-03",
  fiscalPeriod: "FY",
  fiscalYear: 2026,
  formType: "10-K",
  metric,
  periodEnd: "2026-09-26",
  source: "sec_xbrl",
  symbol: "EXMP",
  unit: "USD",
  updatedAt: UPDATED_AT,
  value,
});

export const FUNDAMENTALS: readonly Fundamental[] = [
  fundamental("net_income", 90_000_000),
  fundamental("operating_cash_flow", -30_000_000),
  fundamental("total_assets", 1_000_000_000),
  fundamental("cash_and_equivalents", 20_000_000),
  fundamental("long_term_debt", 80_000_000),
];

export const forensicReply = (
  sections: readonly Section[] = [
    NEW_RISK_FACTORS,
    OLD_RISK_FACTORS,
    ...quietSections("mda"),
    ...quietSections("auditor_controls"),
  ],
  fundamentals: readonly Fundamental[] = FUNDAMENTALS
): OpenbbSecForensicDiffOutput =>
  computeSecForensicDiff("EXMP", "10-K", sections, fundamentals);

export const squeezeReply = (
  overrides: Partial<Parameters<typeof computeShortSqueezeDilution>[0]> = {}
): OpenbbShortSqueezeDilutionOutput =>
  computeShortSqueezeDilution({
    asOfDate: TODAY,
    catalysts: [LOCKUP, OFFERING],
    ftd: [],
    fundamentals: FUNDAMENTALS,
    shortInterest: [
      {
        avgDailyVolume: 1_000_000,
        daysToCover: 9,
        previousShortInterest: 5_000_000,
        settlementDate: "2026-12-15",
        shortInterest: 6_000_000,
        symbol: "EXMP",
      },
    ],
    shortVolume: [
      {
        date: "2026-12-22",
        shortExemptVolume: 0,
        shortVolume: 60,
        symbol: "EXMP",
        totalVolume: 100,
      },
    ],
    symbol: "EXMP",
    ...overrides,
  });

/** The four catalyst reads with the made-up replies above. */
export const catalystReads: Pick<
  OpenbbGateway,
  "fomcDiff" | "ipoLockupCalendar" | "secForensicDiff" | "shortSqueezeDilution"
> = {
  fomcDiff: async () => fomcReply(),
  ipoLockupCalendar: async () => calendarReply(),
  secForensicDiff: async () => forensicReply(),
  shortSqueezeDilution: async () => squeezeReply(),
};
