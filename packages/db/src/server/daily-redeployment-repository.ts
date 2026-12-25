// What: Drizzle repository for proposal-only daily midnight redeployment plans and positions.
// Used by: packages/db/src/server/repositories.ts and packages/api/src/server/daily-redeployment.ts.
// See: packages/db/src/schema/daily-redeployment.ts; docs/specs/research/daily-redeployment-plan.md.
import { and, asc, desc, eq, sql } from "drizzle-orm";

import {
  type DAILY_REDEPLOYMENT_EXIT_RULE,
  type DailyRedeploymentAction,
  type DailyRedeploymentBlockedProposalRecord,
  type DailyRedeploymentBottomVerdict,
  type DailyRedeploymentBucketRecord,
  type DailyRedeploymentExecutionMode,
  type DailyRedeploymentGateInputsRecord,
  type DailyRedeploymentGateVerdictRecord,
  type DailyRedeploymentLegRecord,
  type DailyRedeploymentMarketNoteRecord,
  type DailyRedeploymentNlvSource,
  type DailyRedeploymentPhaseRecord,
  type DailyRedeploymentPlanRow,
  type DailyRedeploymentPositionRow,
  type DailyRedeploymentPreference,
  type DailyRedeploymentRegime,
  type DailyRedeploymentReportUrlsRecord,
  type DailyRedeploymentSourceMetadataRecord,
  type DailyRedeploymentStructure,
  dailyRedeploymentPlans,
  dailyRedeploymentPositions,
  leveragedEtfUniverse,
} from "../schema/index.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";

export const DAILY_REDEPLOYMENT_RECENT_LIMIT = 30;

export type DailyRedeploymentPlanUpsertInput = Readonly<{
  planDate: string;
  generatedAt: Date;
  regimeSummary: DailyRedeploymentRegime;
  nlvReferenceUsd: number;
  nlvSource: DailyRedeploymentNlvSource;
  currentAtRiskPct: number;
  targetAtRiskPct: number;
  summaryHeadline: string;
  bottomVerdict: DailyRedeploymentBottomVerdict | null;
  bottomVerdictReason: string | null;
  blockedProposalsJson: readonly DailyRedeploymentBlockedProposalRecord[];
  bucketsJson: readonly DailyRedeploymentBucketRecord[];
  phasesJson: readonly DailyRedeploymentPhaseRecord[];
  marketNotesJson: readonly DailyRedeploymentMarketNoteRecord[];
  reportUrlsJson: DailyRedeploymentReportUrlsRecord;
  sourceMetadataJson: DailyRedeploymentSourceMetadataRecord;
}>;

export type DailyRedeploymentPositionUpsertInput = Readonly<{
  positionKey: string;
  rank: number;
  symbol: string;
  bucketId: string;
  action: DailyRedeploymentAction;
  structure: DailyRedeploymentStructure;
  executionMode: DailyRedeploymentExecutionMode;
  phaseId: string;
  currentNlvPct: number;
  targetNlvPct: number;
  maxLossNlvPct: number;
  maxLossUsd: number;
  maxProfitUsd: number | null;
  spotPrice: number;
  contracts: number;
  dte: number;
  exitRule: typeof DAILY_REDEPLOYMENT_EXIT_RULE;
  legsJson: readonly DailyRedeploymentLegRecord[];
  gateInputsJson: DailyRedeploymentGateInputsRecord;
  gatesJson: readonly DailyRedeploymentGateVerdictRecord[];
  rationale: string;
}>;

export type DailyRedeploymentPlanSummaryRecord = Readonly<{
  planDate: string;
  generatedAt: Date;
  regimeSummary: DailyRedeploymentRegime;
  targetAtRiskPct: number;
  positionCount: number;
  passedGateCount: number;
  approvedCount: number;
  autoEligibleCount: number;
}>;

export type DailyRedeploymentPlanSnapshot = Readonly<{
  plan: DailyRedeploymentPlanRow;
  positions: readonly DailyRedeploymentPositionRow[];
}>;

export type DailyRedeploymentReadResult = Readonly<{
  snapshot: DailyRedeploymentPlanSnapshot | null;
  recentPlans: readonly DailyRedeploymentPlanSummaryRecord[];
}>;

export type DailyRedeploymentSetPreferenceInput = Readonly<{
  planDate: string;
  positionKey: string;
  preference: DailyRedeploymentPreference;
  note: string | null;
  updatedBy: string;
}>;

export type DailyRedeploymentUpsertResult = Readonly<{
  planDate: string;
  positionCount: number;
  storedAt: Date;
}>;

export type DailyRedeploymentRepository = Readonly<{
  upsertPlan: (
    plan: DailyRedeploymentPlanUpsertInput,
    positions: readonly DailyRedeploymentPositionUpsertInput[]
  ) => Promise<DailyRedeploymentUpsertResult>;
  getByDateOrLatest: (
    planDate?: string
  ) => Promise<DailyRedeploymentReadResult>;
  getPosition: (
    planDate: string,
    positionKey: string
  ) => Promise<DailyRedeploymentPositionRow | null>;
  setPreference: (
    input: DailyRedeploymentSetPreferenceInput
  ) => Promise<DailyRedeploymentPositionRow | null>;
  listThreeXLeveragedSymbols: () => Promise<readonly string[]>;
}>;

