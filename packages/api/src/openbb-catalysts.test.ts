import type {
  OpenbbCompanyFundamentalRow,
  OpenbbCorporateActionRow,
  OpenbbFomcDotPlotRow,
  OpenbbFomcStatementRow,
  OpenbbFtdRow,
  OpenbbSecEquityCatalystRow,
  OpenbbSecForensicSectionRow,
  OpenbbShortInterestRow,
  OpenbbShortVolumeRow,
} from "@darkfactory/db/server";
import { describe, expect, it } from "vitest";
import {
  OpenbbFomcDotPlotRowSchema,
  OpenbbFomcStatementRowSchema,
  OpenbbIpoLockupCalendarInputSchema,
  OpenbbSecEquityCatalystRowSchema,
  OpenbbSecForensicDiffInputSchema,
} from "./contracts/openbb-catalysts.ts";
import {
  buildIpoLockupCalendar,
  computeFomcDiff,
  computeSecForensicDiff,
  computeShortSqueezeDilution,
} from "./openbb-catalysts.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const NOW = new Date("2026-12-23T00:00:00Z");

const makeStatement = (
  overrides: Partial<OpenbbFomcStatementRow> = {}
): OpenbbFomcStatementRow => ({
  bodySha256: SHA_A,
  bodyText:
    "Recent indicators suggest economic activity expanded solidly. Inflation remains elevated and progress has stalled with upside inflation risks.",
  meetingDate: "2026-12-16",
  source: "federal_reserve",
  sourceUrl:
    "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
  targetRateHigh: 4.5,
  targetRateLow: 4.25,
  title: "Federal Reserve issues FOMC statement",
  updatedAt: NOW,
  wordCount: 20,
  ...overrides,
});

const makeDot = (
  overrides: Partial<OpenbbFomcDotPlotRow> = {}
): OpenbbFomcDotPlotRow => ({
  horizon: "2027",
  median: 3.9,
  meetingDate: "2026-12-16",
  rangeHigh: 4.4,
  rangeLow: 3.4,
  source: "federal_reserve",
  sourceUrl:
    "https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20261216.htm",
  updatedAt: NOW,
  variable: "fed_funds_rate",
  ...overrides,
});

const makeSection = (
  overrides: Partial<OpenbbSecForensicSectionRow> = {}
): OpenbbSecForensicSectionRow => ({
  accessionNumber: "0000320193-26-000026",
  auditorChangeHits: 0,
  cik: "320193",
  excerpt: "We face global supply chain risks in international markets.",
  filedOn: "2026-11-03",
  formType: "10-K",
  goingConcernHits: 0,
  liquidityStressHits: 0,
  materialWeaknessHits: 0,
  offBalanceSheetHits: 0,
  relatedPartyHits: 0,
  reportDate: "2026-09-26",
  restatementHits: 0,
  secInquiryHits: 0,
  sectionKey: "risk_factors",
  sectionSha256: SHA_A,
  source: "sec_edgar",
  sourceUrl:
    "https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl.htm",
  symbol: "AAPL",
  updatedAt: NOW,
  wordCount: 1000,
  ...overrides,
});

const makeFundamental = (
  overrides: Partial<OpenbbCompanyFundamentalRow> = {}
): OpenbbCompanyFundamentalRow => ({
  accessionNumber: "0000320193-26-000026",
  cik: "320193",
  filedOn: "2026-11-03",
  fiscalPeriod: "FY",
  fiscalYear: 2026,
  formType: "10-K",
  metric: "net_income",
  periodEnd: "2026-09-26",
  source: "sec_edgar",
  symbol: "AAPL",
  unit: "USD",
  updatedAt: NOW,
  value: 100_000_000,
  ...overrides,
});

const makeCatalyst = (
  overrides: Partial<OpenbbSecEquityCatalystRow> = {}
): OpenbbSecEquityCatalystRow => ({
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
  summary: "180-day IPO lockup expiration.",
  symbol: "EXMP",
  updatedAt: NOW,
  ...overrides,
});

describe("openbb catalyst contracts", () => {
  it("validates calendar dates, rate ranges, dot ranges, lockup pairs, and kind filters", () => {
    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Valid statement body.",
        meetingDate: "2026-02-30",
        source: "federal_reserve",
        sourceUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20260230a.htm",
        targetRateHigh: 4.5,
        targetRateLow: 4.25,
        title: "FOMC",
        wordCount: 3,
      }).success
    ).toBe(false);

    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Valid statement body.",
        meetingDate: "2026-13-01",
        source: "federal_reserve",
        sourceUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261301a.htm",
        targetRateHigh: 4.5,
        targetRateLow: 4.25,
        title: "FOMC",
        wordCount: 3,
      }).success
    ).toBe(false);

    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Valid statement body.",
        meetingDate: "2026-12-16",
        source: "federal_reserve",
        sourceUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
        targetRateHigh: null,
        targetRateLow: 4.25,
        title: "FOMC",
        wordCount: 3,
      }).success
    ).toBe(false);

    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Valid statement body.",
        meetingDate: "2026-12-16",
        source: "federal_reserve",
        sourceUrl:
          "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
        targetRateHigh: 4.0,
        targetRateLow: 4.5,
        title: "FOMC",
        wordCount: 3,
      }).success
    ).toBe(false);

    expect(
      OpenbbFomcDotPlotRowSchema.safeParse({
        horizon: "2027",
        median: 3.5,
        meetingDate: "2026-12-16",
        rangeHigh: 3.0,
        rangeLow: 4.0,
        source: "federal_reserve",
        sourceUrl:
          "https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20261216.htm",
        variable: "fed_funds_rate",
      }).success
    ).toBe(false);

    expect(
      OpenbbSecEquityCatalystRowSchema.safeParse({
        accessionNumber: "0001999999-26-000001",
        catalystKind: "ipo_lockup_expiry",
        cik: "1999999",
        companyName: "Example",
        eventDate: "2027-01-15",
        filedOn: "2026-07-19",
        formType: "424B4",
        lockupBasis: null,
        lockupDays: 180,
        offeringAmountUsd: null,
        sharesOffered: null,
        source: "sec_edgar",
        sourceUrl:
          "https://www.sec.gov/Archives/edgar/data/1999999/000199999926000001/d.htm",
        summary: null,
        symbol: "EXMP",
      }).success
    ).toBe(false);

    expect(
      OpenbbIpoLockupCalendarInputSchema.parse({
        kinds: "ipo_lockup_expiry, atm_offering",
        symbol: " exmp ",
      })
    ).toMatchObject({
      kinds: ["ipo_lockup_expiry", "atm_offering"],
      limit: 100,
      symbol: "EXMP",
    });

    expect(
      OpenbbIpoLockupCalendarInputSchema.parse({ kinds: "  ,  " })
    ).toMatchObject({ kinds: undefined, limit: 100 });

    expect(
      OpenbbIpoLockupCalendarInputSchema.parse({
        kinds: ["shelf_registration"],
      })
    ).toMatchObject({ kinds: ["shelf_registration"] });

    expect(
      OpenbbSecForensicDiffInputSchema.safeParse({ symbol: 123 }).success
    ).toBe(false);
  });
});

