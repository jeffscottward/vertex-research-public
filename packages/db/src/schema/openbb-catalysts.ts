import { type SQL, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { utcTimestamp } from "./timestamp.ts";

// Free EDGAR & Fed research catalyst tables (migration 0127_openbb_edgar_fed_catalysts).
// Research only: federalreserve.gov FOMC statements & SEP dot-plot medians, SEC EDGAR
// 10-K/10-Q forensic section diffs, and SEC EDGAR IPO lockup / secondary / shelf / ATM filings.
// Nothing here opens share positions or places orders.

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
  "EFFECT",
] as const;

export const OPENBB_LOCKUP_BASES = [
  "explicit_prospectus",
  "assumed_180d",
] as const;

export type OpenbbFomcDotVariable = (typeof OPENBB_FOMC_DOT_VARIABLES)[number];
export type OpenbbSecForensicForm = (typeof OPENBB_SEC_FORENSIC_FORMS)[number];
export type OpenbbSecForensicSection =
  (typeof OPENBB_SEC_FORENSIC_SECTIONS)[number];
export type OpenbbSecCatalystKind = (typeof OPENBB_SEC_CATALYST_KINDS)[number];
export type OpenbbSecCatalystForm = (typeof OPENBB_SEC_CATALYST_FORMS)[number];
export type OpenbbLockupBasis = (typeof OPENBB_LOCKUP_BASES)[number];

const finite = (column: AnyPgColumn): SQL =>
  sql`(${column} is null or (${column} > '-Infinity'::float8 and ${column} < 'Infinity'::float8))`;
const all = (parts: readonly SQL[]): SQL => sql.join([...parts], sql` and `);
const textLength = (column: AnyPgColumn, max: number): SQL =>
  sql`(${column} is null or char_length(trim(${column})) between 1 and ${sql.raw(String(max))})`;
const inList = (column: AnyPgColumn, values: readonly string[]): SQL =>
  sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
const accession = (column: AnyPgColumn): SQL =>
  sql`${column} ~ '^[0-9]{10}-[0-9]{2}-[0-9]{6}$'`;

export const openbbFomcStatements = pgTable(
  "openbb_fomc_statements",
  {
    bodySha256: text("body_sha256").notNull(),
    bodyText: text("body_text").notNull(),
    meetingDate: date("meeting_date", { mode: "string" }).primaryKey(),
    source: text("source").notNull(),
    sourceUrl: text("source_url").notNull(),
    targetRateHigh: doublePrecision("target_rate_high"),
    targetRateLow: doublePrecision("target_rate_low"),
    title: text("title").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    wordCount: integer("word_count").notNull(),
  },
  (table) => [
    check(
      "openbb_fomc_statements_check",
      all([
        textLength(table.title, 300),
        sql`${table.sourceUrl} ~ '^https://'`,
        textLength(table.sourceUrl, 500),
        sql`char_length(trim(${table.bodyText})) between 1 and 32000`,
        sql`${table.bodySha256} ~ '^[0-9a-f]{64}$'`,
        sql`${table.wordCount} >= 1`,
        finite(table.targetRateLow),
        finite(table.targetRateHigh),
        sql`(${table.targetRateLow} is null) = (${table.targetRateHigh} is null)`,
        sql`(${table.targetRateLow} is null or (${table.targetRateLow} >= 0 and ${table.targetRateHigh} >= ${table.targetRateLow} and ${table.targetRateHigh} <= 30))`,
        sql`${table.source} = 'federal_reserve'`,
      ])
    ),
  ]
);

export const openbbFomcDotPlot = pgTable(
  "openbb_fomc_dot_plot",
  {
    horizon: text("horizon").notNull(),
    median: doublePrecision("median").notNull(),
    meetingDate: date("meeting_date", { mode: "string" }).notNull(),
    rangeHigh: doublePrecision("range_high"),
    rangeLow: doublePrecision("range_low"),
    source: text("source").notNull(),
    sourceUrl: text("source_url").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    variable: text("variable").$type<OpenbbFomcDotVariable>().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.meetingDate, table.variable, table.horizon],
    }),
    check(
      "openbb_fomc_dot_plot_check",
      all([
        inList(table.variable, OPENBB_FOMC_DOT_VARIABLES),
        sql`(${table.horizon} ~ '^[0-9]{4}$' or ${table.horizon} = 'longer_run')`,
        finite(table.median),
        finite(table.rangeLow),
        finite(table.rangeHigh),
        sql`(${table.rangeLow} is null or ${table.rangeHigh} is null or ${table.rangeLow} <= ${table.rangeHigh})`,
        sql`${table.sourceUrl} ~ '^https://'`,
        textLength(table.sourceUrl, 500),
        sql`${table.source} = 'federal_reserve'`,
      ])
    ),
    index("openbb_fomc_dot_plot_variable_meeting_idx").on(
      table.variable,
      table.meetingDate.desc()
    ),
  ]
);

