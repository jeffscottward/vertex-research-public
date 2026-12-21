// What: Trader master rules stored in Postgres (AGENTS.md rule 13, vertex-architect-audit-f8x9 P1-3b):
// replaces the 1.31 MiB compiled master-rules-{index,sources}.generated.ts modules with Postgres tables
// and a weighted tsvector GIN full-text search index.
// Writes: `bun run vertex:master-rules:import` (scripts/master-rules/import-master-rules.ts) through
// MasterRulesRepository.importPack. Reads: masterRules.search (oRPC, operator/read-key/viewer).
// Advisory research input only: no rule here places, sizes or approves an order.
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const utc = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

export const MASTER_RULE_CLASS_VALUES = ["A", "B", "C", "D"] as const;
export type MasterRuleClassValue = (typeof MASTER_RULE_CLASS_VALUES)[number];

/** One cited KB record stored on a master rule: paraphrased statement and optional public post URL. */
export type MasterRuleSourceEntry = Readonly<{
  kb: string;
  recordId: string;
  statement: string;
  url: string | null;
}>;

export const masterRuleKbs = pgTable(
  "master_rule_kbs",
  {
    kb: text("kb").primaryKey(),
    tier: text("tier"),
    updatedAt: utc("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "master_rule_kbs_fields_check",
      sql`${table.kb} ~ '^[a-z0-9][a-z0-9-]{0,63}$' and (${table.tier} is null or char_length(${table.tier}) between 1 and 32)`
    ),
  ]
);

export const masterRules = pgTable(
  "master_rules",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    rule: text("rule").notNull(),
    kind: text("kind").notNull(),
    cls: text("cls").$type<MasterRuleClassValue>().notNull(),
    reason: text("reason").notNull(),
    consensus: integer("consensus"),
    kbs: text("kbs").array().notNull().default(sql`'{}'::text[]`),
    sources: jsonb("sources")
      .$type<readonly MasterRuleSourceEntry[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Pre-tokenized words of title (weight A) for deterministic tsvector FTS and phrase bonus. */
    searchTitleText: text("search_title_text").notNull().default(""),
    /** Pre-tokenized words of kbs (weight B). */
    searchKbsText: text("search_kbs_text").notNull().default(""),
    /** Pre-tokenized words of rule (weight C). */
    searchRuleText: text("search_rule_text").notNull().default(""),
    /** Pre-tokenized words of non-withheld cited source statements (weight D). */
    searchSourcesText: text("search_sources_text").notNull().default(""),
    searchVector: tsvector("search_vector")
      .notNull()
      .generatedAlwaysAs(
        sql`setweight(to_tsvector('simple'::regconfig, "search_title_text"), 'A') || setweight(to_tsvector('simple'::regconfig, "search_kbs_text"), 'B') || setweight(to_tsvector('simple'::regconfig, "search_rule_text"), 'C') || setweight(to_tsvector('simple'::regconfig, "search_sources_text"), 'D')`
      ),
    updatedAt: utc("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("master_rules_search_vector_idx").using("gin", table.searchVector),
    index("master_rules_kbs_idx").using("gin", table.kbs),
    index("master_rules_cls_idx").on(table.cls),
    check(
      "master_rules_fields_check",
      sql`char_length(${table.id}) between 1 and 64 and ${table.cls} in ('A', 'B', 'C', 'D') and (${table.consensus} is null or ${table.consensus} >= 0) and char_length(${table.title}) between 1 and 500 and char_length(${table.rule}) between 1 and 4000 and char_length(${table.kind}) between 1 and 64 and char_length(${table.reason}) between 1 and 2000`
    ),
    check(
      "master_rules_sources_check",
      sql`jsonb_typeof(${table.sources}) = 'array' and jsonb_array_length(${table.sources}) <= 8`
    ),
  ]
);

export type MasterRuleKbRow = typeof masterRuleKbs.$inferSelect;
export type MasterRuleRow = typeof masterRules.$inferSelect;
