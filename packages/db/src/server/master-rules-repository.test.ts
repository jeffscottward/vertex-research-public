import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

import { masterRuleKbs, masterRules } from "../schema/master-rules.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  buildMasterRuleSearchTexts,
  createMasterRulesRepository,
  MASTER_RULE_PAID_SOURCE_PLACEHOLDER,
  type MasterRuleImportRow,
  masterRuleSearchWords,
} from "./master-rules-repository.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

const makeRow = (
  over: Partial<MasterRuleImportRow> & Pick<MasterRuleImportRow, "id">
): MasterRuleImportRow => ({
  cls: "B",
  consensus: 2,
  kbs: ["kb-one"],
  kind: "regime",
  reason: "Fits our style.",
  rule: `Rule ${over.id}.`,
  sources: [
    {
      kb: "kb-one",
      recordId: `kb-one:regime:${over.id}`,
      statement: `Statement for ${over.id}.`,
      url: "https://www.instagram.com/p/AbCdEfGhIjK/",
    },
  ],
  title: `Title ${over.id}`,
  ...over,
});

type QueryStep = Readonly<{
  result?: unknown;
  error?: Error;
}>;

const createMockDb = (steps: readonly QueryStep[]) => {
  let cursor = 0;
  const nextResult = () => {
    const step = steps[cursor];
    cursor += 1;
    if (step === undefined)
      throw new Error(`Unexpected DB call #${cursor} (only ${steps.length})`);
    if (step.error !== undefined) return Promise.reject(step.error);
    return Promise.resolve(step.result);
  };

  const chain = () => {
    const proxy: Record<string, unknown> = {
      // biome-ignore lint/suspicious/noThenProperty: Drizzle query builders are thenables.
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown
      ) => nextResult().then(onFulfilled, onRejected),
    };
    for (const method of [
      "from",
      "where",
      "orderBy",
      "limit",
      "values",
      "onConflictDoUpdate",
      "returning",
    ]) {
      proxy[method] = vi.fn(() => proxy);
    }
    return proxy;
  };

  const executor = {
    delete: vi.fn(() => chain()),
    insert: vi.fn(() => chain()),
    select: vi.fn(() => chain()),
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback(executor)
    ),
  };

  return {
    database: executor as unknown as DatabaseExecutor,
    executor,
    remaining: () => steps.length - cursor,
  };
};

describe("master-rules Drizzle schema", () => {
  it("declares master_rule_kbs and master_rules tables, tsvector column, GIN indexes and checks", () => {
    const kbsConfig = getTableConfig(masterRuleKbs);
    expect(kbsConfig.name).toBe("master_rule_kbs");
    expect(kbsConfig.checks.map((c) => c.name)).toEqual([
      "master_rule_kbs_fields_check",
    ]);

    const rulesConfig = getTableConfig(masterRules);
    expect(rulesConfig.name).toBe("master_rules");
    expect(rulesConfig.indexes.map((i) => i.config.name)).toEqual([
      "master_rules_search_vector_idx",
      "master_rules_kbs_idx",
      "master_rules_cls_idx",
    ]);
    expect(rulesConfig.checks.map((c) => c.name)).toEqual([
      "master_rules_fields_check",
      "master_rules_sources_check",
    ]);
    expect(masterRules.searchVector.getSQLType()).toBe("tsvector");
  });
});

describe("masterRuleSearchWords and buildMasterRuleSearchTexts", () => {
  it("lower-cases, splits on punctuation, preserves numeric tokens and drops plain plural s", () => {
    expect(
      masterRuleSearchWords("Yields, 2s10s & the 10y-2y CURVES; stress; loss")
    ).toEqual([
      "yield",
      "2s10s",
      "the",
      "10y",
      "2y",
      "curve",
      "stress",
      "loss",
    ]);
  });

  it("excludes withheld paid-source placeholders from searchable source text", () => {
    const texts = buildMasterRuleSearchTexts({
      kbs: ["jay-medrow", "kobeissi-letter"],
      rule: "Watch yields closely.",
      sources: [
        {
          kb: "kobeissi-letter",
          recordId: "kobeissi-letter:macro:1",
          statement: MASTER_RULE_PAID_SOURCE_PLACEHOLDER,
          url: null,
        },
        {
          kb: "jay-medrow",
          recordId: "jay-medrow:macro:2",
          statement: "Steep curves lead small caps.",
          url: "https://www.instagram.com/p/AbCdEfGhIjK/",
        },
      ],
      title: "2s10s Curve Lead",
    });
    expect(texts).toEqual({
      searchKbsText: "jay medrow kobeissi letter",
      searchRuleText: "watch yield closely",
      searchSourcesText: "steep curve lead small cap",
      searchTitleText: "2s10s curve lead",
    });
  });
});