/**
 * Canonical structural fingerprint used to decide whether an operator's saved
 * preference survives a same-day re-ingest. Live mid/Greek ticks do not change
 * this fingerprint; changes to structure, contract count, or leg strikes/expiries do.
 */
export const dailyRedeploymentStructuralFingerprint = (
  position: Readonly<{
    action: DailyRedeploymentAction;
    contracts: number;
    legsJson: readonly DailyRedeploymentLegRecord[];
    structure: DailyRedeploymentStructure;
    symbol: string;
  }>
): string => {
  const sortedLegs = [...position.legsJson]
    .map((leg) => ({
      expiry: leg.expiry,
      optionType: leg.optionType,
      side: leg.side,
      strike: leg.strike,
    }))
    .sort((left, right) => {
      const sideDiff = left.side.localeCompare(right.side);
      if (sideDiff !== 0) return sideDiff;
      const typeDiff = left.optionType.localeCompare(right.optionType);
      if (typeDiff !== 0) return typeDiff;
      const expDiff = left.expiry.localeCompare(right.expiry);
      if (expDiff !== 0) return expDiff;
      return left.strike - right.strike;
    });
  return JSON.stringify({
    action: position.action,
    contracts: position.contracts,
    legs: sortedLegs,
    structure: position.structure,
    symbol: position.symbol.toUpperCase(),
  });
};