describe("computeFomcDiff", () => {
  it("handles empty input cleanly", () => {
    const out = computeFomcDiff([], []);
    expect(out.researchOnly).toBe(true);
    expect(out.statementDiff).toBeNull();
    expect(out.dotPlotShift).toBeNull();
    expect(out.note).toContain("fed-fomc-text");
  });

  it("computes hawkish statement diff and hawkish SEP dot-plot shift", () => {
    const prevStmt = makeStatement({
      bodyText:
        "Recent indicators suggest economic activity expanded solidly. Inflation made progress toward 2 percent and risks are roughly in balance.",
      meetingDate: "2026-11-05",
      targetRateHigh: 4.25,
      targetRateLow: 4.0,
      wordCount: 18,
    });
    const currStmt = makeStatement({
      meetingDate: "2026-12-16",
      targetRateHigh: 4.5,
      targetRateLow: 4.25,
      wordCount: 20,
    });

    const out = computeFomcDiff(
      [prevStmt, currStmt],
      [
        makeDot({ horizon: "2027", median: 3.4, meetingDate: "2026-09-16" }),
        makeDot({ horizon: "2027", median: 3.9, meetingDate: "2026-12-16" }),
        makeDot({
          horizon: "longer_run",
          median: 3.1,
          meetingDate: "2026-12-16",
          variable: "fed_funds_rate",
        }),
        makeDot({
          horizon: "2027",
          median: 2.3,
          meetingDate: "2026-12-16",
          variable: "core_pce_inflation",
        }),
      ]
    );

    expect(out.availableMeetings).toEqual(["2026-12-16", "2026-11-05"]);
    expect(out.statementDiff?.toneShift).toBe("hawkish");
    expect(out.statementDiff?.targetRateChangeBps).toBe(25);
    expect(out.statementDiff?.unchangedCount).toBe(1);
    expect(out.statementDiff?.addedSentences).toHaveLength(1);
    expect(out.statementDiff?.removedSentences).toHaveLength(1);
    expect(out.dotPlotShift?.stance).toBe("hawkish_shift");
    expect(out.dotPlotShift?.avgFedFundsShiftBps).toBe(50);
  });

  it("supports dovish shift, neutral/single statement, explicit date selection, and unchanged/insufficient dot plots", () => {
    const dovishCurr = makeStatement({
      bodyText:
        "Inflation eased and cooling labor conditions led the Committee to lower the target range.",
      meetingDate: "2026-12-16",
      targetRateHigh: null,
      targetRateLow: null,
    });
    const hawkPrev = makeStatement({
      bodyText:
        "Inflation remains elevated and tightening remains restrictive.",
      meetingDate: "2026-11-05",
      targetRateHigh: null,
      targetRateLow: null,
    });
    const outDovish = computeFomcDiff(
      [dovishCurr, hawkPrev],
      [
        makeDot({ horizon: "2027", median: 3.9, meetingDate: "2026-09-16" }),
        makeDot({ horizon: "2027", median: 3.5, meetingDate: "2026-12-16" }),
      ],
      { compareMeetingDate: "2026-11-05", meetingDate: "2026-12-16" }
    );
    expect(outDovish.statementDiff?.toneShift).toBe("dovish");
    expect(outDovish.statementDiff?.targetRateChangeBps).toBeNull();
    expect(outDovish.dotPlotShift?.stance).toBe("dovish_shift");

    const single = computeFomcDiff(
      [dovishCurr],
      [makeDot({ meetingDate: "2026-12-16" })]
    );
    expect(single.statementDiff?.toneShift).toBeNull();
    expect(single.statementDiff?.previousMeetingDate).toBeNull();
    expect(single.dotPlotShift?.stance).toBe("insufficient_data");

    const unchanged = computeFomcDiff(
      [dovishCurr],
      [
        makeDot({ horizon: "2027", median: 3.5, meetingDate: "2026-09-16" }),
        makeDot({ horizon: "2027", median: 3.5, meetingDate: "2026-12-16" }),
      ]
    );
    expect(unchanged.dotPlotShift?.stance).toBe("unchanged");

    // Historical meetingDate before all stored SEPs yields null statementDiff & null dotPlotShift
    const preHistory = computeFomcDiff(
      [dovishCurr],
      [
        makeDot({ horizon: "2027", median: 3.5, meetingDate: "2026-09-16" }),
        makeDot({ horizon: "2027", median: 3.5, meetingDate: "2026-12-16" }),
      ],
      { compareMeetingDate: "2024-01-01", meetingDate: "2025-01-01" }
    );
    expect(preHistory.statementDiff).toBeNull();
    expect(preHistory.dotPlotShift).toBeNull();

    // Explicit meetingDate with compareMeetingDate before all stored SEPs gives null prevSepDate
    const noPriorSep = computeFomcDiff(
      [dovishCurr],
      [makeDot({ horizon: "2027", median: 3.5, meetingDate: "2026-12-16" })],
      { compareMeetingDate: "2025-01-01", meetingDate: "2026-12-16" }
    );
    expect(noPriorSep.dotPlotShift?.previousMeetingDate).toBeNull();
  });
});

