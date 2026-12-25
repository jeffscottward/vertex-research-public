import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  DAILY_REDEPLOYMENT_EXIT_RULE,
  type DailyRedeploymentPlanRow,
  type DailyRedeploymentPositionRow,
  dailyRedeploymentPlans,
  dailyRedeploymentPositions,
} from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  createDailyRedeploymentRepository,
  type DailyRedeploymentPlanUpsertInput,
  type DailyRedeploymentPositionUpsertInput,
  dailyRedeploymentStructuralFingerprint,
} from "./daily-redeployment-repository.ts";

const NOW = new Date("2026-12-18T05:00:00.000Z");

type Outcome = { resolve: unknown } | { reject: unknown };

const createFakeDb = (outcomes: Outcome[] = []) => {
  const queue = [...outcomes];
  const insertedValues: unknown[] = [];
  const calls: string[] = [];

  const next = (): Promise<unknown> => {
    const item = queue.shift();
    if (item === undefined) return Promise.resolve([]);
    if ("reject" in item) return Promise.reject(item.reject);
    return Promise.resolve(item.resolve);
  };

  const chain = (op: string) => {
    calls.push(op);
    const self: Record<string, unknown> = {
      from: () => self,
      limit: () => self,
      onConflictDoUpdate: () => self,
      orderBy: () => self,
      returning: () => self,
      set: () => self,
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown
      ) => next().then(onFulfilled, onRejected),
      values: (v: unknown) => {
        insertedValues.push(v);
        return self;
      },
      where: () => self,
    };
    return self;
  };

  const db = {
    delete: () => chain("delete"),
    insert: () => chain("insert"),
    select: () => chain("select"),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      calls.push("transaction");
      return fn(db);
    },
    update: () => chain("update"),
  };

  return { calls, db: db as unknown as DatabaseExecutor, insertedValues };
};

const samplePlanInput: DailyRedeploymentPlanUpsertInput = {
  blockedProposalsJson: [],
  bottomVerdict: null,
  bottomVerdictReason: null,
  bucketsJson: [
    {
      currentPct: 1,
      id: "trend",
      name: "Trend & index beta",
      status: "underweight",
      targetPct: 2,
    },
  ],
  currentAtRiskPct: 1,
  generatedAt: NOW,
  marketNotesJson: [
    {
      claimCounts: {
        cannotCheck: 0,
        contradicted: 0,
        supported: 1,
        unverified: 1,
      },
      confidence: "medium",
      id: "note-1",
      reviewBy: "2026-12-31",
      stance: "risk-off",
      theme: "Fed hike pressure",
    },
  ],
  nlvReferenceUsd: 360_000,
  nlvSource: "model_reference",
  phasesJson: [
    {
      durationDays: 2,
      executionMode: "manual_approval",
      id: "phase-open",
      label: "Next open",
      startDayOffset: 0,
      triggerCondition: "At regular open",
    },
  ],
  planDate: "2026-12-18",
  regimeSummary: "risk_off",
  reportUrlsJson: {
    htmlUrl: "https://omarchy-rig.example-tailnet.ts.net/reports/daily/",
    pdfFilename: "vertex-daily-redeployment-2026-12-18.pdf",
  },
  sourceMetadataJson: {
    generatorVersion: "1.0.0",
    optionChainAsOf: "2026-12-18T20:30:00Z",
    planId: "funded-lower-bar-pie",
    planVersion: 1,
    regimeAsOf: "2026-12-18T00:00:00Z",
    scheduledSlot: "2026-12-18T00:00:00-05:00",
  },
  summaryHeadline: "Defensive risk-off redeployment with defined-risk spreads",
  targetAtRiskPct: 4,
};