describe("createMasterRulesRepository.countRules", () => {
  it("returns the numeric row count and defaults to 0 when empty", async () => {
    const mock1 = createMockDb([{ result: [{ total: 42 }] }]);
    expect(await createMasterRulesRepository(mock1.database).countRules()).toBe(
      42
    );
    const mock2 = createMockDb([{ result: [] }]);
    expect(await createMasterRulesRepository(mock2.database).countRules()).toBe(
      0
    );
  });

  it("wraps database errors in DatabasePersistenceError", async () => {
    const mock = createMockDb([{ error: new Error("pg down") }]);
    await expect(
      createMasterRulesRepository(mock.database).countRules()
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });
});

describe("createMasterRulesRepository.importPack", () => {
  const fixedNow = () => new Date("2026-12-21T00:00:00.000Z");

  it("upserts KBs and rules in a transaction and prunes stale rows by default", async () => {
    const mock = createMockDb([
      { result: undefined }, // upsert KBs
      { result: undefined }, // upsert rules
      { result: [{ id: "OLD1" }] }, // prune rules
      { result: [{ kb: "old-kb" }] }, // prune KBs
    ]);
    const repository = createMasterRulesRepository(mock.database, fixedNow);
    const result = await repository.importPack({
      kbTiers: { "kb-one": "top" },
      rows: [
        makeRow({ id: "C001" }),
        makeRow({
          consensus: null,
          id: "X01",
          sources: [
            {
              kb: "kb-one",
              recordId: "kb-one:debate:1",
              statement: "No public link.",
              url: null,
            },
          ],
        }),
      ],
    });
    expect(result).toEqual({
      kbsDeleted: 1,
      kbsUpserted: 1,
      rulesDeleted: 1,
      rulesUpserted: 2,
    });
    expect(mock.remaining()).toBe(0);
  });

  it("supports empty imports with pruning and non-pruning imports", async () => {
    const emptyMock = createMockDb([
      { result: [{ id: "C001" }] },
      { result: [{ kb: "kb-one" }] },
    ]);
    const emptyResult = await createMasterRulesRepository(
      emptyMock.database
    ).importPack({
      kbTiers: {},
      rows: [],
      prune: true,
    });
    expect(emptyResult).toEqual({
      kbsDeleted: 1,
      kbsUpserted: 0,
      rulesDeleted: 1,
      rulesUpserted: 0,
    });

    const noPruneMock = createMockDb([
      { result: undefined },
      { result: undefined },
    ]);
    const noPruneResult = await createMasterRulesRepository(
      noPruneMock.database,
      fixedNow
    ).importPack({
      kbTiers: { "kb-one": null },
      prune: false,
      rows: [makeRow({ id: "C002" })],
    });
    expect(noPruneResult).toEqual({
      kbsDeleted: 0,
      kbsUpserted: 1,
      rulesDeleted: 0,
      rulesUpserted: 1,
    });
  });

  it("rejects invalid KB keys, tiers, duplicate/invalid ids, classes, consensus, text bounds and sources", async () => {
    const repository = createMasterRulesRepository(createMockDb([]).database);
    const invalidInputs = [
      { kbTiers: { "Bad KB": null }, rows: [] },
      { kbTiers: { "kb-one": "" }, rows: [] },
      { kbTiers: {}, rows: [makeRow({ id: "" })] },
      {
        kbTiers: {},
        rows: [makeRow({ id: "C1" }), makeRow({ id: "C1" })],
      },
      {
        kbTiers: {},
        rows: [makeRow({ cls: "E" as "A", id: "C1" })],
      },
      {
        kbTiers: {},
        rows: [makeRow({ consensus: -1, id: "C1" })],
      },
      {
        kbTiers: {},
        rows: [makeRow({ consensus: 1.5, id: "C1" })],
      },
      {
        kbTiers: {},
        rows: [makeRow({ id: "C1", title: "" })],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: Array.from({ length: 9 }, (_, i) => ({
              kb: "kb-one",
              recordId: `r:${i}`,
              statement: "ok",
              url: null,
            })),
          }),
        ],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: [
              { kb: "Bad KB", recordId: "r:1", statement: "ok", url: null },
            ],
          }),
        ],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: [
              { kb: "kb-one", recordId: "", statement: "ok", url: null },
            ],
          }),
        ],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: [
              {
                kb: "kb-one",
                recordId: "r:1",
                statement: "x".repeat(301),
                url: null,
              },
            ],
          }),
        ],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: [
              {
                kb: "kb-one",
                recordId: "r:1",
                statement: "ok",
                url: "http://insecure.example/p/1",
              },
            ],
          }),
        ],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: [
              {
                kb: "kb-one",
                recordId: "r:1",
                statement: "ok",
                url: "not-a-url",
              },
            ],
          }),
        ],
      },
      {
        kbTiers: {},
        rows: [
          makeRow({
            id: "C1",
            sources: [
              {
                kb: "kb-one",
                recordId: "r:1",
                statement: "ok",
                url: `https://example.com/${"a".repeat(300)}`,
              },
            ],
          }),
        ],
      },
    ];
    for (const bad of invalidInputs) {
      await expect(repository.importPack(bad)).rejects.toBeInstanceOf(
        InvalidRepositoryInputError
      );
    }
  });

  it("wraps transaction failures in DatabasePersistenceError", async () => {
    const mock = createMockDb([{ error: new Error("write fail") }]);
    await expect(
      createMasterRulesRepository(mock.database).importPack({
        kbTiers: { "kb-one": null },
        rows: [makeRow({ id: "C001" })],
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });
});

describe("createMasterRulesRepository.search", () => {
  it("handles punctuation-only queries with and without kb filter", async () => {
    const noKb = createMasterRulesRepository(createMockDb([]).database);
    expect(
      await noKb.search({ cls: null, kb: null, limit: 10, query: "???" })
    ).toEqual({ kbKnown: null, matches: [], total: 0 });

    const knownInKbs = createMockDb([{ result: [{ kb: "jay-medrow" }] }]);
    expect(
      await createMasterRulesRepository(knownInKbs.database).search({
        cls: null,
        kb: "jay-medrow",
        limit: 10,
        query: "!!!",
      })
    ).toEqual({ kbKnown: true, matches: [], total: 0 });

    const knownInRules = createMockDb([
      { result: [] },
      { result: [{ id: "C1" }] },
    ]);
    expect(
      await createMasterRulesRepository(knownInRules.database).search({
        cls: null,
        kb: "kb-only-in-rule",
        limit: 10,
        query: "???",
      })
    ).toEqual({ kbKnown: true, matches: [], total: 0 });

    const unknownKb = createMockDb([{ result: [] }, { result: [] }]);
    expect(
      await createMasterRulesRepository(unknownKb.database).search({
        cls: null,
        kb: "kb-missing",
        limit: 10,
        query: "???",
      })
    ).toEqual({ kbKnown: false, matches: [], total: 0 });
  });

  it("returns empty results and resolves kbKnown when no rows match", async () => {
    const noKb = createMockDb([{ result: [] }]);
    expect(
      await createMasterRulesRepository(noKb.database).search({
        cls: ["A"],
        kb: null,
        limit: 5,
        query: "zebra",
      })
    ).toEqual({ kbKnown: null, matches: [], total: 0 });

    const withKb = createMockDb([
      { result: [] },
      { result: [] },
      { result: [] },
    ]);
    expect(
      await createMasterRulesRepository(withKb.database).search({
        cls: [],
        kb: "kb-missing",
        limit: 5,
        query: "curve 2s10s",
      })
    ).toEqual({ kbKnown: false, matches: [], total: 0 });
  });

  it("maps rows, attaches kbTiers, orders kb sources first, and handles stop-word and empty-kbs rows", async () => {
    const dbRows = [
      {
        cls: "A" as const,
        consensus: 4,
        id: "R1",
        kbs: ["kb-one", "kb-top"],
        kind: "regime",
        reason: "Fits.",
        rule: "Watch the curve.",
        score: 7.5,
        sources: [
          {
            kb: "kb-one",
            recordId: "kb-one:1",
            statement: "One.",
            url: null,
          },
          {
            kb: "kb-top",
            recordId: "kb-top:1",
            statement: "Top.",
            url: "https://www.instagram.com/p/AbCdEfGhIjK/",
          },
        ],
        title: "Curve lead",
        totalCount: 2,
      },
    ];
    const mockWithKb = createMockDb([
      { result: dbRows },
      { result: [{ kb: "kb-top", tier: "top" }] },
    ]);
    const filtered = await createMasterRulesRepository(
      mockWithKb.database
    ).search({
      cls: ["A", "B"],
      kb: "kb-top",
      limit: 10,
      query: "yield curve",
    });
    expect(filtered.kbKnown).toBe(true);
    expect(filtered.total).toBe(2);
    expect(filtered.matches[0]?.kbTiers).toEqual({
      "kb-one": null,
      "kb-top": "top",
    });
    expect(filtered.matches[0]?.sources.map((s) => s.kb)).toEqual([
      "kb-top",
      "kb-one",
    ]);

    // Stop-word query returning a debate row with no kbs (skips master_rule_kbs lookup).
    const mockStopWords = createMockDb([
      {
        result: [
          {
            cls: "A" as const,
            consensus: null,
            id: "X01",
            kbs: [],
            kind: "risk",
            reason: "Debate.",
            rule: "Defined risk.",
            score: 0,
            sources: [],
            title: "Debate X01",
            totalCount: 1,
          },
        ],
      },
    ]);
    const listed = await createMasterRulesRepository(
      mockStopWords.database
    ).search({
      cls: null,
      kb: null,
      limit: 10,
      query: "what is the rule",
    });
    expect(listed.kbKnown).toBeNull();
    expect(listed.total).toBe(1);
    expect(listed.matches[0]?.score).toBe(0);
    expect(listed.matches[0]?.kbTiers).toEqual({});
  });

  it("wraps database read errors in DatabasePersistenceError", async () => {
    const mock = createMockDb([{ error: new Error("timeout") }]);
    await expect(
      createMasterRulesRepository(mock.database).search({
        cls: null,
        kb: null,
        limit: 10,
        query: "curve",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });
});
