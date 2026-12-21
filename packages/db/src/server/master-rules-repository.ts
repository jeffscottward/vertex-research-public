// What: Drizzle repository for trader master rules (master_rule_kbs, master_rules) with Postgres
// weighted tsvector GIN full-text search.
// Reads serve masterRules.search (packages/api/src/server/master-rules.ts); importPack serves
// `bun run vertex:master-rules:import` (scripts/master-rules/import-master-rules.ts).
// Advisory research input only: no rule here places, sizes or approves an order.
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";

import {
  type MasterRuleClassValue,
  type MasterRuleSourceEntry,
  masterRuleKbs,
  masterRules,
} from "../schema/master-rules.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

/** Statement text of a paid-source record whose statement is withheld from the public repo. */
export const MASTER_RULE_PAID_SOURCE_PLACEHOLDER =
  "Paid source: statement withheld.";

const MASTER_RULE_STOPWORDS: Readonly<Record<string, true>> = {
  a: true,
  about: true,
  an: true,
  and: true,
  are: true,
  as: true,
  at: true,
  be: true,
  by: true,
  do: true,
  does: true,
  for: true,
  from: true,
  how: true,
  i: true,
  in: true,
  is: true,
  it: true,
  of: true,
  on: true,
  or: true,
  rule: true,
  say: true,
  the: true,
  to: true,
  what: true,
  when: true,
  which: true,
  who: true,
  with: true,
};

const VALID_CLASSES: Readonly<Record<string, true>> = {
  A: true,
  B: true,
  C: true,
  D: true,
};

const KB_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const MAX_SOURCES_PER_RULE = 8;
const MAX_STATEMENT_LENGTH = 300;
const MAX_URL_LENGTH = 300;
const KB_BATCH_SIZE = 200;
const RULE_BATCH_SIZE = 100;

/** Lower-case words of a text, with a plain-plural "s" removed; "2s10s" and "10y" stay whole. */
export const masterRuleSearchWords = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "")
    .map((word) =>
      /^[a-z]{4,}$/u.test(word) && word.endsWith("s") && !word.endsWith("ss")
        ? word.slice(0, -1)
        : word
    );

export type MasterRuleSearchTexts = Readonly<{
  searchTitleText: string;
  searchKbsText: string;
  searchRuleText: string;
  searchSourcesText: string;
}>;

/** Pre-tokenized search text fields stored alongside each rule for weighted tsvector FTS. */
export const buildMasterRuleSearchTexts = (
  row: Readonly<{
    title: string;
    kbs: readonly string[];
    rule: string;
    sources: readonly MasterRuleSourceEntry[];
  }>
): MasterRuleSearchTexts => {
  const statements = row.sources
    .map((source) => source.statement)
    .filter((statement) => statement !== MASTER_RULE_PAID_SOURCE_PLACEHOLDER);
  return {
    searchKbsText: row.kbs.flatMap(masterRuleSearchWords).join(" "),
    searchRuleText: masterRuleSearchWords(row.rule).join(" "),
    searchSourcesText: statements.flatMap(masterRuleSearchWords).join(" "),
    searchTitleText: masterRuleSearchWords(row.title).join(" "),
  };
};

export type MasterRuleImportRow = Readonly<{
  id: string;
  title: string;
  rule: string;
  kind: string;
  cls: MasterRuleClassValue;
  reason: string;
  consensus: number | null;
  kbs: readonly string[];
  sources: readonly MasterRuleSourceEntry[];
}>;

export type MasterRulesImportInput = Readonly<{
  kbTiers: Readonly<Record<string, string | null>>;
  rows: readonly MasterRuleImportRow[];
  /** Delete stored rules/KBs absent from this import. Default: true. */
  prune?: boolean;
}>;

export type MasterRulesImportResult = Readonly<{
  kbsUpserted: number;
  kbsDeleted: number;
  rulesUpserted: number;
  rulesDeleted: number;
}>;

export type MasterRulesSearchRepositoryInput = Readonly<{
  query: string;
  kb: string | null;
  cls: readonly MasterRuleClassValue[] | null;
  limit: number;
}>;

export type MasterRuleMatchRecord = Readonly<{
  id: string;
  title: string;
  rule: string;
  kind: string;
  cls: MasterRuleClassValue;
  reason: string;
  consensus: number | null;
  kbs: string[];
  kbTiers: Record<string, string | null>;
  sources: MasterRuleSourceEntry[];
  score: number;
}>;