describe("computeSecForensicDiff", () => {
  it("reports insufficient_data when neither sections nor fundamentals exist", () => {
    const out = computeSecForensicDiff("AAPL", null, [], []);
    expect(out.severity).toBe("insufficient_data");
    expect(out.forensicRiskScore).toBe(0);
    expect(out.currentFiling).toBeNull();
  });

  it("scores new & persistent red flags, risk expansion, Sloan accruals, and YoY dilution", () => {
    const prevRisk = makeSection({
      accessionNumber: "0000320193-25-000020",
      excerpt: "We face global supply chain risks in international markets.",
      filedOn: "2025-11-01",
      relatedPartyHits: 1,
      sectionKey: "risk_factors",
      sectionSha256: SHA_A,
      wordCount: 1000,
    });
    const currRisk = makeSection({
      accessionNumber: "0000320193-26-000026",
      excerpt:
        "We face global supply chain risks in international markets. New covenant breach and related-party risks emerged.",
      filedOn: "2026-11-03",
      liquidityStressHits: 2,
      relatedPartyHits: 2,
      sectionKey: "risk_factors",
      sectionSha256: SHA_B,
      wordCount: 1300,
    });
    const currControls = makeSection({
      accessionNumber: "0000320193-26-000026",
      filedOn: "2026-11-03",
      goingConcernHits: 1,
      materialWeaknessHits: 1,
      sectionKey: "auditor_controls",
      sectionSha256: SHA_B,
      wordCount: 500,
    });

    const fundamentals: OpenbbCompanyFundamentalRow[] = [
      makeFundamental({ metric: "net_income", value: 80_000_000 }),
      makeFundamental({ metric: "operating_cash_flow", value: 10_000_000 }),
      makeFundamental({ metric: "total_assets", value: 500_000_000 }),
      makeFundamental({ metric: "cash_and_equivalents", value: 50_000_000 }),
      makeFundamental({ metric: "long_term_debt", value: 100_000_000 }),
      makeFundamental({
        metric: "shares_outstanding",
        periodEnd: "2026-09-26",
        unit: "shares",
        value: 120_000_000,
      }),
      makeFundamental({
        metric: "shares_outstanding",
        periodEnd: "2025-09-27",
        unit: "shares",
        value: 100_000_000,
      }),
    ];

    const out = computeSecForensicDiff(
      "AAPL",
      "10-K",
      [prevRisk, currRisk, currControls],
      fundamentals
    );
    expect(out.severity).toBe("high");
    expect(out.forensicRiskScore).toBeGreaterThanOrEqual(60);
    expect(out.quantitativeChecks.accrualsFlag).toBe(true);
    expect(out.quantitativeChecks.cashToDebtRatio).toBe(0.5);
    expect(out.quantitativeChecks.shareDilutionYoYPct).toBe(20);
    expect(out.redFlags.some((f) => f.code === "risk_factors:expansion")).toBe(
      true
    );
    expect(out.redFlags.some((f) => f.code === "xbrl:high_accruals")).toBe(
      true
    );
    expect(out.redFlags.some((f) => f.code === "xbrl:share_dilution")).toBe(
      true
    );
  });

  it("covers low, moderate, elevated severities, unchanged sections, resolved hits, and never a comparison across forms", () => {
    // Low severity: clean filing + clean quarterly fundamentals
    const clean1 = makeSection({
      accessionNumber: "0000320193-26-000026",
      filedOn: "2026-11-03",
      formType: "10-Q",
      sectionKey: "mda",
      sectionSha256: SHA_A,
      wordCount: 500,
    });
    const cleanPrev = makeSection({
      accessionNumber: "0000320193-26-000010",
      filedOn: "2026-08-03",
      formType: "10-Q",
      offBalanceSheetHits: 1,
      sectionKey: "mda",
      sectionSha256: SHA_A,
      wordCount: 0,
    });
    const otherSections = [clean1, cleanPrev].flatMap((row) => [
      { ...row, offBalanceSheetHits: 0, sectionKey: "risk_factors" as const },
      {
        ...row,
        offBalanceSheetHits: 0,
        sectionKey: "auditor_controls" as const,
      },
    ]);
    const lowOut = computeSecForensicDiff(
      "AAPL",
      null,
      [clean1, cleanPrev, ...otherSections],
      [
        makeFundamental({
          formType: "10-Q",
          metric: "net_income",
          value: 10_000_000,
        }),
      ]
    );
    expect(lowOut.severity).toBe("low");
    expect(lowOut.previousFiling?.accessionNumber).toBe("0000320193-26-000010");
    expect(lowOut.missingSections).toEqual([]);
    expect(
      lowOut.sectionDiffs.find((item) => item.sectionKey === "mda")
        ?.redFlagDeltas[0]?.delta
    ).toBe(-1);

    // A section that was not read can hide a flag: no "low" verdict.
    const unread = computeSecForensicDiff("AAPL", null, [clean1], []);
    expect(unread.severity).toBe("insufficient_data");
    expect(unread.missingSections).toEqual([
      "risk_factors",
      "auditor_controls",
    ]);
    expect(unread.note).toContain("Not read in this filing: risk_factors");

    // The first 10-K of a company has only 10-Qs before it: nothing to compare.
    const crossForm = computeSecForensicDiff(
      "AAPL",
      null,
      [
        makeSection({ wordCount: 30_000 }),
        makeSection({
          accessionNumber: "0000320193-26-000010",
          filedOn: "2026-08-03",
          formType: "10-Q",
          wordCount: 100,
        }),
      ],
      []
    );
    expect(crossForm.previousFiling).toBeNull();
    expect(crossForm.redFlags).toEqual([]);

    // Moderate severity (15..34)
    const modOut = computeSecForensicDiff(
      "AAPL",
      "10-K",
      [makeSection({ restatementHits: 1 })],
      []
    );
    expect(modOut.severity).toBe("moderate");

    // Elevated severity (35..59)
    const elevOut = computeSecForensicDiff(
      "AAPL",
      "10-K",
      [
        makeSection({
          materialWeaknessHits: 1,
          secInquiryHits: 1,
          auditorChangeHits: 1,
        }),
      ],
      []
    );
    expect(elevOut.severity).toBe("elevated");
  });
});

describe("buildIpoLockupCalendar", () => {
  it("handles empty list and classifies all urgency buckets", () => {
    const empty = buildIpoLockupCalendar([], "2026-12-23");
    expect(empty.items).toHaveLength(0);
    expect(empty.note).toContain("sec-equity-catalysts");

    const rows: OpenbbSecEquityCatalystRow[] = [
      makeCatalyst({
        accessionNumber: "0001999999-26-000001",
        catalystKind: "ipo_lockup_expiry",
        eventDate: "2026-12-28",
      }), // imminent_7d (+5)
      makeCatalyst({
        accessionNumber: "0001999999-26-000002",
        catalystKind: "atm_offering",
        eventDate: "2027-01-10",
      }), // upcoming_30d (+18)
      makeCatalyst({
        accessionNumber: "0001999999-26-000003",
        catalystKind: "shelf_registration",
        eventDate: "2027-02-20",
      }), // upcoming_90d (+59)
      makeCatalyst({
        accessionNumber: "0001999999-26-000004",
        catalystKind: "secondary_offering",
        eventDate: "2027-06-01",
      }), // beyond_90d
      makeCatalyst({
        accessionNumber: "0001999999-26-000005",
        catalystKind: "resale_registration",
        eventDate: "2026-12-01",
      }), // passed
      makeCatalyst({
        accessionNumber: "0001999999-26-000006",
        catalystKind: "ipo_lockup_expiry",
        eventDate: null,
      }), // undated
    ];
    const cal = buildIpoLockupCalendar(rows, "2026-12-23");
    expect(cal.items.map((item) => item.urgency)).toEqual([
      "imminent_7d",
      "upcoming_30d",
      "upcoming_90d",
      "beyond_90d",
      "passed",
      "undated",
    ]);
    expect(cal.countsByKind.ipo_lockup_expiry).toBe(2);
    expect(cal.countsByKind.atm_offering).toBe(1);
  });
});