export const createDailyRedeploymentRepository = (
  database: DatabaseExecutor,
  now: () => Date = () => new Date()
): DailyRedeploymentRepository => ({
  getByDateOrLatest: async (planDate) => {
    const recentRows = await database
      .select()
      .from(dailyRedeploymentPlans)
      .orderBy(desc(dailyRedeploymentPlans.planDate))
      .limit(DAILY_REDEPLOYMENT_RECENT_LIMIT);

    if (recentRows.length === 0) {
      return { recentPlans: [], snapshot: null };
    }

    const recentDates = recentRows.map((row) => row.planDate);
    const allRecentPositions = await database
      .select()
      .from(dailyRedeploymentPositions)
      .where(
        sql`${dailyRedeploymentPositions.planDate} in (${sql.join(
          recentDates.map((d) => sql`${d}`),
          sql`, `
        )})`
      )
      .orderBy(asc(dailyRedeploymentPositions.rank));

    const positionsByDate = new Map<string, DailyRedeploymentPositionRow[]>();
    for (const pos of allRecentPositions) {
      const bucket = positionsByDate.get(pos.planDate);
      if (bucket === undefined) {
        positionsByDate.set(pos.planDate, [pos]);
      } else {
        bucket.push(pos);
      }
    }

    const recentPlans: DailyRedeploymentPlanSummaryRecord[] = recentRows.map(
      (row) => {
        const list = positionsByDate.get(row.planDate) ?? [];
        return {
          approvedCount: list.filter(
            (item) => item.operatorPreference === "approved_proposal"
          ).length,
          autoEligibleCount: list.filter(
            (item) => item.operatorPreference === "auto_rebalance_eligible"
          ).length,
          generatedAt: row.generatedAt,
          passedGateCount: list.filter((item) =>
            item.gatesJson.every((gate) => gate.passed)
          ).length,
          planDate: row.planDate,
          positionCount: list.length,
          regimeSummary: row.regimeSummary,
          targetAtRiskPct: row.targetAtRiskPct,
        };
      }
    );

    const targetPlan =
      planDate === undefined
        ? recentRows[0]
        : (recentRows.find((row) => row.planDate === planDate) ??
          (
            await database
              .select()
              .from(dailyRedeploymentPlans)
              .where(eq(dailyRedeploymentPlans.planDate, planDate))
              .limit(1)
          )[0]);

    if (targetPlan === undefined) {
      return { recentPlans, snapshot: null };
    }

    const targetPositions =
      positionsByDate.get(targetPlan.planDate) ??
      (await database
        .select()
        .from(dailyRedeploymentPositions)
        .where(eq(dailyRedeploymentPositions.planDate, targetPlan.planDate))
        .orderBy(asc(dailyRedeploymentPositions.rank)));

    return {
      recentPlans,
      snapshot: {
        plan: targetPlan,
        positions: targetPositions,
      },
    };
  },

  getPosition: async (planDate, positionKey) => {
    const rows = await database
      .select()
      .from(dailyRedeploymentPositions)
      .where(
        and(
          eq(dailyRedeploymentPositions.planDate, planDate),
          eq(dailyRedeploymentPositions.positionKey, positionKey)
        )
      )
      .limit(1);
    return rows[0] ?? null;
  },

  listThreeXLeveragedSymbols: async () => {
    const rows = await database
      .select({ symbol: leveragedEtfUniverse.symbol })
      .from(leveragedEtfUniverse)
      .where(sql`abs(${leveragedEtfUniverse.leverage}) >= 3`);
    return rows.map((row) => row.symbol.toUpperCase());
  },

  setPreference: async (input) => {
    const updatedAt = now();
    const rows = await database
      .update(dailyRedeploymentPositions)
      .set({
        operatorNote: input.note,
        operatorPreference: input.preference,
        preferenceUpdatedAt: updatedAt,
        preferenceUpdatedBy: input.updatedBy,
      })
      .where(
        and(
          eq(dailyRedeploymentPositions.planDate, input.planDate),
          eq(dailyRedeploymentPositions.positionKey, input.positionKey)
        )
      )
      .returning();
    return rows[0] ?? null;
  },
  upsertPlan: async (plan, positions) => {
    const storedAt = now();
    await withTransaction(database, async (tx) => {
      await tx
        .insert(dailyRedeploymentPlans)
        .values({
          blockedProposalsJson: plan.blockedProposalsJson,
          bottomVerdict: plan.bottomVerdict,
          bottomVerdictReason: plan.bottomVerdictReason,
          bucketsJson: plan.bucketsJson,
          currentAtRiskPct: plan.currentAtRiskPct,
          generatedAt: plan.generatedAt,
          marketNotesJson: plan.marketNotesJson,
          nlvReferenceUsd: plan.nlvReferenceUsd,
          nlvSource: plan.nlvSource,
          phasesJson: plan.phasesJson,
          planDate: plan.planDate,
          regimeSummary: plan.regimeSummary,
          reportUrlsJson: plan.reportUrlsJson,
          sourceMetadataJson: plan.sourceMetadataJson,
          summaryHeadline: plan.summaryHeadline,
          targetAtRiskPct: plan.targetAtRiskPct,
          updatedAt: storedAt,
        })
        .onConflictDoUpdate({
          set: {
            blockedProposalsJson: plan.blockedProposalsJson,
            bottomVerdict: plan.bottomVerdict,
            bottomVerdictReason: plan.bottomVerdictReason,
            bucketsJson: plan.bucketsJson,
            currentAtRiskPct: plan.currentAtRiskPct,
            generatedAt: plan.generatedAt,
            marketNotesJson: plan.marketNotesJson,
            nlvReferenceUsd: plan.nlvReferenceUsd,
            nlvSource: plan.nlvSource,
            phasesJson: plan.phasesJson,
            regimeSummary: plan.regimeSummary,
            reportUrlsJson: plan.reportUrlsJson,
            sourceMetadataJson: plan.sourceMetadataJson,
            summaryHeadline: plan.summaryHeadline,
            targetAtRiskPct: plan.targetAtRiskPct,
            updatedAt: storedAt,
          },
          target: dailyRedeploymentPlans.planDate,
        });

      const existingRows = await tx
        .select()
        .from(dailyRedeploymentPositions)
        .where(eq(dailyRedeploymentPositions.planDate, plan.planDate));
      const existingByKey = new Map(
        existingRows.map((row) => [row.positionKey, row] as const)
      );

      await tx
        .delete(dailyRedeploymentPositions)
        .where(eq(dailyRedeploymentPositions.planDate, plan.planDate));

      if (positions.length === 0) {
        return;
      }

      const rowsToInsert = positions.map((position) => {
        const previous = existingByKey.get(position.positionKey);
        const allGatesPassed = position.gatesJson.every((gate) => gate.passed);
        const requiresPassingGates =
          previous?.operatorPreference === "approved_proposal" ||
          previous?.operatorPreference === "auto_rebalance_eligible";
        const keepPreference =
          previous !== undefined &&
          dailyRedeploymentStructuralFingerprint(previous) ===
            dailyRedeploymentStructuralFingerprint(position) &&
          (!requiresPassingGates || allGatesPassed) &&
          (previous.operatorPreference !== "auto_rebalance_eligible" ||
            position.executionMode === "auto_eligible_intraday");

        return {
          action: position.action,
          bucketId: position.bucketId,
          contracts: position.contracts,
          currentNlvPct: position.currentNlvPct,
          dte: position.dte,
          executionMode: position.executionMode,
          exitRule: position.exitRule,
          gateInputsJson: position.gateInputsJson,
          gatesJson: position.gatesJson,
          legsJson: position.legsJson,
          maxLossNlvPct: position.maxLossNlvPct,
          maxLossUsd: position.maxLossUsd,
          maxProfitUsd: position.maxProfitUsd,
          operatorNote: keepPreference ? previous.operatorNote : null,
          operatorPreference: keepPreference
            ? previous.operatorPreference
            : "manual_pending",
          phaseId: position.phaseId,
          planDate: plan.planDate,
          positionKey: position.positionKey,
          preferenceUpdatedAt: keepPreference
            ? previous.preferenceUpdatedAt
            : null,
          preferenceUpdatedBy: keepPreference
            ? previous.preferenceUpdatedBy
            : null,
          rank: position.rank,
          rationale: position.rationale,
          spotPrice: position.spotPrice,
          structure: position.structure,
          symbol: position.symbol,
          targetNlvPct: position.targetNlvPct,
        };
      });

      await tx.insert(dailyRedeploymentPositions).values(rowsToInsert);
    });

    return {
      planDate: plan.planDate,
      positionCount: positions.length,
      storedAt,
    };
  },
});