export type MasterRulesSearchRepositoryResult = Readonly<{
  kbKnown: boolean | null;
  total: number;
  matches: MasterRuleMatchRecord[];
}>;

export type MasterRulesRepository = Readonly<{
  search: (
    input: MasterRulesSearchRepositoryInput
  ) => Promise<MasterRulesSearchRepositoryResult>;
  importPack: (
    input: MasterRulesImportInput
  ) => Promise<MasterRulesImportResult>;
  countRules: () => Promise<number>;
}>;

const isValidHttpsUrl = (value: string): boolean => {
  if (value.length > MAX_URL_LENGTH) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

const validateSource = (
  ruleId: string,
  source: MasterRuleSourceEntry
): void => {
  if (!KB_ID_PATTERN.test(source.kb))
    throw new InvalidRepositoryInputError(
      `master rule ${ruleId}: invalid source kb "${source.kb}"`
    );
  if (source.recordId.length === 0 || source.recordId.length > 128)
    throw new InvalidRepositoryInputError(
      `master rule ${ruleId}: invalid source recordId`
    );
  if (source.statement.length > MAX_STATEMENT_LENGTH)
    throw new InvalidRepositoryInputError(
      `master rule ${ruleId}: source statement exceeds ${MAX_STATEMENT_LENGTH} chars`
    );
  if (source.url !== null && !isValidHttpsUrl(source.url))
    throw new InvalidRepositoryInputError(
      `master rule ${ruleId}: source url must be https and <= ${MAX_URL_LENGTH} chars`
    );
};

const validateImportInput = (input: MasterRulesImportInput): void => {
  for (const [kb, tier] of Object.entries(input.kbTiers)) {
    if (!KB_ID_PATTERN.test(kb))
      throw new InvalidRepositoryInputError(`invalid kbTiers key "${kb}"`);
    if (tier !== null && (tier.length === 0 || tier.length > 32))
      throw new InvalidRepositoryInputError(`invalid tier for kb "${kb}"`);
  }
  const seenIds = new Set<string>();
  for (const row of input.rows) {
    if (row.id.length === 0 || row.id.length > 64)
      throw new InvalidRepositoryInputError("invalid master rule id");
    if (seenIds.has(row.id))
      throw new InvalidRepositoryInputError(
        `duplicate master rule id "${row.id}"`
      );
    seenIds.add(row.id);
    if (!Object.hasOwn(VALID_CLASSES, row.cls))
      throw new InvalidRepositoryInputError(
        `master rule ${row.id}: invalid class`
      );
    if (
      row.consensus !== null &&
      (!Number.isInteger(row.consensus) || row.consensus < 0)
    )
      throw new InvalidRepositoryInputError(
        `master rule ${row.id}: consensus must be a non-negative integer or null`
      );
    if (
      row.title.length === 0 ||
      row.title.length > 500 ||
      row.rule.length === 0 ||
      row.rule.length > 4000 ||
      row.kind.length === 0 ||
      row.kind.length > 64 ||
      row.reason.length === 0 ||
      row.reason.length > 2000
    )
      throw new InvalidRepositoryInputError(
        `master rule ${row.id}: text field out of bounds`
      );
    if (row.sources.length > MAX_SOURCES_PER_RULE)
      throw new InvalidRepositoryInputError(
        `master rule ${row.id}: exceeds ${MAX_SOURCES_PER_RULE} cited sources`
      );
    for (const source of row.sources) validateSource(row.id, source);
  }
};

const chunked = <T>(items: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    chunks.push(items.slice(index, index + size));
  return chunks;
};

const checkKbKnown = async (
  database: DatabaseExecutor,
  kb: string
): Promise<boolean> => {
  const kbRow = await database
    .select({ kb: masterRuleKbs.kb })
    .from(masterRuleKbs)
    .where(eq(masterRuleKbs.kb, kb))
    .limit(1);
  if (kbRow.length > 0) return true;
  const ruleRow = await database
    .select({ id: masterRules.id })
    .from(masterRules)
    .where(sql`${masterRules.kbs} @> ARRAY[${kb}]::text[]`)
    .limit(1);
  return ruleRow.length > 0;
};

const buildScoreExpression = (words: readonly string[]): SQL<number> => {
  if (words.length === 0) return sql<number>`0`;
  const orQuery = sql`to_tsquery('simple'::regconfig, ${words.join(" | ")})`;
  const baseRank = sql`ts_rank(ARRAY[0.1, 0.2, 0.3, 0.4]::real[], ${masterRules.searchVector}, ${orQuery}) * 10.0`;
  if (words.length === 1)
    return sql<number>`greatest(0.01::double precision, round((${baseRank})::numeric, 2)::double precision)`;
  const andQuery = sql`to_tsquery('simple'::regconfig, ${words.join(" & ")})`;
  const phraseQuery = sql`to_tsquery('simple'::regconfig, ${words.join(" <-> ")})`;
  const phraseBonus = sql`case when to_tsvector('simple'::regconfig, ${masterRules.searchTitleText}) @@ ${phraseQuery} or to_tsvector('simple'::regconfig, ${masterRules.searchRuleText}) @@ ${phraseQuery} or to_tsvector('simple'::regconfig, ${masterRules.searchSourcesText}) @@ ${phraseQuery} then 3.0 else 0.0 end`;
  const allWordsBonus = sql`case when ${masterRules.searchVector} @@ ${andQuery} then 2.0 else 0.0 end`;
  return sql<number>`greatest(0.01::double precision, round((${baseRank} + ${phraseBonus} + ${allWordsBonus})::numeric, 2)::double precision)`;
};

export const createMasterRulesRepository = (
  database: DatabaseExecutor,
  now: () => Date = () => new Date()
): MasterRulesRepository => ({
  countRules: async () => {
    try {
      const [row] = await database.select({ total: count() }).from(masterRules);
      return Number(row?.total ?? 0);
    } catch {
      throw new DatabasePersistenceError("masterRules.countRules");
    }
  },

  importPack: async (input) => {
    validateImportInput(input);
    const prune = input.prune ?? true;
    const storedAt = now();
    const kbEntries = Object.entries(input.kbTiers);
    const kbNames = kbEntries.map(([kb]) => kb);
    const ruleIds = input.rows.map((row) => row.id);

    try {
      return await withTransaction(database, async (tx) => {
        for (const batch of chunked(kbEntries, KB_BATCH_SIZE)) {
          await tx
            .insert(masterRuleKbs)
            .values(
              batch.map(([kb, tier]) => ({ kb, tier, updatedAt: storedAt }))
            )
            .onConflictDoUpdate({
              set: {
                tier: sql`excluded.tier`,
                updatedAt: storedAt,
              },
              target: masterRuleKbs.kb,
            });
        }

        for (const batch of chunked(input.rows, RULE_BATCH_SIZE)) {
          await tx
            .insert(masterRules)
            .values(
              batch.map((row) => ({
                cls: row.cls,
                consensus: row.consensus,
                id: row.id,
                kbs: [...row.kbs],
                kind: row.kind,
                reason: row.reason,
                rule: row.rule,
                sources: [...row.sources],
                title: row.title,
                updatedAt: storedAt,
                ...buildMasterRuleSearchTexts(row),
              }))
            )
            .onConflictDoUpdate({
              set: {
                cls: sql`excluded.cls`,
                consensus: sql`excluded.consensus`,
                kbs: sql`excluded.kbs`,
                kind: sql`excluded.kind`,
                reason: sql`excluded.reason`,
                rule: sql`excluded.rule`,
                searchKbsText: sql`excluded.search_kbs_text`,
                searchRuleText: sql`excluded.search_rule_text`,
                searchSourcesText: sql`excluded.search_sources_text`,
                searchTitleText: sql`excluded.search_title_text`,
                sources: sql`excluded.sources`,
                title: sql`excluded.title`,
                updatedAt: storedAt,
              },
              target: masterRules.id,
            });
        }

        let rulesDeleted = 0;
        let kbsDeleted = 0;
        if (prune) {
          const deletedRules =
            ruleIds.length === 0
              ? await tx.delete(masterRules).returning({ id: masterRules.id })
              : await tx
                  .delete(masterRules)
                  .where(notInArray(masterRules.id, ruleIds))
                  .returning({ id: masterRules.id });
          rulesDeleted = deletedRules.length;

          const deletedKbs =
            kbNames.length === 0
              ? await tx
                  .delete(masterRuleKbs)
                  .returning({ kb: masterRuleKbs.kb })
              : await tx
                  .delete(masterRuleKbs)
                  .where(notInArray(masterRuleKbs.kb, kbNames))
                  .returning({ kb: masterRuleKbs.kb });
          kbsDeleted = deletedKbs.length;
        }

        return {
          kbsDeleted,
          kbsUpserted: kbEntries.length,
          rulesDeleted,
          rulesUpserted: input.rows.length,
        };
      });
    } catch {
      throw new DatabasePersistenceError("masterRules.importPack");
    }
  },

  search: async (input) => {
    const raw = masterRuleSearchWords(input.query);
    const words = [
      ...new Set(
        raw.filter((word) => !Object.hasOwn(MASTER_RULE_STOPWORDS, word))
      ),
    ];
    try {
      if (raw.length === 0) {
        const kbKnown =
          input.kb === null ? null : await checkKbKnown(database, input.kb);
        return { kbKnown, matches: [], total: 0 };
      }

      const conditions: SQL[] = [];
      if (input.kb !== null) {
        conditions.push(sql`${masterRules.kbs} @> ARRAY[${input.kb}]::text[]`);
      }
      if (input.cls !== null && input.cls.length > 0) {
        conditions.push(inArray(masterRules.cls, [...input.cls]));
      }
      if (words.length > 0) {
        const orQuery = sql`to_tsquery('simple'::regconfig, ${words.join(" | ")})`;
        conditions.push(sql`${masterRules.searchVector} @@ ${orQuery}`);
      }

      const scoreSql = buildScoreExpression(words);
      const whereClause =
        conditions.length === 0 ? undefined : and(...conditions);
      const orderByClauses =
        words.length > 0
          ? [
              desc(scoreSql),
              asc(masterRules.cls),
              sql`${masterRules.consensus} desc nulls last`,
              asc(masterRules.id),
            ]
          : [
              asc(masterRules.cls),
              sql`${masterRules.consensus} desc nulls last`,
              asc(masterRules.id),
            ];

      const rows = await database
        .select({
          cls: masterRules.cls,
          consensus: masterRules.consensus,
          id: masterRules.id,
          kbs: masterRules.kbs,
          kind: masterRules.kind,
          reason: masterRules.reason,
          rule: masterRules.rule,
          score: scoreSql.as("score"),
          sources: masterRules.sources,
          title: masterRules.title,
          totalCount: sql<number>`count(*) over()::int`.as("total_count"),
        })
        .from(masterRules)
        .where(whereClause)
        .orderBy(...orderByClauses)
        .limit(input.limit);

      if (rows.length === 0) {
        const kbKnown =
          input.kb === null ? null : await checkKbKnown(database, input.kb);
        return { kbKnown, matches: [], total: 0 };
      }

      const distinctKbs = [...new Set(rows.flatMap((row) => row.kbs))];
      const tierRows =
        distinctKbs.length === 0
          ? []
          : await database
              .select({ kb: masterRuleKbs.kb, tier: masterRuleKbs.tier })
              .from(masterRuleKbs)
              .where(inArray(masterRuleKbs.kb, distinctKbs));
      const tierByKb = new Map(tierRows.map((entry) => [entry.kb, entry.tier]));

      const firstRow = rows[0] as (typeof rows)[number];
      const total = Number(firstRow.totalCount);
      const matches: MasterRuleMatchRecord[] = rows.map((row) => ({
        cls: row.cls,
        consensus: row.consensus,
        id: row.id,
        kbTiers: Object.fromEntries(
          row.kbs.map((name) => [name, tierByKb.get(name) ?? null])
        ),
        kbs: [...row.kbs],
        kind: row.kind,
        reason: row.reason,
        rule: row.rule,
        score: Number(row.score),
        sources:
          input.kb === null
            ? [...row.sources]
            : [
                ...row.sources.filter((source) => source.kb === input.kb),
                ...row.sources.filter((source) => source.kb !== input.kb),
              ],
        title: row.title,
      }));

      return {
        kbKnown: input.kb === null ? null : true,
        matches,
        total,
      };
    } catch {
      throw new DatabasePersistenceError("masterRules.search");
    }
  },
});