describe("computeShortSqueezeDilution", () => {
  it("reports insufficient_data when no signals are stored", () => {
    const out = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [],
      ftd: [],
      fundamentals: [],
      shortInterest: [],
      shortVolume: [],
      symbol: "NONE",
    });
    expect(out.quadrant).toBe("insufficient_data");
    expect(out.confidence).toBe("insufficient");
    expect(out.squeezeScore).toBeNull();
    expect(out.dilutionScore).toBeNull();
    expect(out.squeezeBand).toBe("insufficient_data");
    expect(out.dilutionBand).toBe("insufficient_data");
    expect(out.noSharesNote).toContain("does not open share positions");
  });

  it("scores high squeeze capped by high dilution (all 7 signals, high confidence)", () => {
    const shortInterest: OpenbbShortInterestRow[] = [
      {
        avgDailyVolume: 2_000_000,
        daysToCover: 12,
        previousShortInterest: 20_000_000,
        settlementDate: "2026-12-15",
        shortInterest: 24_000_000,
        symbol: "EXMP",
      },
    ];
    const shortVolume: OpenbbShortVolumeRow[] = [
      {
        date: "2026-12-22",
        shortExemptVolume: 1000,
        shortVolume: 700_000,
        symbol: "EXMP",
        totalVolume: 1_000_000,
      },
      {
        date: "2026-12-21",
        shortExemptVolume: 1000,
        shortVolume: 650_000,
        symbol: "EXMP",
        totalVolume: 1_000_000,
      },
    ];
    const ftd: OpenbbFtdRow[] = [
      {
        cusip: "123456789",
        price: 10,
        quantity: 600_000,
        settlementDate: "2026-12-15",
        symbol: "EXMP",
      },
    ];
    const fundamentals: OpenbbCompanyFundamentalRow[] = [
      makeFundamental({
        formType: "10-Q",
        metric: "shares_outstanding",
        periodEnd: "2026-09-30",
        symbol: "EXMP",
        unit: "shares",
        value: 100_000_000,
      }),
      makeFundamental({
        formType: "10-Q",
        metric: "shares_outstanding",
        periodEnd: "2025-09-30",
        symbol: "EXMP",
        unit: "shares",
        value: 75_000_000,
      }),
      makeFundamental({
        formType: "10-Q",
        metric: "cash_and_equivalents",
        periodEnd: "2026-09-30",
        symbol: "EXMP",
        value: 10_000_000,
      }),
      makeFundamental({
        formType: "10-Q",
        metric: "operating_cash_flow",
        periodEnd: "2026-09-30",
        symbol: "EXMP",
        value: -10_000_000,
      }),
    ];
    const catalysts: OpenbbSecEquityCatalystRow[] = [
      makeCatalyst({
        accessionNumber: "0001999999-26-000001",
        catalystKind: "atm_offering",
        eventDate: "2026-11-10",
        filedOn: "2026-11-10",
        formType: "424B5",
      }),
      makeCatalyst({
        accessionNumber: "0001999999-26-000002",
        catalystKind: "ipo_lockup_expiry",
        eventDate: "2027-01-05",
        filedOn: "2026-07-09",
        formType: "424B4",
      }),
    ];

    const out = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts,
      ftd,
      fundamentals,
      shortInterest,
      shortVolume,
      symbol: "EXMP",
    });

    expect(out.confidence).toBe("high");
    expect(out.quadrant).toBe("squeeze_capped_by_dilution");
    expect(out.squeezeBand).toBe("high");
    expect(out.dilutionBand).toBe("high");
    expect(out.metrics.shortInterestPctShares).toBe(24);
    expect(out.metrics.shortInterestChangePct).toBe(20);
    expect(out.metrics.impliedCashRunwayMonths).toBe(3);
    expect(out.metrics.upcomingLockupDays).toBe(13);
  });

  it("covers squeeze_with_low_dilution, dilution_overhang, quiet, and partial runway/lockup tiers", () => {
    // 1. squeeze_with_low_dilution (positive OCF, no active shelf, high squeeze)
    const sqLow = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [
        makeCatalyst({
          catalystKind: "ipo_lockup_expiry",
          eventDate: "2027-06-01", // > 90d -> 4 pts
          filedOn: "2026-12-01",
        }),
      ],
      ftd: [
        {
          cusip: "123456789",
          price: null,
          quantity: 400_000,
          settlementDate: "2026-12-10",
          symbol: "SQZ",
        },
      ],
      fundamentals: [
        makeFundamental({
          metric: "cash_and_equivalents",
          symbol: "SQZ",
          value: 500_000_000,
        }),
        makeFundamental({
          metric: "operating_cash_flow",
          symbol: "SQZ",
          value: 100_000_000,
        }),
      ],
      shortInterest: [
        {
          avgDailyVolume: 500_000,
          daysToCover: 8,
          previousShortInterest: null,
          settlementDate: "2026-12-15",
          shortInterest: 4_000_000,
          symbol: "SQZ",
        },
        {
          avgDailyVolume: 500_000,
          daysToCover: 7,
          previousShortInterest: null,
          settlementDate: "2026-11-30",
          shortInterest: 4_500_000,
          symbol: "SQZ",
        },
      ],
      shortVolume: [],
      symbol: "SQZ",
    });
    expect(sqLow.quadrant).toBe("squeeze_with_low_dilution");
    expect(sqLow.squeezeBand).toBe("high");
    expect(sqLow.dilutionBand).toBe("low");

    // 2. dilution_overhang (active shelf + 60d lockup + 10m runway, low squeeze)
    const dilOnly = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [
        makeCatalyst({
          accessionNumber: "0001999999-26-000011",
          catalystKind: "shelf_registration",
          eventDate: "2026-11-01",
          filedOn: "2026-11-01",
          formType: "S-3",
        }),
        makeCatalyst({
          accessionNumber: "0001999999-26-000012",
          catalystKind: "ipo_lockup_expiry",
          eventDate: "2027-02-15", // 54d -> 12 pts
          filedOn: "2026-08-19",
          formType: "424B4",
        }),
      ],
      ftd: [],
      fundamentals: [
        makeFundamental({
          metric: "cash_and_equivalents",
          symbol: "DIL",
          value: 10_000_000,
        }),
        makeFundamental({
          metric: "operating_cash_flow",
          symbol: "DIL",
          value: -12_000_000, // 10 months runway -> 14 pts
        }),
      ],
      shortInterest: [
        {
          avgDailyVolume: 5_000_000,
          daysToCover: 1,
          previousShortInterest: null,
          settlementDate: "2026-12-15",
          shortInterest: 5_000_000,
          symbol: "DIL",
        },
      ],
      shortVolume: [
        {
          date: "2026-12-15",
          shortExemptVolume: 0,
          shortVolume: 300_000,
          symbol: "DIL",
          totalVolume: 1_000_000,
        },
      ],
      symbol: "DIL",
    });
    expect(dilOnly.squeezeBand).toBe("low");
    expect(dilOnly.quadrant).toBe("dilution_overhang");
    expect(dilOnly.dilutionBand).toBe("elevated");

    // 3. quiet (moderate squeeze 25, moderate dilution 18m runway + flat shares)
    const quiet = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [],
      ftd: [],
      fundamentals: [
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2026-09-26",
          symbol: "QET",
          unit: "shares",
          value: 100_000_000,
        }),
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2025-09-27",
          symbol: "QET",
          unit: "shares",
          value: 100_000_000,
        }),
        makeFundamental({
          metric: "cash_and_equivalents",
          symbol: "QET",
          value: 18_000_000,
        }),
        makeFundamental({
          metric: "operating_cash_flow",
          symbol: "QET",
          value: -12_000_000, // 18m runway -> 6 pts
        }),
      ],
      shortInterest: [
        {
          avgDailyVolume: 1_000_000,
          daysToCover: 3,
          previousShortInterest: 3_000_000,
          settlementDate: "2026-12-15",
          shortInterest: 3_000_000,
          symbol: "QET",
        },
      ],
      shortVolume: [],
      symbol: "QET",
    });
    expect(quiet.quadrant).toBe("quiet");
    expect(quiet.squeezeBand).toBe("moderate");

    // 4. Long cash runway (> 24 months -> 0 pts)
    const longRunway = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [],
      ftd: [],
      fundamentals: [
        makeFundamental({
          metric: "cash_and_equivalents",
          symbol: "LNG",
          value: 40_000_000,
        }),
        makeFundamental({
          metric: "operating_cash_flow",
          symbol: "LNG",
          value: -12_000_000, // 40m runway -> 0 pts
        }),
      ],
      shortInterest: [],
      shortVolume: [],
      symbol: "LNG",
    });
    // One XBRL signal alone gives no score; its factor stays visible.
    expect(longRunway.dilutionScore).toBeNull();
    expect(longRunway.metrics.impliedCashRunwayMonths).toBe(40);
    // Unmeasured squeeze cannot claim 'quiet'
    expect(longRunway.quadrant).toBe("insufficient_data");

    // Offerings alone (unmeasured squeeze) still flag dilution_overhang
    const highDilAlone = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [
        makeCatalyst({
          catalystKind: "atm_offering",
          eventDate: "2026-11-01",
          filedOn: "2026-11-01",
          formType: "424B5",
        }),
        makeCatalyst({
          accessionNumber: "0001999999-26-000002",
          catalystKind: "shelf_registration",
          eventDate: "2026-10-01",
          filedOn: "2026-10-01",
          formType: "S-3",
        }),
      ],
      ftd: [],
      fundamentals: [],
      shortInterest: [],
      shortVolume: [],
      symbol: "ATMO",
    });
    expect(highDilAlone.quadrant).toBe("dilution_overhang");

    // High squeeze alone (unmeasured dilution) must NOT claim squeeze_with_low_dilution
    const highSqzAlone = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [],
      ftd: [],
      fundamentals: [],
      shortInterest: [
        {
          avgDailyVolume: 500_000,
          daysToCover: 12,
          previousShortInterest: null,
          settlementDate: "2026-12-15",
          shortInterest: 6_000_000,
          symbol: "NOSC",
        },
      ],
      shortVolume: [
        {
          date: "2026-12-15",
          shortExemptVolume: 0,
          shortVolume: 700_000,
          symbol: "NOSC",
          totalVolume: 1_000_000,
        },
      ],
      symbol: "NOSC",
    });
    expect(highSqzAlone.squeezeScore).toBe(100);
    expect(highSqzAlone.dilutionScore).toBeNull();
    expect(highSqzAlone.quadrant).toBe("insufficient_data");
  });
});