const samplePositionInput = (
  overrides: Partial<DailyRedeploymentPositionUpsertInput> = {}
): DailyRedeploymentPositionUpsertInput => ({
  action: "open",
  bucketId: "trend",
  contracts: 3,
  currentNlvPct: 0,
  dte: 45,
  executionMode: "manual_approval",
  exitRule: DAILY_REDEPLOYMENT_EXIT_RULE,
  gateInputsJson: {
    earningsWithin7Days: false,
    existingOpenPremiumUsd: 0,
    qualityHoldPassed: true,
  },
  gatesJson: [
    {
      detail: "ok",
      id: "defined_risk_options_only",
      label: "Options only",
      passed: true,
    },
    {
      detail: "ok",
      id: "max_loss_2pct_nlv",
      label: "Max loss <= 2%",
      passed: true,
    },
    {
      detail: "ok",
      id: "premium_cap_per_name",
      label: "Premium cap",
      passed: true,
    },
    {
      detail: "ok",
      id: "short_option_exclusions",
      label: "Selling exclusions",
      passed: true,
    },
    {
      detail: "ok",
      id: "standing_exit_rule",
      label: "Exit rule",
      passed: true,
    },
  ],
  legsJson: [
    {
      delta: 0.52,
      expiry: "2027-02-01",
      gamma: 0.02,
      iv: 0.21,
      optionType: "call",
      premium: 14.5,
      side: "long",
      strike: 720,
      theta: -0.15,
      vega: 0.4,
    },
    {
      delta: 0.31,
      expiry: "2027-02-01",
      gamma: 0.015,
      iv: 0.19,
      optionType: "call",
      premium: 8.5,
      side: "short",
      strike: 740,
      theta: -0.11,
      vega: 0.3,
    },
  ],
  maxLossNlvPct: 0.5,
  maxLossUsd: 1800,
  maxProfitUsd: 4200,
  phaseId: "phase-open",
  positionKey: "spy-trend-call-debit",
  rank: 1,
  rationale: "Core index trend vertical spread",
  spotPrice: 719.14,
  structure: "callDebitVertical",
  symbol: "SPY",
  targetNlvPct: 0.5,
  ...overrides,
});

const storedPlanRow = (planDate = "2026-12-18"): DailyRedeploymentPlanRow => ({
  ...samplePlanInput,
  planDate,
  updatedAt: NOW,
});

const storedPositionRow = (
  overrides: Partial<DailyRedeploymentPositionRow> = {}
): DailyRedeploymentPositionRow => ({
  ...samplePositionInput(),
  operatorNote: null,
  operatorPreference: "manual_pending",
  planDate: "2026-12-18",
  preferenceUpdatedAt: null,
  preferenceUpdatedBy: null,
  ...overrides,
});

