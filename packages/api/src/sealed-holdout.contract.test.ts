import { describe, expect, it } from "vitest";

import { appContract } from "./contract.ts";
import {
  SEALED_HOLDOUT_API_ERRORS,
  SEALED_HOLDOUT_LIST_MAX,
  SEALED_HOLDOUT_RESULT_VERDICT_VALUES,
  SEALED_HOLDOUT_SCOPE_VALUES,
  SEALED_HOLDOUT_STATUS_VALUES,
  SEALED_HOLDOUT_VERDICT_VALUES,
  SEALED_HOLDOUT_WINDOW_REASON_VALUES,
  SealedHoldoutAbandonInputSchema,
  SealedHoldoutCheckWindowInputSchema,
  SealedHoldoutCheckWindowOutputSchema,
  SealedHoldoutConsumeInputSchema,
  SealedHoldoutGetByScopeInputSchema,
  SealedHoldoutGetByScopeOutputSchema,
  SealedHoldoutGetInputSchema,
  SealedHoldoutGetOutputSchema,
  SealedHoldoutListInputSchema,
  SealedHoldoutListOutputSchema,
  SealedHoldoutRecordResultInputSchema,
  SealedHoldoutRecordResultOutputSchema,
  SealedHoldoutResultVerdictSchema,
  SealedHoldoutSchema,
  SealedHoldoutScopeSchema,
  SealedHoldoutSealInputSchema,
  SealedHoldoutStatusSchema,
  SealedHoldoutVerdictSchema,
  SealedHoldoutWindowReasonSchema,
} from "./contracts/sealed-holdout.ts";

const SHA256_A = "a".repeat(64);

const sampleHoldout = () => ({
  id: "sh-1",
  scope: "strategy" as const,
  scopeKey: "strat-1",
  strategyId: "strat-1",
  taskId: null,
  instruments: "SPY",
  dataSource: "ibkr-daily",
  holdoutStart: "2024-01-01",
  holdoutEnd: "2025-12-31",
  status: "sealed" as const,
  sealedAt: new Date("2026-01-01T00:00:00Z"),
  sealedBy: "operator@vertex.test",
  sealNotes: "Pre-registered final holdout",
  specHash: null,
  trialCountAtConsume: null,
  consumedAt: null,
  consumedBy: null,
  consumedByTaskId: null,
  consumeNotes: null,
  resultBacktestId: null,
  verdict: null,
  verdictSummary: null,
  completedAt: null,
});

const sampleBacktest = () => ({
  taskId: "task-1",
  strategyId: "strat-1",
  strategy: "Momentum V1",
  instruments: "SPY",
  periodStart: "2024-01-01",
  periodEnd: "2025-12-31",
  dataSource: "ibkr-daily",
});