describe("openbb-catalysts boundary edge cases", () => {
  it("caps sentence diffs at 25 added and 25 removed sentences", () => {
    const prevBody = Array.from(
      { length: 30 },
      (_, i) => `Previous sentence number ${i + 1} was removed from statement.`
    ).join(" ");
    const currBody = Array.from(
      { length: 30 },
      (_, i) => `Current sentence number ${i + 1} was added to statement.`
    ).join(" ");
    const out = computeFomcDiff(
      [
        makeStatement({ bodyText: currBody, meetingDate: "2026-12-16" }),
        makeStatement({ bodyText: prevBody, meetingDate: "2026-11-05" }),
      ],
      []
    );
    expect(out.statementDiff?.addedSentences).toHaveLength(25);
    expect(out.statementDiff?.removedSentences).toHaveLength(25);
    expect(out.statementDiff?.addedCount).toBe(30);
    expect(out.statementDiff?.removedCount).toBe(30);
  });

  it("handles forensic tie-break on same filedOn, single new hit vs decreasing persistent hit, and missing prior shares", () => {
    const f1 = makeSection({
      accessionNumber: "0000320193-26-000030",
      filedOn: "2026-11-03",
      liquidityStressHits: 1, // NEW single hit (singular 'hit')
      relatedPartyHits: 1, // persistent hit that decreased (2 -> 1, negative delta)
      sectionKey: "risk_factors",
      sectionSha256: SHA_B,
    });
    const f2 = makeSection({
      accessionNumber: "0000320193-26-000020",
      filedOn: "2026-11-03", // same filedOn -> accession tie-break
      liquidityStressHits: 0,
      relatedPartyHits: 2,
      sectionKey: "risk_factors",
      sectionSha256: SHA_A,
    });
    const out = computeSecForensicDiff(
      "AAPL",
      "10-K",
      [f2, f1],
      [
        // Single shares period with no prior period >= 270 days earlier
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2026-09-26",
          unit: "shares",
          value: 100_000_000,
        }),
      ]
    );
    expect(out.currentFiling?.accessionNumber).toBe("0000320193-26-000030");
    expect(out.quantitativeChecks.shareDilutionYoYPct).toBeNull();
    expect(out.redFlags.some((f) => f.detail.includes("delta -1"))).toBe(true);
    expect(out.redFlags.some((f) => f.detail.includes("(1 hit)"))).toBe(true);
  });

  it("handles declining SI%, no prior SI%, negative YoY share growth, missing prior shares, and multiple lockups", () => {
    // Declining SI%, negative share growth, 2 upcoming lockups
    const out1 = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [
        makeCatalyst({
          accessionNumber: "0001999999-26-000020",
          catalystKind: "ipo_lockup_expiry",
          eventDate: "2027-02-01",
        }),
        makeCatalyst({
          accessionNumber: "0001999999-26-000021",
          catalystKind: "ipo_lockup_expiry",
          eventDate: "2027-01-10",
        }),
      ],
      ftd: [],
      fundamentals: [
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2026-09-26",
          symbol: "BUYB",
          unit: "shares",
          value: 90_000_000,
        }),
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2025-09-27",
          symbol: "BUYB",
          unit: "shares",
          value: 100_000_000,
        }),
      ],
      shortInterest: [
        {
          avgDailyVolume: 1_000_000,
          daysToCover: 4,
          previousShortInterest: 15_000_000,
          settlementDate: "2026-12-15",
          shortInterest: 12_000_000,
          symbol: "BUYB",
        },
      ],
      shortVolume: [],
      symbol: "BUYB",
    });
    expect(out1.metrics.shortInterestChangePct).toBe(-20);
    expect(out1.metrics.shareCountYoYGrowthPct).toBe(-10);
    expect(out1.metrics.upcomingLockupDays).toBe(18);

    // SI% of shares with NO previousShortInterest, and 2 share rows < 270 days apart
    const out2 = computeShortSqueezeDilution({
      asOfDate: "2026-12-23",
      catalysts: [],
      ftd: [],
      fundamentals: [
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2026-09-30",
          symbol: "ONEP",
          unit: "shares",
          value: 100_000_000,
        }),
        makeFundamental({
          metric: "shares_outstanding",
          periodEnd: "2026-06-30",
          symbol: "ONEP",
          unit: "shares",
          value: 99_000_000,
        }),
      ],
      shortInterest: [
        {
          avgDailyVolume: 1_000_000,
          daysToCover: 2,
          previousShortInterest: null,
          settlementDate: "2026-12-15",
          shortInterest: 10_000_000,
          symbol: "ONEP",
        },
      ],
      shortVolume: [],
      symbol: "ONEP",
    });
    expect(out2.metrics.shortInterestChangePct).toBeNull();
    expect(out2.metrics.shareCountYoYGrowthPct).toBeNull();
  });
});