describe("daily-redeployment schema & repository", () => {
  it("defines tables, composite PK, FK, indexes, and SQL checks", () => {
    const planCfg = getTableConfig(dailyRedeploymentPlans);
    const posCfg = getTableConfig(dailyRedeploymentPositions);
    expect(planCfg.name).toBe("daily_redeployment_plans");
    expect(planCfg.checks.length).toBe(7);
    expect(posCfg.name).toBe("daily_redeployment_positions");
    expect(posCfg.primaryKeys).toHaveLength(1);
    expect(posCfg.foreignKeys).toHaveLength(1);
    expect(posCfg.foreignKeys[0]?.reference().foreignTable).toBe(
      dailyRedeploymentPlans
    );
    expect(posCfg.indexes).toHaveLength(2);
    expect(posCfg.checks.length).toBe(6);
  });

  it("produces canonical structural fingerprints independent of leg order and live Greeks", () => {
    const base = samplePositionInput();
    const reordered = samplePositionInput({
      legsJson: [
        { ...base.legsJson[1]!, delta: 0.29, premium: 8.6 },
        { ...base.legsJson[0]!, delta: 0.55, premium: 14.8 },
      ],
    });
    expect(dailyRedeploymentStructuralFingerprint(base)).toBe(
      dailyRedeploymentStructuralFingerprint(reordered)
    );

    const diffExpiry = samplePositionInput({
      legsJson: [
        { ...base.legsJson[0]!, expiry: "2027-02-05" },
        { ...base.legsJson[1]!, expiry: "2027-02-01" },
      ],
    });
    expect(dailyRedeploymentStructuralFingerprint(base)).not.toBe(
      dailyRedeploymentStructuralFingerprint(diffExpiry)
    );

    const sameSideDiffTypeAndStrike = dailyRedeploymentStructuralFingerprint({
      action: "open",
      contracts: 1,
      legsJson: [
        { ...base.legsJson[0]!, optionType: "put", side: "long", strike: 710 },
        { ...base.legsJson[0]!, optionType: "call", side: "long", strike: 720 },
        { ...base.legsJson[0]!, optionType: "call", side: "long", strike: 715 },
      ],
      structure: "callDebitVertical",
      symbol: "SPY",
    });
    const sameSideDiffTypeAndStrikeB = dailyRedeploymentStructuralFingerprint({
      action: "open",
      contracts: 1,
      legsJson: [
        { ...base.legsJson[0]!, optionType: "call", side: "long", strike: 715 },
        { ...base.legsJson[0]!, optionType: "put", side: "long", strike: 710 },
        { ...base.legsJson[0]!, optionType: "call", side: "long", strike: 720 },
      ],
      structure: "callDebitVertical",
      symbol: "spy",
    });
    expect(sameSideDiffTypeAndStrike).toBe(sameSideDiffTypeAndStrikeB);
    expect(
      dailyRedeploymentStructuralFingerprint(
        samplePositionInput({ action: "trim" })
      )
    ).not.toBe(dailyRedeploymentStructuralFingerprint(base));
    expect(
      dailyRedeploymentStructuralFingerprint(
        samplePositionInput({ symbol: "QQQ" })
      )
    ).not.toBe(dailyRedeploymentStructuralFingerprint(base));

    const sameSideDiffExpiry = dailyRedeploymentStructuralFingerprint({
      action: "open",
      contracts: 1,
      legsJson: [
        {
          ...base.legsJson[0]!,
          expiry: "2027-03-01",
          optionType: "call",
          side: "long",
          strike: 720,
        },
        {
          ...base.legsJson[0]!,
          expiry: "2027-02-01",
          optionType: "call",
          side: "long",
          strike: 720,
        },
      ],
      structure: "callDebitVertical",
      symbol: "SPY",
    });
    expect(sameSideDiffExpiry).toContain("2027-02-01");
  });

  it("upserts a plan, preserves unchanged operator preferences, and resets changed structures", async () => {
    const existingApproved = storedPositionRow({
      operatorNote: "Looks good",
      operatorPreference: "approved_proposal",
      positionKey: "spy-trend-call-debit",
      preferenceUpdatedAt: NOW,
      preferenceUpdatedBy: "user-1",
    });
    const existingChangedStrike = storedPositionRow({
      executionMode: "auto_eligible_intraday",
      operatorNote: "Old auto",
      operatorPreference: "auto_rebalance_eligible",
      positionKey: "qqq-intraday",
      preferenceUpdatedAt: NOW,
      preferenceUpdatedBy: "user-1",
      rank: 2,
      symbol: "QQQ",
    });
    const existingDowngradedMode = storedPositionRow({
      executionMode: "auto_eligible_intraday",
      operatorNote: "Was auto",
      operatorPreference: "auto_rebalance_eligible",
      positionKey: "iwm-downgraded",
      preferenceUpdatedAt: NOW,
      preferenceUpdatedBy: "user-1",
      rank: 3,
      symbol: "IWM",
    });

    const { db, insertedValues } = createFakeDb([
      { resolve: [] }, // insert plan
      {
        resolve: [
          existingApproved,
          existingChangedStrike,
          existingDowngradedMode,
        ],
      }, // select existing positions
      { resolve: [] }, // delete existing positions
      { resolve: [] }, // insert new positions
    ]);

    const repo = createDailyRedeploymentRepository(db, () => NOW);
    const result = await repo.upsertPlan(samplePlanInput, [
      samplePositionInput({ positionKey: "spy-trend-call-debit", rank: 1 }),
      samplePositionInput({
        contracts: 5, // changed contract count -> resets preference
        executionMode: "auto_eligible_intraday",
        positionKey: "qqq-intraday",
        rank: 2,
        symbol: "QQQ",
      }),
      samplePositionInput({
        // same structure/legs but downgraded executionMode -> resets auto preference
        executionMode: "manual_approval",
        positionKey: "iwm-downgraded",
        rank: 3,
        symbol: "IWM",
      }),
    ]);

    expect(result).toEqual({
      planDate: "2026-12-18",
      positionCount: 3,
      storedAt: NOW,
    });
    const insertedPositions =
      insertedValues[1] as DailyRedeploymentPositionRow[];
    expect(insertedPositions[0]?.operatorPreference).toBe("approved_proposal");
    expect(insertedPositions[0]?.operatorNote).toBe("Looks good");
    expect(insertedPositions[1]?.operatorPreference).toBe("manual_pending");
    expect(insertedPositions[1]?.operatorNote).toBeNull();
    expect(insertedPositions[2]?.operatorPreference).toBe("manual_pending");
  });

  it.each([
    {
      expected: "approved_proposal",
      saved: "approved_proposal",
      status: "pass",
    },
    {
      expected: "manual_pending",
      saved: "approved_proposal",
      status: "blocked",
    },
    {
      expected: "manual_pending",
      saved: "approved_proposal",
      status: "not_live",
    },
    { expected: "skipped", saved: "skipped", status: "blocked" },
  ] as const)(
    "turns a saved $saved into $expected when the re-ingested bid/ask check is $status",
    async ({ expected, saved, status }) => {
      const { db, insertedValues } = createFakeDb([
        { resolve: [] }, // insert plan
        {
          resolve: [
            storedPositionRow({
              operatorNote: "Saved note",
              operatorPreference: saved,
              preferenceUpdatedAt: NOW,
              preferenceUpdatedBy: "user-1",
            }),
          ],
        }, // select existing positions
      ]);
      const base = samplePositionInput();
      await createDailyRedeploymentRepository(db, () => NOW).upsertPlan(
        samplePlanInput,
        [
          {
            ...base,
            gatesJson: [
              ...base.gatesJson,
              {
                detail: "quote detail",
                id: "bid_ask_spread",
                label: "Bid/ask spread",
                passed: status === "pass",
                status,
              },
            ],
          },
        ]
      );
      const [inserted] = insertedValues[1] as DailyRedeploymentPositionRow[];
      expect(inserted?.operatorPreference).toBe(expected);
      expect(inserted?.operatorNote).toBe(
        expected === saved ? "Saved note" : null
      );
    }
  );

  it("handles upserting a plan with zero positions", async () => {
    const { db, insertedValues } = createFakeDb([
      { resolve: [] }, // insert plan
      { resolve: [] }, // select existing
      { resolve: [] }, // delete existing
    ]);
    const repo = createDailyRedeploymentRepository(db);
    const result = await repo.upsertPlan(samplePlanInput, []);
    expect(result.positionCount).toBe(0);
    expect(insertedValues).toHaveLength(1);
  });

  it("reads empty, latest, cached date, older date, and missing date via getByDateOrLatest", async () => {
    // 1. Empty table
    const emptyDb = createFakeDb([{ resolve: [] }]);
    const emptyRepo = createDailyRedeploymentRepository(emptyDb.db, () => NOW);
    expect(await emptyRepo.getByDateOrLatest()).toEqual({
      recentPlans: [],
      snapshot: null,
    });

    // 2. Latest with multiple positions + summary counts
    const p1 = storedPlanRow("2026-12-18");
    const p2 = storedPlanRow("2026-12-17");
    const pos1 = storedPositionRow({
      operatorPreference: "approved_proposal",
      planDate: "2026-12-18",
      positionKey: "p1",
      rank: 1,
    });
    const pos2 = storedPositionRow({
      executionMode: "auto_eligible_intraday",
      operatorPreference: "auto_rebalance_eligible",
      planDate: "2026-12-18",
      positionKey: "p2",
      rank: 2,
    });
    const latestDb = createFakeDb([
      { resolve: [p1, p2] },
      { resolve: [pos1, pos2] },
    ]);
    const latest = await createDailyRedeploymentRepository(
      latestDb.db,
      () => NOW
    ).getByDateOrLatest();
    expect(latest.snapshot?.plan.planDate).toBe("2026-12-18");
    expect(latest.snapshot?.positions).toHaveLength(2);
    expect(latest.recentPlans[0]).toMatchObject({
      approvedCount: 1,
      autoEligibleCount: 1,
      passedGateCount: 2,
      planDate: "2026-12-18",
      positionCount: 2,
    });
    expect(latest.recentPlans[1]?.positionCount).toBe(0);

    // 3. Specific date present in recent window
    const byRecentDb = createFakeDb([
      { resolve: [p1, p2] },
      { resolve: [pos1] },
      { resolve: [] }, // fallback query for p2 positions since p2 had none in map
    ]);
    const byRecent = await createDailyRedeploymentRepository(
      byRecentDb.db,
      () => NOW
    ).getByDateOrLatest("2026-12-17");
    expect(byRecent.snapshot?.plan.planDate).toBe("2026-12-17");

    // 4. Older date fetched outside recent window
    const olderPlan = storedPlanRow("2026-10-01");
    const olderPos = storedPositionRow({ planDate: "2026-10-01" });
    const olderDb = createFakeDb([
      { resolve: [p1] },
      { resolve: [pos1] },
      { resolve: [olderPlan] },
      { resolve: [olderPos] },
    ]);
    const byOlder = await createDailyRedeploymentRepository(
      olderDb.db,
      () => NOW
    ).getByDateOrLatest("2026-10-01");
    expect(byOlder.snapshot?.plan.planDate).toBe("2026-10-01");
    expect(byOlder.snapshot?.positions).toHaveLength(1);

    // 5. Missing date returns null snapshot with recent plans
    const missingDb = createFakeDb([
      { resolve: [p1] },
      { resolve: [pos1] },
      { resolve: [] },
    ]);
    const missing = await createDailyRedeploymentRepository(
      missingDb.db,
      () => NOW
    ).getByDateOrLatest("2025-01-01");
    expect(missing.snapshot).toBeNull();
    expect(missing.recentPlans).toHaveLength(1);
  });

  it("gets single position, updates preference, and lists 3x leveraged ETF symbols", async () => {
    const pos = storedPositionRow({
      operatorNote: "Approved for open",
      operatorPreference: "approved_proposal",
      preferenceUpdatedAt: NOW,
      preferenceUpdatedBy: "user-1",
    });

    const { db } = createFakeDb([
      { resolve: [pos] }, // getPosition hit
      { resolve: [] }, // getPosition miss
      { resolve: [pos] }, // setPreference hit
      { resolve: [] }, // setPreference miss
      { resolve: [{ symbol: "tqqq" }, { symbol: "SOXL" }] }, // listThreeXLeveragedSymbols
    ]);

    const repo = createDailyRedeploymentRepository(db, () => NOW);
    expect(
      await repo.getPosition("2026-12-18", "spy-trend-call-debit")
    ).toEqual(pos);
    expect(await repo.getPosition("2026-12-18", "missing")).toBeNull();

    expect(
      await repo.setPreference({
        note: "Approved for open",
        planDate: "2026-12-18",
        positionKey: "spy-trend-call-debit",
        preference: "approved_proposal",
        updatedBy: "user-1",
      })
    ).toEqual(pos);
    expect(
      await repo.setPreference({
        note: null,
        planDate: "2026-12-18",
        positionKey: "missing",
        preference: "skipped",
        updatedBy: "user-1",
      })
    ).toBeNull();

    expect(await repo.listThreeXLeveragedSymbols()).toEqual(["TQQQ", "SOXL"]);
  });
});
