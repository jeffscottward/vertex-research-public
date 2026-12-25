import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDailyRedeploymentRepository,
  createNodeDatabase,
  type DailyRedeploymentPlanUpsertInput,
  type DailyRedeploymentPositionUpsertInput,
  type DatabaseResource,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/db/migrations", import.meta.url)
);
const ROLLBACKS = fileURLToPath(
  new URL("../../../packages/db/rollback", import.meta.url)
);
const TAG_SUFFIX = "_redeployment_bid_ask_gate";

let testDatabase: PostgresTestDatabase | undefined;
let resource: DatabaseResource | undefined;
let previousMigrations: string | undefined;
let migrationTag = "";

/** Every migration before the bid/ask gate one. */
const writePreviousMigrations = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), "vertex-redeployment-gate-"));
  await cp(MIGRATIONS, folder, { recursive: true });
  const path = join(folder, "meta/_journal.json");
  const journal = JSON.parse(await readFile(path, "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) =>
    entry.tag.endsWith(TAG_SUFFIX)
  );
  expect(index).toBeGreaterThan(0);
  migrationTag = journal.entries[index]?.tag ?? "";
  journal.entries = journal.entries.slice(0, index);
  await writeFile(path, JSON.stringify(journal));
  return folder;
};

const STANDING_GATES: DailyRedeploymentPositionUpsertInput["gatesJson"] = [
  "defined_risk_options_only" as const,
  "max_loss_2pct_nlv" as const,
  "premium_cap_per_name" as const,
  "short_option_exclusions" as const,
  "standing_exit_rule" as const,
].map((id) => ({ detail: "ok", id, label: id, passed: true }));

const NEW_PLAN: DailyRedeploymentPlanUpsertInput = {
  blockedProposalsJson: [
    {
      positionKey: "eem-put-credit",
      reason: "Short leg has no bid",
      structure: "putCreditVertical",
      symbol: "EEM",
    },
  ],
  bottomVerdict: "wait",
  bottomVerdictReason: "2 of 4 bottom signals confirmed",
  bucketsJson: [],
  currentAtRiskPct: 0,
  generatedAt: new Date("2026-12-24T20:45:00.000Z"),
  marketNotesJson: [],
  nlvReferenceUsd: 360_000,
  nlvSource: "model_reference",
  phasesJson: [],
  planDate: "2026-12-24",
  regimeSummary: "mixed",
  reportUrlsJson: { htmlUrl: null, pdfFilename: null },
  sourceMetadataJson: {
    generatorVersion: "test",
    optionChainAsOf: "2026-12-24",
    planId: "test",
    planVersion: 1,
    regimeAsOf: "2026-12-24",
    scheduledSlot: "2026-12-24",
  },
  summaryHeadline: "New plan",
  targetAtRiskPct: 1,
};

const NEW_POSITION: DailyRedeploymentPositionUpsertInput = {
  action: "open",
  bucketId: "trend",
  contracts: 1,
  currentNlvPct: 0,
  dte: 45,
  executionMode: "manual_approval",
  exitRule: "owner_standing_rule_v1",
  gateInputsJson: {
    earningsWithin7Days: false,
    existingOpenPremiumUsd: 0,
    qualityHoldPassed: true,
  },
  gatesJson: [
    ...STANDING_GATES,
    {
      detail: "Market closed",
      id: "bid_ask_spread",
      label: "Bid/ask spread",
      passed: false,
      status: "not_live",
    },
  ],
  legsJson: [
    {
      delta: null,
      expiry: "2027-02-19",
      gamma: null,
      iv: null,
      optionType: "call",
      premium: 5,
      side: "long",
      strike: 700,
      theta: null,
      vega: null,
    },
  ],
  maxLossNlvPct: 0.14,
  maxLossUsd: 500,
  maxProfitUsd: null,
  phaseId: "open",
  positionKey: "spy-long-call",
  rank: 1,
  rationale: "Test",
  spotPrice: 700,
  structure: "longCall",
  symbol: "SPY",
  targetNlvPct: 0.14,
};

const started = () => {
  if (testDatabase === undefined || resource === undefined)
    throw new Error("Database not started");
  return { database: testDatabase, resource };
};