export const openbbSecForensicSections = pgTable(
  "openbb_sec_forensic_sections",
  {
    accessionNumber: text("accession_number").notNull(),
    auditorChangeHits: integer("auditor_change_hits").notNull(),
    cik: text("cik").notNull(),
    excerpt: text("excerpt").notNull(),
    filedOn: date("filed_on", { mode: "string" }).notNull(),
    formType: text("form_type").$type<OpenbbSecForensicForm>().notNull(),
    goingConcernHits: integer("going_concern_hits").notNull(),
    liquidityStressHits: integer("liquidity_stress_hits").notNull(),
    materialWeaknessHits: integer("material_weakness_hits").notNull(),
    offBalanceSheetHits: integer("off_balance_sheet_hits").notNull(),
    relatedPartyHits: integer("related_party_hits").notNull(),
    reportDate: date("report_date", { mode: "string" }),
    restatementHits: integer("restatement_hits").notNull(),
    secInquiryHits: integer("sec_inquiry_hits").notNull(),
    sectionKey: text("section_key").$type<OpenbbSecForensicSection>().notNull(),
    sectionSha256: text("section_sha256").notNull(),
    source: text("source").notNull(),
    sourceUrl: text("source_url").notNull(),
    symbol: text("symbol").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    wordCount: integer("word_count").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.symbol, table.accessionNumber, table.sectionKey],
    }),
    check(
      "openbb_sec_forensic_sections_check",
      all([
        sql`${table.symbol} ~ '^[A-Z0-9.^=-]{1,16}$'`,
        sql`${table.cik} ~ '^[0-9]{1,10}$'`,
        accession(table.accessionNumber),
        inList(table.formType, OPENBB_SEC_FORENSIC_FORMS),
        inList(table.sectionKey, OPENBB_SEC_FORENSIC_SECTIONS),
        sql`${table.wordCount} >= 0`,
        sql`${table.sectionSha256} ~ '^[0-9a-f]{64}$'`,
        sql`char_length(${table.excerpt}) <= 8000`,
        sql`${table.goingConcernHits} >= 0`,
        sql`${table.materialWeaknessHits} >= 0`,
        sql`${table.restatementHits} >= 0`,
        sql`${table.auditorChangeHits} >= 0`,
        sql`${table.secInquiryHits} >= 0`,
        sql`${table.liquidityStressHits} >= 0`,
        sql`${table.relatedPartyHits} >= 0`,
        sql`${table.offBalanceSheetHits} >= 0`,
        sql`${table.sourceUrl} ~ '^https://'`,
        textLength(table.sourceUrl, 500),
        sql`${table.source} = 'sec_edgar'`,
      ])
    ),
    index("openbb_sec_forensic_symbol_filed_idx").on(
      table.symbol,
      table.filedOn.desc(),
      table.sectionKey
    ),
  ]
);

export const openbbSecEquityCatalysts = pgTable(
  "openbb_sec_equity_catalysts",
  {
    accessionNumber: text("accession_number").notNull(),
    catalystKind: text("catalyst_kind")
      .$type<OpenbbSecCatalystKind>()
      .notNull(),
    cik: text("cik").notNull(),
    companyName: text("company_name").notNull(),
    eventDate: date("event_date", { mode: "string" }),
    filedOn: date("filed_on", { mode: "string" }).notNull(),
    formType: text("form_type").$type<OpenbbSecCatalystForm>().notNull(),
    lockupBasis: text("lockup_basis").$type<OpenbbLockupBasis>(),
    lockupDays: integer("lockup_days"),
    offeringAmountUsd: doublePrecision("offering_amount_usd"),
    sharesOffered: doublePrecision("shares_offered"),
    source: text("source").notNull(),
    sourceUrl: text("source_url").notNull(),
    summary: text("summary"),
    symbol: text("symbol"),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.accessionNumber, table.catalystKind],
    }),
    check(
      "openbb_sec_equity_catalysts_check",
      all([
        accession(table.accessionNumber),
        inList(table.catalystKind, OPENBB_SEC_CATALYST_KINDS),
        sql`(${table.symbol} is null or ${table.symbol} ~ '^[A-Z0-9.^=-]{1,16}$')`,
        sql`${table.cik} ~ '^[0-9]{1,10}$'`,
        textLength(table.companyName, 240),
        inList(table.formType, OPENBB_SEC_CATALYST_FORMS),
        sql`(${table.lockupDays} is null or ${table.lockupDays} between 1 and 1825)`,
        sql`(${table.lockupBasis} is null or ${table.lockupBasis} in ('explicit_prospectus', 'assumed_180d'))`,
        sql`(${table.lockupDays} is null) = (${table.lockupBasis} is null)`,
        finite(table.offeringAmountUsd),
        sql`(${table.offeringAmountUsd} is null or ${table.offeringAmountUsd} > 0)`,
        finite(table.sharesOffered),
        sql`(${table.sharesOffered} is null or ${table.sharesOffered} > 0)`,
        textLength(table.summary, 500),
        sql`${table.sourceUrl} ~ '^https://'`,
        textLength(table.sourceUrl, 500),
        sql`${table.source} = 'sec_edgar'`,
      ])
    ),
    index("openbb_sec_equity_catalysts_event_date_idx").on(table.eventDate),
    index("openbb_sec_equity_catalysts_symbol_filed_idx").on(
      table.symbol,
      table.filedOn.desc()
    ),
    index("openbb_sec_equity_catalysts_kind_event_idx").on(
      table.catalystKind,
      table.eventDate
    ),
  ]
);