describe("review regression checks", () => {
  it("rejects PG int4 overflow, NUL bytes, and non-ASCII URLs in catalyst schemas", () => {
    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Has\u0000nul byte",
        meetingDate: "2026-12-16",
        source: "federal_reserve",
        sourceUrl: "https://www.federalreserve.gov/a.htm",
        targetRateHigh: null,
        targetRateLow: null,
        title: "FOMC",
        wordCount: 3,
      }).success
    ).toBe(false);

    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Valid body",
        meetingDate: "2026-12-16",
        source: "federal_reserve",
        sourceUrl: "https://www.federalreserve.gov/é.htm",
        targetRateHigh: null,
        targetRateLow: null,
        title: "FOMC",
        wordCount: 3,
      }).success
    ).toBe(false);

    expect(
      OpenbbFomcStatementRowSchema.safeParse({
        bodySha256: SHA_A,
        bodyText: "Valid body",
        meetingDate: "2026-12-16",
        source: "federal_reserve",
        sourceUrl: "https://www.federalreserve.gov/a.htm",
        targetRateHigh: null,
        targetRateLow: null,
        title: "FOMC",
        wordCount: 2_147_483_648,
      }).success
    ).toBe(false);
  });

  it("returns insufficient_data when forensic sections are absent even if clean XBRL fundamentals exist, and omits delta when no prior section exists", () => {
    const cleanXbrlOnly = computeSecForensicDiff(
      "AAPL",
      null,
      [],
      [makeFundamental({ metric: "net_income", value: 100_000_000 })]
    );
    expect(cleanXbrlOnly.severity).toBe("insufficient_data");

    const singleFilingFlag = computeSecForensicDiff(
      "AAPL",
      "10-K",
      [makeSection({ materialWeaknessHits: 2 })],
      []
    );
    expect(singleFilingFlag.redFlags[0]?.detail).toContain(
      "no prior section to compare"
    );
  });
});

const fundamentalShares = (
  points: Readonly<Record<string, number>>
): OpenbbCompanyFundamentalRow[] =>
  Object.entries(points).map(([periodEnd, value]) =>
    makeFundamental({
      filedOn: periodEnd,
      metric: "shares_outstanding",
      periodEnd,
      unit: "shares",
      value,
    })
  );

const split = (
  exDate: string,
  splitNumerator: number | null,
  splitDenominator: number | null = 1
): OpenbbCorporateActionRow => ({
  actionType: "split",
  amount: splitNumerator ?? 0,
  currency: null,
  exDate,
  source: "yahoo",
  splitDenominator,
  splitNumerator,
  symbol: "EXMP",
  updatedAt: NOW,
});

const score = (
  overrides: Partial<Parameters<typeof computeShortSqueezeDilution>[0]> = {}
) =>
  computeShortSqueezeDilution({
    asOfDate: "2026-12-23",
    catalysts: [],
    ftd: [],
    fundamentals: [],
    shortInterest: [],
    shortVolume: [],
    symbol: "EXMP",
    ...overrides,
  });