describe("redeployment bid/ask gate migration", { concurrent: false }, () => {
  beforeAll(async () => {
    previousMigrations = await writePreviousMigrations();
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 2,
    });
    await migrate(resource.db, { migrationsFolder: previousMigrations });
  }, 60_000);

  afterAll(async () => {
    try {
      await resource?.close();
    } finally {
      try {
        if (testDatabase !== undefined)
          await dropPostgresTestDatabase(testDatabase);
      } finally {
        if (previousMigrations !== undefined)
          await rm(previousMigrations, { force: true, recursive: true });
      }
    }
  }, 60_000);

  it("keeps a plan stored before the migration readable with five gates", async () => {
    const { database, resource: active } = started();
    await database.query(
      `INSERT INTO daily_redeployment_plans
         (plan_date, generated_at, regime_summary, nlv_reference_usd, nlv_source,
          current_at_risk_pct, target_at_risk_pct, summary_headline,
          buckets_json, phases_json, market_notes_json, report_urls_json, source_metadata_json)
       VALUES ('2026-12-23', now(), 'mixed', 360000, 'model_reference', 0, 1, 'Old plan',
          '[]', '[]', '[]', '{"htmlUrl":null,"pdfFilename":null}', '{}')`
    );
    await database.query(
      `INSERT INTO daily_redeployment_positions
         (plan_date, position_key, rank, symbol, bucket_id, action, structure, execution_mode,
          phase_id, current_nlv_pct, target_nlv_pct, max_loss_nlv_pct, max_loss_usd, spot_price,
          contracts, dte, exit_rule, legs_json, gate_inputs_json, gates_json, rationale)
       VALUES ('2026-12-23', 'spy-long-call', 1, 'SPY', 'trend', 'open', 'longCall',
          'manual_approval', 'open', 0, 0.14, 0.14, 500, 700, 1, 45, 'owner_standing_rule_v1',
          '${JSON.stringify(NEW_POSITION.legsJson)}', '{}', '${JSON.stringify(STANDING_GATES)}', 'Old')`
    );

    await migrate(active.db, { migrationsFolder: MIGRATIONS });

    const { snapshot } = await createDailyRedeploymentRepository(
      active.db
    ).getByDateOrLatest("2026-12-23");
    expect(snapshot?.plan).toMatchObject({
      blockedProposalsJson: [],
      bottomVerdict: null,
      bottomVerdictReason: null,
    });
    expect(snapshot?.positions[0]?.gatesJson).toEqual(STANDING_GATES);
  });

  it("round-trips the new fields, clears them on re-ingest, and rejects bad rows", async () => {
    const { database, resource: active } = started();
    const repository = createDailyRedeploymentRepository(active.db);
    await repository.upsertPlan(NEW_PLAN, [NEW_POSITION]);

    const read = async () =>
      (await repository.getByDateOrLatest("2026-12-24")).snapshot;
    const stored = await read();
    expect(stored?.plan).toMatchObject({
      blockedProposalsJson: NEW_PLAN.blockedProposalsJson,
      bottomVerdict: "wait",
      bottomVerdictReason: "2 of 4 bottom signals confirmed",
    });
    expect(stored?.positions[0]?.gatesJson).toEqual(NEW_POSITION.gatesJson);

    for (const assignment of [
      "bottom_verdict = 'buy'",
      "bottom_verdict_reason = NULL",
      "bottom_verdict = NULL",
      "blocked_proposals_json = '{}'",
    ]) {
      await expect(
        database.query(
          `UPDATE daily_redeployment_plans SET ${assignment} WHERE plan_date = '2026-12-24'`
        )
      ).rejects.toThrow(/daily_redeployment_plans_/u);
    }
    await expect(
      database.query(
        `UPDATE daily_redeployment_positions
         SET gates_json = gates_json || gates_json WHERE plan_date = '2026-12-24'`
      )
    ).rejects.toThrow(/daily_redeployment_positions_json_check/u);
  });

  it("rolls back only when no stored plan uses the new fields", async () => {
    const { database, resource: active } = started();
    const rollback = await readFile(
      join(ROLLBACKS, `${migrationTag}.down.sql`),
      "utf8"
    );
    const repository = createDailyRedeploymentRepository(active.db);

    await expect(database.query(rollback)).rejects.toThrow(
      /positions with a bid\/ask gate exist/u
    );
    await database.query("ROLLBACK");
    await repository.upsertPlan(NEW_PLAN, []);
    await expect(database.query(rollback)).rejects.toThrow(
      /bottom verdict or blocked list exist/u
    );
    await database.query("ROLLBACK");

    // A same-day re-ingest from an older generator clears the new fields.
    await repository.upsertPlan(
      {
        ...NEW_PLAN,
        blockedProposalsJson: [],
        bottomVerdict: null,
        bottomVerdictReason: null,
      },
      []
    );
    await database.query(rollback);
    const columns = await database.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'daily_redeployment_plans'
         AND column_name IN ('blocked_proposals_json', 'bottom_verdict', 'bottom_verdict_reason')`
    );
    expect(columns).toEqual([]);
  });
});
