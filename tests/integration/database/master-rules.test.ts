import {
  createMasterRulesRepository,
  createNodeDatabase,
  type Database,
  MASTER_RULE_PAID_SOURCE_PLACEHOLDER,
  type MasterRuleImportRow,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  loadMasterRulesFromResearchDir,
  validateMasterRulesPayload,
} from "../../../scripts/master-rules/import-master-rules.ts";

let testDatabase: PostgresTestDatabase | undefined;
let resource: { db: Database; close: () => Promise<void> } | undefined;

const database = (): Database => {
  if (resource === undefined) throw new Error("Database not started");
  return resource.db;
};

const makeRow = (
  over: Partial<MasterRuleImportRow> & Pick<MasterRuleImportRow, "id">
): MasterRuleImportRow => ({
  cls: "B",
  consensus: 1,
  kbs: ["kb-one"],
  kind: "regime",
  reason: "Fits our style.",
  rule: `Rule ${over.id}.`,
  sources: [],
  title: `Title ${over.id}`,
  ...over,
});

const makeSource = (kb: string, recordId: string, statement: string) => ({
  kb,
  recordId,
  statement,
  url: `https://www.instagram.com/p/${recordId.replaceAll(":", "")}/`,
});

describe("master rules repository (Postgres tsvector FTS)", () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
    });
    await migrate(resource.db);
  });

  afterAll(async () => {
    await resource?.close();
    if (testDatabase !== undefined) {
      await dropPostgresTestDatabase(testDatabase);
    }
  });

  it("imports, ranks weighted tsvector matches, breaks ties, filters by kb/cls, and excludes paid placeholders", async () => {
    const repository = createMasterRulesRepository(database());
    const kbTiers = {
      "kb-one": null,
      "kb-paid": null,
      "kb-top": "top",
      "kb-two": null,
    };
    const rows: MasterRuleImportRow[] = [
      makeRow({
        id: "R1",
        kbs: ["kb-one", "kb-top"],
        rule: "Watch the curve before small caps.",
        sources: [
          makeSource("kb-one", "kb-one:regime:1", "The curve leads."),
          makeSource("kb-top", "kb-top:regime:4", "A steep curve helps."),
        ],
        title: "Curve leads small caps",
      }),
      makeRow({
        cls: "A",
        consensus: 4,
        id: "R2",
        kbs: ["kb-two"],
        rule: "Use a yield curve inversion as a warning.",
        title: "Yield curve warning",
      }),
      makeRow({
        cls: "D",
        id: "R3",
        kbs: ["kb-top"],
        rule: "Sell 2s10s steepeners into the auction.",
        sources: [
          makeSource(
            "kb-top",
            "kb-top:regime:9",
            "2s10s steepener into auctions."
          ),
        ],
        title: "Auction steepener",
      }),
      makeRow({ id: "R4", kbs: ["kb-one"], title: "Stops at invalidation" }),
      makeRow({ id: "R5", kbs: ["kb-two"], title: "Size from the stop" }),
      makeRow({
        id: "R6",
        kbs: ["kb-paid"],
        rule: "Follow liquidity.",
        sources: [
          {
            kb: "kb-paid",
            recordId: "kb-paid:macro:1",
            statement: MASTER_RULE_PAID_SOURCE_PLACEHOLDER,
            url: null,
          },
        ],
        title: "Liquidity regime",
      }),
    ];

    const imported = await repository.importPack({ kbTiers, rows });
    expect(imported).toEqual({
      kbsDeleted: 0,
      kbsUpserted: 4,
      rulesDeleted: 0,
      rulesUpserted: 6,
    });
    expect(await repository.countRules()).toBe(6);

    const curve = await repository.search({
      cls: null,
      kb: null,
      limit: 10,
      query: "yield curve",
    });
    expect(curve.matches.map((match) => match.id)).toEqual(["R2", "R1"]);
    expect(curve.total).toBe(2);
    expect(curve.kbKnown).toBeNull();
    expect(curve.matches[0]?.score).toBeGreaterThan(
      curve.matches[1]?.score ?? 0
    );

    const byKb = await repository.search({
      cls: null,
      kb: "kb-top",
      limit: 10,
      query: "curve 2s10s",
    });
    expect(byKb.kbKnown).toBe(true);
    expect(byKb.matches.map((match) => match.id)).toEqual(["R1", "R3"]);
    expect(byKb.matches[0]?.kbTiers).toEqual({
      "kb-one": null,
      "kb-top": "top",
    });
    expect(byKb.matches[0]?.sources.map((s) => s.kb)).toEqual([
      "kb-top",
      "kb-one",
    ]);

    const missingKb = await repository.search({
      cls: null,
      kb: "kb-missing",
      limit: 10,
      query: "curve",
    });
    expect(missingKb).toEqual({ kbKnown: false, matches: [], total: 0 });

    const byClass = await repository.search({
      cls: ["A", "D"],
      kb: null,
      limit: 10,
      query: "curve 2s10s",
    });
    expect(byClass.matches.map((match) => match.id)).toEqual(["R2", "R3"]);

    const limited = await repository.search({
      cls: null,
      kb: null,
      limit: 1,
      query: "curve",
    });
    expect(limited.total).toBe(2);
    expect(limited.matches.map((match) => match.id)).toEqual(["R1"]);

    expect(
      (
        await repository.search({
          cls: null,
          kb: null,
          limit: 10,
          query: "two",
        })
      ).matches.map((match) => match.id)
    ).toEqual(["R2", "R5"]);

    expect(
      (
        await repository.search({
          cls: null,
          kb: null,
          limit: 10,
          query: "steep",
        })
      ).matches.map((match) => match.id)
    ).toEqual(["R1"]);

    // Paid-source placeholder text is excluded from search_vector.
    expect(
      (
        await repository.search({
          cls: null,
          kb: null,
          limit: 10,
          query: "withheld",
        })
      ).matches
    ).toEqual([]);

    // Punctuation-only matches nothing; stop-word-only lists filtered rows in class/consensus/id order.
    expect(
      await repository.search({ cls: null, kb: null, limit: 10, query: "???" })
    ).toEqual({ kbKnown: null, matches: [], total: 0 });
    expect(
      (
        await repository.search({
          cls: null,
          kb: "kb-one",
          limit: 10,
          query: "what is the rule",
        })
      ).matches.map((match) => match.id)
    ).toEqual(["R1", "R4"]);

    // Tie-breaking: class A first, then consensus DESC NULLS LAST, then id ASC.
    const tieImport = await repository.importPack({
      kbTiers: { "kb-one": null },
      rows: [
        makeRow({ consensus: null, id: "T6", title: "Tie rule" }),
        makeRow({ consensus: null, id: "T4", title: "Tie rule" }),
        makeRow({ consensus: 2, id: "T3", title: "Tie rule" }),
        makeRow({ id: "T2", title: "Tie rule" }),
        makeRow({ id: "T1", title: "Tie rule" }),
        makeRow({ cls: "A", consensus: null, id: "T5", title: "Tie rule" }),
      ],
    });
    expect(tieImport.rulesDeleted).toBe(6);
    expect(tieImport.kbsDeleted).toBe(3);
    const tied = await repository.search({
      cls: null,
      kb: null,
      limit: 10,
      query: "tie",
    });
    expect(tied.matches.map((match) => match.id)).toEqual([
      "T5",
      "T3",
      "T1",
      "T2",
      "T4",
      "T6",
    ]);
  });

  it("imports the full committed research master-rules dataset and finds jay-medrow 2s10s rule", async () => {
    const repository = createMasterRulesRepository(database());
    const validated = validateMasterRulesPayload(
      loadMasterRulesFromResearchDir()
    );
    const result = await repository.importPack(validated);
    expect(result.rulesUpserted).toBeGreaterThan(1000);
    expect(await repository.countRules()).toBe(validated.rows.length);

    const found = await repository.search({
      cls: null,
      kb: "jay-medrow",
      limit: 10,
      query: "2s10s yield curve",
    });
    const [first] = found.matches;
    expect(found.kbKnown).toBe(true);
    expect(first?.title).toMatch(/2s10s/u);
    expect(first?.kbs).toContain("jay-medrow");
    expect(first?.kbTiers["jay-medrow"]).toBe("top");
    expect(first?.sources[0]?.kb).toBe("jay-medrow");
    expect(first?.sources[0]?.url).toMatch(
      /^https:\/\/www\.instagram\.com\/p\/[A-Za-z0-9_-]+\/$/u
    );
  });
});