describe("findings on live data, 2026-12-25", () => {
  it("measures share growth over one year, not over three quarters", () => {
    const quarters = fundamentalShares({
      "2025-09-30": 100_000_000,
      "2025-12-31": 110_000_000,
      "2026-03-31": 113_000_000,
      "2026-09-30": 121_000_000,
    });
    expect(
      score({ fundamentals: quarters }).metrics.shareCountYoYGrowthPct
    ).toBe(21);
    // Nearest to 365 days wins inside the window.
    expect(
      score({
        fundamentals: fundamentalShares({
          "2025-08-31": 90_000_000,
          "2025-09-28": 100_000_000,
          "2025-10-30": 105_000_000,
          "2026-09-30": 121_000_000,
        }),
      }).metrics.shareCountYoYGrowthPct
    ).toBe(21);
  });

  it("does not read a stock split as dilution", () => {
    const tenForOne = fundamentalShares({
      "2025-09-30": 100_000_000,
      "2026-09-30": 1_020_000_000,
    });
    const stored = score({
      fundamentals: tenForOne,
      splits: [split("2026-06-10", 10), split("2024-06-10", 4)],
    });
    expect(stored.metrics.shareCountYoYGrowthPct).toBe(2);
    // The split is not stored: the change is unknown, not +900%.
    const unknown = score({ fundamentals: tenForOne });
    expect(unknown.metrics.shareCountYoYGrowthPct).toBeNull();
    expect(unknown.missingSignals).toContain("sec_xbrl_share_growth");
    // Rows without a usable ratio change nothing.
    expect(
      score({
        fundamentals: tenForOne,
        splits: [split("2026-06-10", null), split("2026-06-10", 10, 0)],
      }).metrics.shareCountYoYGrowthPct
    ).toBeNull();
    // A reverse split does not hide real dilution: 1-for-10, then +40% shares.
    expect(
      score({
        fundamentals: fundamentalShares({
          "2025-09-30": 100_000_000,
          "2026-09-30": 14_000_000,
        }),
        splits: [split("2026-02-10", 1, 10)],
      }).metrics.shareCountYoYGrowthPct
    ).toBe(40);
    expect(
      computeSecForensicDiff("EXMP", null, [], tenForOne, [
        split("2026-06-10", 10),
      ]).quantitativeChecks.shareDilutionYoYPct
    ).toBe(2);
  });

  it("takes a filed count in the shares of its filing day", () => {
    // LRCX: the 2024-09-29 count, filed after the 10:1 split of 2024-10-03, is already post-split.
    const lrcx = [
      makeFundamental({
        filedOn: "2024-10-28",
        metric: "shares_outstanding",
        periodEnd: "2024-09-29",
        value: 1_291_958_000,
      }),
      makeFundamental({
        filedOn: "2023-10-27",
        metric: "shares_outstanding",
        periodEnd: "2023-09-24",
        value: 131_800_000,
      }),
    ];
    const out = score({
      asOfDate: "2024-12-01",
      ftd: [
        {
          cusip: "512807306",
          price: 700,
          quantity: 129_196,
          settlementDate: "2024-10-30",
          symbol: "LRCX",
        },
      ],
      fundamentals: lrcx,
      shortInterest: [
        {
          avgDailyVolume: 10_000_000,
          daysToCover: 3,
          previousShortInterest: null,
          settlementDate: "2024-11-15",
          shortInterest: 30_000_000,
          symbol: "LRCX",
        },
      ],
      splits: [split("2024-10-03", 10)],
    });
    expect(out.metrics.shortInterestPctShares).toBe(2.32);
    expect(out.metrics.shareCountYoYGrowthPct).toBe(-1.98);
  });

  it("keeps fails and short positions from before a reverse split in their own shares", () => {
    const position = {
      avgDailyVolume: 100_000,
      daysToCover: 1,
      previousShortInterest: null,
      settlementDate: "2026-12-15",
      shortInterest: 50_000,
      symbol: "EXMP",
    };
    const out = score({
      ftd: [
        {
          cusip: "123456789",
          price: 1,
          quantity: 20_000,
          settlementDate: "2026-12-01",
          symbol: "EXMP",
        },
      ],
      fundamentals: fundamentalShares({ "2026-09-30": 100_000_000 }),
      shortInterest: [
        position,
        {
          ...position,
          settlementDate: "2026-11-30",
          shortInterest: 1_000_000,
        },
      ],
      splits: [split("2026-12-10", 1, 20)],
    });
    // 20,000 of 100M shares is 0.02%, not 0.4% of the 5M shares after the split.
    expect(out.factors.find((f) => f.code === "sec:ftd_pressure")?.points).toBe(
      1
    );
    // 1,000,000 before the split are 50,000 now: unchanged, not -95%.
    expect(out.metrics.shortInterestChangePct).toBe(0);
    // The split basis of FINRA's own previous figure is not known.
    expect(
      score({
        shortInterest: [{ ...position, previousShortInterest: 1_000_000 }],
        splits: [split("2026-12-10", 1, 20)],
      }).metrics.shortInterestChangePct
    ).toBeNull();
  });

  it("takes a count filed after a reverse split back to a settlement day before it", () => {
    const filed = (filedOn: string, value: number) =>
      score({
        ftd: [
          {
            cusip: "123456789",
            price: 1,
            quantity: 20_000,
            settlementDate: "2026-11-09",
            symbol: "EXMP",
          },
        ],
        fundamentals: [
          makeFundamental({
            filedOn,
            metric: "shares_outstanding",
            periodEnd: "2026-09-30",
            value,
          }),
        ],
        shortInterest: [
          {
            avgDailyVolume: 1_000_000,
            daysToCover: 1,
            previousShortInterest: null,
            settlementDate: "2026-11-09",
            shortInterest: 10_000_000,
            symbol: "EXMP",
          },
        ],
        splits: [split("2026-11-10", 1, 20)],
      });
    const after = filed("2026-11-20", 5_000_000);
    expect(after.metrics.shortInterestPctShares).toBe(10);
    expect(after.squeezeScore).toBe(
      filed("2026-11-01", 100_000_000).squeezeScore
    );
  });

  it("puts short interest and fails on the share count of their own day", () => {
    const out = score({
      ftd: [
        {
          cusip: "123456789",
          price: 10,
          quantity: 1_000_000,
          settlementDate: "2026-12-10",
          symbol: "EXMP",
        },
        {
          cusip: "123456789",
          price: 10,
          quantity: 900_000,
          settlementDate: "2026-12-11",
          symbol: "EXMP",
        },
      ],
      fundamentals: fundamentalShares({ "2026-09-30": 100_000_000 }),
      shortInterest: [
        {
          avgDailyVolume: 1_000_000,
          daysToCover: 5,
          previousShortInterest: null,
          settlementDate: "2026-12-15",
          shortInterest: 50_000_000,
          symbol: "EXMP",
        },
      ],
      splits: [split("2026-11-20", 10)],
    });
    expect(out.metrics.shortInterestPctShares).toBe(5);
    // Outstanding balances: the peak day, not the sum of days.
    expect(out.metrics.recentFtdPeakValueUsd).toBe(10_000_000);
    const zeroShares = score({
      fundamentals: fundamentalShares({ "2026-09-30": 0 }),
    });
    expect(zeroShares.metrics.shortInterestPctShares).toBeNull();
  });

  it("never lowers the dilution score for a coming lockup", () => {
    const atm = makeCatalyst({
      catalystKind: "atm_offering",
      eventDate: "2026-11-01",
      filedOn: "2026-11-01",
      formType: "424B5",
    });
    const lockup = makeCatalyst({
      accessionNumber: "0001999999-26-000002",
      eventDate: "2027-04-22",
    });
    const alone = score({ catalysts: [atm] }).dilutionScore ?? 0;
    const both = score({ catalysts: [atm, lockup] }).dilutionScore ?? 0;
    expect(both).toBeGreaterThan(alone);
  });

  it("does not score offering filings as checked when only IPO prospectuses are stored", () => {
    // The market-wide IPO scan stores 424B4 rows of any company; S-3 and 424B5 only of tracked stocks.
    const lockup = makeCatalyst({ eventDate: "2027-01-05" });
    const cash = [
      makeFundamental({ metric: "cash_and_equivalents", value: 10_000_000 }),
      makeFundamental({ metric: "operating_cash_flow", value: -12_000_000 }),
    ];

    const alone = score({ catalysts: [lockup] });
    expect(alone.availableSignals).toEqual(["sec_ipo_lockup"]);
    expect(alone.missingSignals).toContain("sec_equity_catalysts");
    expect(alone.metrics.activeShelfOrAtmCount).toBeNull();
    expect(alone.note).toMatch(
      /^No stored S-3 or 424B5 .* EXMP: .* Offerings are not scored\.$/u
    );
    // The lockup stays visible, but it is one signal: no score.
    expect(alone.metrics.upcomingLockupDays).toBe(13);
    expect(alone.factors.map((f) => f.code)).toEqual(["sec:upcoming_lockup"]);
    expect(alone.dilutionScore).toBeNull();
    expect(alone.dilutionBand).toBe("insufficient_data");

    // Lockup 20 of 20 and a 10-month runway 14 of 20; the 40 offering points do not count.
    const withCash = score({ catalysts: [lockup], fundamentals: cash });
    expect(withCash.dilutionScore).toBe(85);
    expect(withCash.quadrant).toBe("dilution_overhang");
    expect(withCash.confidence).toBe("partial");

    // A lockup that has ended, or has no date yet (SPAC), is no second signal.
    for (const eventDate of ["2026-12-01", null]) {
      const out = score({
        catalysts: [makeCatalyst({ eventDate })],
        fundamentals: cash,
      });
      expect(out.dilutionScore).toBeNull();
      expect(out.quadrant).toBe("insufficient_data");
      expect(out.availableSignals).toEqual(["sec_xbrl_cash_runway"]);
    }

    // Two XBRL signals score without it: 0 of 20 lockup, 17 of 20 growth, 14 of 20 runway.
    const xbrl = score({
      catalysts: [makeCatalyst({ eventDate: "2026-12-01" })],
      fundamentals: [
        ...cash,
        ...fundamentalShares({
          "2025-09-30": 100_000_000,
          "2026-09-30": 121_000_000,
        }),
      ],
    });
    expect(xbrl.dilutionScore).toBe(52);
    expect(xbrl.confidence).toBe("partial");

    // Nothing stored at all reads the same way.
    const none = score();
    expect(none.metrics.activeShelfOrAtmCount).toBeNull();
    expect(none.note).toBe(alone.note);
  });

  it("scores 0 of 40 when the filing list was read and holds no recent offering", () => {
    // Only the per-stock read stores an S-1, so S-3 and 424B5 filings were read too.
    const out = score({
      catalysts: [
        makeCatalyst(),
        makeCatalyst({
          accessionNumber: "0001999999-26-000002",
          eventDate: null,
          formType: "S-1",
          lockupBasis: null,
          lockupDays: null,
        }),
      ],
    });
    expect(
      out.factors.find((f) => f.code === "sec:shelf_atm_overhang")
    ).toMatchObject({
      detail: "No stored S-3/ATM/secondary filings in past 365 days.",
      maxPoints: 40,
      points: 0,
    });
    expect(out.availableSignals).toContain("sec_equity_catalysts");
    expect(out.metrics.activeShelfOrAtmCount).toBe(0);
    expect(out.dilutionScore).toBe(33);
    expect(out.availableSignals).not.toContain("sec_ipo_lockup");
    expect(out.note).toBeUndefined();
  });

  it("scores a stored follow-on offering of a stock outside the tracked list", () => {
    const out = score({
      catalysts: [
        makeCatalyst({
          catalystKind: "secondary_offering",
          eventDate: "2026-11-01",
          filedOn: "2026-11-01",
        }),
      ],
    });
    expect(out.metrics.activeShelfOrAtmCount).toBe(1);
    expect(out.availableSignals).toContain("sec_equity_catalysts");
    expect(out.dilutionScore).toBe(25);
    expect(out.note).toContain("The offering count is a minimum.");
  });

  it("counts a preliminary and final supplement, or a shelf and its amendment, once", () => {
    const offering = (
      filedOn: string,
      formType: OpenbbSecEquityCatalystRow["formType"],
      catalystKind: OpenbbSecEquityCatalystRow["catalystKind"]
    ) => makeCatalyst({ catalystKind, eventDate: filedOn, filedOn, formType });
    const out = score({
      catalysts: [
        offering("2026-10-28", "424B5", "secondary_offering"),
        offering("2026-10-26", "424B5", "secondary_offering"),
        offering("2026-06-01", "S-3", "shelf_registration"),
        offering("2026-08-20", "S-3/A", "shelf_registration"),
        offering("2026-12-01", "424B5", "secondary_offering"),
      ],
    });
    expect(out.metrics.activeShelfOrAtmCount).toBe(3);
  });

  it("gives no squeeze score on one signal", () => {
    const out = score({
      shortVolume: [
        {
          date: "2026-12-15",
          shortExemptVolume: 0,
          shortVolume: 900_000,
          symbol: "EXMP",
          totalVolume: 1_000_000,
        },
      ],
    });
    expect(out.squeezeScore).toBeNull();
    expect(out.squeezeBand).toBe("insufficient_data");
    expect(out.factors).toHaveLength(1);
  });

  it("names unknown FOMC dates instead of returning a neutral tone", () => {
    const statements = [
      makeStatement(),
      makeStatement({ meetingDate: "2026-11-05" }),
    ];
    const badCompare = computeFomcDiff(statements, [], {
      compareMeetingDate: "2026-10-01",
    });
    expect(badCompare.statementDiff?.toneShift).toBeNull();
    expect(badCompare.note).toContain(
      "No stored FOMC statement for 2026-10-01"
    );
    const badMeeting = computeFomcDiff(statements, [], {
      meetingDate: "2026-10-02",
    });
    expect(badMeeting.statementDiff).toBeNull();
    expect(badMeeting.note).toContain("2026-10-02");
    expect(computeFomcDiff(statements, []).statementDiff?.toneShift).toBe(
      "neutral"
    );
  });

  it("keeps names with initials in one sentence", () => {
    const vote =
      "Voting against this action were Lisa D. Cook and Beth M. Hammack.";
    const out = computeFomcDiff(
      [
        makeStatement({ bodyText: `The U.S. economy grew. ${vote}` }),
        makeStatement({
          bodyText: "The U.S. economy grew.",
          meetingDate: "2026-11-05",
        }),
      ],
      []
    );
    expect(out.statementDiff?.addedSentences).toEqual([vote]);
    expect(out.statementDiff?.unchangedCount).toBe(1);
  });
});