describe("agentOps.sealedHoldout contract", () => {
  it("mounts all eight sealed-holdout procedures on appContract.agentOps.sealedHoldout", () => {
    expect(Object.keys(appContract.agentOps.sealedHoldout).sort()).toEqual([
      "abandon",
      "checkWindow",
      "consume",
      "get",
      "getByScope",
      "list",
      "recordResult",
      "seal",
    ]);
  });

  it("pins all enum values and error HTTP statuses", () => {
    expect(SEALED_HOLDOUT_SCOPE_VALUES).toEqual(["strategy", "task"]);
    expect(SEALED_HOLDOUT_STATUS_VALUES).toEqual([
      "sealed",
      "consumed",
      "completed",
    ]);
    expect(SEALED_HOLDOUT_VERDICT_VALUES).toEqual([
      "passed",
      "failed",
      "inconclusive",
      "abandoned",
    ]);
    expect(SEALED_HOLDOUT_RESULT_VERDICT_VALUES).toEqual([
      "passed",
      "failed",
      "inconclusive",
    ]);
    expect(SEALED_HOLDOUT_WINDOW_REASON_VALUES).toEqual([
      "no_holdout",
      "disjoint_window",
      "sealed_window_blocked",
      "consumed_requires_holdout_record",
      "completed_retest_blocked",
    ]);
    expect(SealedHoldoutScopeSchema.parse("strategy")).toBe("strategy");
    expect(SealedHoldoutStatusSchema.parse("consumed")).toBe("consumed");
    expect(SealedHoldoutVerdictSchema.parse("abandoned")).toBe("abandoned");
    expect(SealedHoldoutResultVerdictSchema.parse("passed")).toBe("passed");
    expect(
      SealedHoldoutWindowReasonSchema.parse("completed_retest_blocked")
    ).toBe("completed_retest_blocked");

    expect(SEALED_HOLDOUT_API_ERRORS.UNAUTHORIZED.status).toBe(401);
    expect(SEALED_HOLDOUT_API_ERRORS.FORBIDDEN.status).toBe(403);
    expect(SEALED_HOLDOUT_API_ERRORS.NOT_FOUND.status).toBe(404);
    expect(SEALED_HOLDOUT_API_ERRORS.VALIDATION_ERROR.status).toBe(422);
    expect(SEALED_HOLDOUT_API_ERRORS.HOLDOUT_ALREADY_SEALED.status).toBe(409);
    expect(SEALED_HOLDOUT_API_ERRORS.HOLDOUT_CONTAMINATED.status).toBe(409);
    expect(SEALED_HOLDOUT_API_ERRORS.HOLDOUT_ALREADY_CONSUMED.status).toBe(409);
    expect(SEALED_HOLDOUT_API_ERRORS.HOLDOUT_NOT_CONSUMED.status).toBe(409);
    expect(SEALED_HOLDOUT_API_ERRORS.HOLDOUT_WINDOW_BLOCKED.status).toBe(409);
    expect(SEALED_HOLDOUT_API_ERRORS.STORAGE_ERROR.status).toBe(503);
  });

  it("validates seal inputs including real calendar dates and strict window order", () => {
    expect(
      SealedHoldoutSealInputSchema.parse({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2024-12-31",
      }).holdoutEnd
    ).toBe("2024-12-31");

    // Equal dates rejected
    expect(
      SealedHoldoutSealInputSchema.safeParse({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2024-01-01",
      }).success
    ).toBe(false);

    // Inverted dates rejected
    expect(
      SealedHoldoutSealInputSchema.safeParse({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-06-01",
        holdoutEnd: "2024-01-01",
      }).success
    ).toBe(false);

    // Non-existent calendar date rejected (Feb 31)
    expect(
      SealedHoldoutSealInputSchema.safeParse({
        scope: "task",
        scopeKey: "task-1",
        instruments: "QQQ",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-02-31",
        holdoutEnd: "2024-12-31",
      }).success
    ).toBe(false);

    // Year 0000 rejected (Postgres date does not support year 0)
    expect(
      SealedHoldoutSealInputSchema.safeParse({
        scope: "task",
        scopeKey: "task-1",
        instruments: "QQQ",
        dataSource: "ibkr-daily",
        holdoutStart: "0000-01-01",
        holdoutEnd: "2024-12-31",
      }).success
    ).toBe(false);

    // Unknown extra field rejected (.strict())
    expect(
      SealedHoldoutSealInputSchema.safeParse({
        scope: "task",
        scopeKey: "task-1",
        instruments: "QQQ",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2024-12-31",
        extra: true,
      }).success
    ).toBe(false);
  });

  it("validates consume, recordResult, abandon, get, getByScope, list, and checkWindow schemas", () => {
    expect(
      SealedHoldoutConsumeInputSchema.parse({
        id: "sh-1",
        specHash: SHA256_A,
        consumedByTaskId: "task-1",
        consumeNotes: "Frozen spec",
      }).specHash
    ).toBe(SHA256_A);

    // Uppercase or short hash rejected
    expect(
      SealedHoldoutConsumeInputSchema.safeParse({
        id: "sh-1",
        specHash: "A".repeat(64),
      }).success
    ).toBe(false);
    expect(
      SealedHoldoutConsumeInputSchema.safeParse({
        id: "sh-1",
        specHash: "abc123",
      }).success
    ).toBe(false);

    expect(
      SealedHoldoutRecordResultInputSchema.parse({
        id: "sh-1",
        verdict: "passed",
        verdictSummary: "Holdout Sharpe 1.24",
        backtest: sampleBacktest(),
      }).verdict
    ).toBe("passed");

    // "abandoned" is not a valid recordResult verdict
    expect(
      SealedHoldoutRecordResultInputSchema.safeParse({
        id: "sh-1",
        verdict: "abandoned",
        backtest: sampleBacktest(),
      }).success
    ).toBe(false);

    expect(
      SealedHoldoutAbandonInputSchema.parse({
        id: "sh-1",
        verdictSummary: "Data vendor outage during final holdout execution",
      }).id
    ).toBe("sh-1");
    expect(
      SealedHoldoutAbandonInputSchema.safeParse({
        id: "sh-1",
        verdictSummary: "   ",
      }).success
    ).toBe(false);

    expect(SealedHoldoutGetInputSchema.parse({ id: "sh-1" }).id).toBe("sh-1");
    expect(
      SealedHoldoutGetByScopeInputSchema.parse({
        scope: "strategy",
        scopeKey: "strat-1",
      }).scopeKey
    ).toBe("strat-1");

    expect(
      SealedHoldoutListInputSchema.parse({
        scope: "strategy",
        status: "completed",
        limit: SEALED_HOLDOUT_LIST_MAX,
      }).limit
    ).toBe(SEALED_HOLDOUT_LIST_MAX);
    expect(
      SealedHoldoutListInputSchema.safeParse({
        limit: SEALED_HOLDOUT_LIST_MAX + 1,
      }).success
    ).toBe(false);

    expect(
      SealedHoldoutCheckWindowInputSchema.parse({
        scope: "strategy",
        scopeKey: "strat-1",
        periodStart: "2023-01-01",
        periodEnd: "2023-01-01",
      }).periodStart
    ).toBe("2023-01-01");
    expect(
      SealedHoldoutCheckWindowInputSchema.safeParse({
        scope: "strategy",
        scopeKey: "strat-1",
        periodStart: "2023-12-31",
        periodEnd: "2023-01-01",
      }).success
    ).toBe(false);

    const holdout = sampleHoldout();
    expect(SealedHoldoutSchema.parse(holdout).id).toBe("sh-1");
    expect(SealedHoldoutGetOutputSchema.parse({ holdout }).holdout.id).toBe(
      "sh-1"
    );
    expect(
      SealedHoldoutGetByScopeOutputSchema.parse({ holdout: null }).holdout
    ).toBeNull();
    expect(
      SealedHoldoutListOutputSchema.parse({ holdouts: [holdout] }).holdouts
    ).toHaveLength(1);
    expect(
      SealedHoldoutRecordResultOutputSchema.parse({
        holdout,
        backtestId: "bt-1",
      }).backtestId
    ).toBe("bt-1");
    expect(
      SealedHoldoutCheckWindowOutputSchema.parse({
        allowed: false,
        reason: "sealed_window_blocked",
        holdout,
      }).allowed
    ).toBe(false);
  });
});
