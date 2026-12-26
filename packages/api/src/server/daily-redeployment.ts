// What: oRPC procedures for proposal-only daily midnight redeployment plans (dailyRedeployment.*).
// Used by: packages/api/src/server/router.ts.
// See: packages/api/src/contracts/daily-redeployment.ts; docs/specs/research/daily-redeployment-plan.md.
// Strictly proposal and preference storage only: zero execution, broker, order, or arming imports.
import type {
  DailyRedeploymentBlockedProposalRecord,
  DailyRedeploymentPlanRow,
  DailyRedeploymentPositionRow,
} from "@darkfactory/db/schema";
import type { DailyRedeploymentRepository } from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type {
  DailyRedeploymentIngestInput,
  DailyRedeploymentPlanOutput,
  DailyRedeploymentPositionOutput,
} from "../contracts/daily-redeployment.ts";
import { GOLIVE_STANDING_MAX_LOSS_PCT } from "../contracts/golive-drafts.ts";
import {
  computeOptionPayoffProfile,
  evaluateRedeploymentGates,
  summarizeRedeploymentGates,
} from "../daily-redeployment-math.ts";
import {
  buildHoldingsOverlap,
  type OverlapHoldings,
  overlapSymbols,
} from "../portfolio-risk/holdings-overlap.ts";
import { heldUnderlyings } from "../portfolio-risk/portfolio-risk-report.ts";
import { OWNER_RISK_CAPS } from "../risk-allocator.ts";
import { type ApiContext, releaseRequestDatabase } from "./context.ts";
import { IbkrMonitorError, readIbkrMonitorSnapshot } from "./ibkr-monitor.ts";
import { requireOperator } from "./operator-access.ts";
import { loadRiskHistory } from "./portfolio-risk.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

const api = implement(appContract).$context<ApiContext>();

type Failures = Readonly<{
  BAD_REQUEST: (options?: { message?: string }) => Error;
  FORBIDDEN: (options?: { message?: string }) => Error;
  NOT_FOUND: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
}>;

const repositoryFor = (
  context: ApiContext,
  failures: Failures
): DailyRedeploymentRepository => {
  const repository = context.repositories.dailyRedeployment;
  if (repository === undefined) {
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Daily redeployment"),
    });
  }
  return repository;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

const toPositionOutput = (
  row: DailyRedeploymentPositionRow,
  bucketNameById: ReadonlyMap<string, string>,
  phaseLabelById: ReadonlyMap<string, string>,
  redactAccountFields: boolean
): DailyRedeploymentPositionOutput => {
  const profile = computeOptionPayoffProfile({
    contracts: redactAccountFields ? 0 : row.contracts,
    legs: row.legsJson,
    spotPrice: row.spotPrice,
    structure: row.structure,
  });
  const gates = redactAccountFields
    ? row.gatesJson.map((gate) =>
        gate.id === "max_loss_2pct_nlv"
          ? {
              ...gate,
              detail: `${row.maxLossNlvPct.toFixed(2)}% NLV vs ${GOLIVE_STANDING_MAX_LOSS_PCT.toFixed(1)}% cap`,
            }
          : gate
      )
    : [...row.gatesJson];
  return {
    action: row.action,
    allGatesPassed: row.gatesJson.every((gate) => gate.passed),
    bucketId: row.bucketId,
    bucketName: bucketNameById.get(row.bucketId) ?? row.bucketId,
    contracts: redactAccountFields ? null : row.contracts,
    currentNlvPct: row.currentNlvPct,
    deltaNlvPct: round2(row.targetNlvPct - row.currentNlvPct),
    dte: row.dte,
    executionMode: row.executionMode,
    exitRule: row.exitRule,
    gateInputs: redactAccountFields
      ? {
          ...row.gateInputsJson,
          existingOpenPremiumUsd: null,
        }
      : row.gateInputsJson,
    gates,
    greeks: profile.greeks,
    isLeaps: row.dte >= OWNER_RISK_CAPS.leapsMinDte,
    legs: [...row.legsJson],
    maxLossNlvPct: row.maxLossNlvPct,
    maxLossUsd: redactAccountFields ? null : row.maxLossUsd,
    maxProfitUsd: redactAccountFields ? null : row.maxProfitUsd,
    netDebitOrCreditUsd: redactAccountFields
      ? null
      : profile.netDebitOrCreditUsd,
    operatorNote: redactAccountFields ? null : row.operatorNote,
    operatorPreference: row.operatorPreference,
    phaseId: row.phaseId,
    phaseWindowLabel: phaseLabelById.get(row.phaseId) ?? row.phaseId,
    planDate: row.planDate,
    positionKey: row.positionKey,
    preferenceUpdatedAt:
      row.preferenceUpdatedAt === null
        ? null
        : row.preferenceUpdatedAt.toISOString(),
    preferenceUpdatedBy: redactAccountFields ? null : row.preferenceUpdatedBy,
    rank: row.rank,
    rationale: row.rationale,
    spotPrice: row.spotPrice,
    structure: row.structure,
    symbol: row.symbol,
    targetNlvPct: row.targetNlvPct,
  };
};

const toPlanOutput = (
  plan: DailyRedeploymentPlanRow,
  positions: readonly DailyRedeploymentPositionRow[],
  redactAccountFields: boolean
): DailyRedeploymentPlanOutput => {
  const bucketNameById = new Map(
    plan.bucketsJson.map((bucket) => [bucket.id, bucket.name] as const)
  );
  const phaseLabelById = new Map(
    plan.phasesJson.map((phase) => [phase.id, phase.label] as const)
  );
  return {
    blockedProposals: [...plan.blockedProposalsJson],
    bottomVerdict:
      plan.bottomVerdict === null || plan.bottomVerdictReason === null
        ? null
        : { reason: plan.bottomVerdictReason, verdict: plan.bottomVerdict },
    buckets: plan.bucketsJson.map((bucket) => ({
      ...bucket,
      deltaPct: round2(bucket.targetPct - bucket.currentPct),
    })),
    cashReservePct: round2(Math.max(0, 100 - plan.targetAtRiskPct)),
    currentAtRiskPct: plan.currentAtRiskPct,
    generatedAt: plan.generatedAt.toISOString(),
    marketNotes: [...plan.marketNotesJson],
    nlvReferenceUsd: redactAccountFields ? null : plan.nlvReferenceUsd,
    nlvSource: plan.nlvSource,
    phases: [...plan.phasesJson],
    planDate: plan.planDate,
    positions: positions.map((pos) =>
      toPositionOutput(pos, bucketNameById, phaseLabelById, redactAccountFields)
    ),
    regimeSummary: plan.regimeSummary,
    reportUrls: redactAccountFields
      ? { htmlUrl: null, pdfFilename: null }
      : plan.reportUrlsJson,
    sourceMetadata: plan.sourceMetadataJson,
    summaryHeadline: plan.summaryHeadline,
    targetAtRiskPct: plan.targetAtRiskPct,
    updatedAt: plan.updatedAt.toISOString(),
  };
};

/** The reported list plus every position that the bid/ask check blocked but the list omits. */
const completeBlockedProposals = (
  input: DailyRedeploymentIngestInput
): readonly DailyRedeploymentBlockedProposalRecord[] => {
  const reported = input.blockedProposals ?? [];
  const reportedKeys = new Set(reported.map((entry) => entry.positionKey));
  const omitted = input.positions.flatMap((pos) =>
    pos.bidAskCheck?.status === "blocked" && !reportedKeys.has(pos.positionKey)
      ? [
          {
            positionKey: pos.positionKey,
            reason: pos.bidAskCheck.detail,
            structure: pos.structure,
            symbol: pos.symbol,
          },
        ]
      : []
  );
  return [...reported, ...omitted];
};

const latest = api.dailyRedeployment.latest
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const { recentPlans, snapshot } = await repository.getByDateOrLatest(
      input.planDate
    );
    const redactAccountFields = context.agentApiKeyPresented === true;
    return {
      liveExecutionEnabled: false as const,
      plan:
        snapshot === null
          ? null
          : toPlanOutput(
              snapshot.plan,
              snapshot.positions,
              redactAccountFields
            ),
      proposalOnly: true as const,
      recentDates: recentPlans.map((entry) => ({
        approvedCount: entry.approvedCount,
        autoEligibleCount: entry.autoEligibleCount,
        generatedAt: entry.generatedAt.toISOString(),
        passedGateCount: entry.passedGateCount,
        planDate: entry.planDate,
        positionCount: entry.positionCount,
        regimeSummary: entry.regimeSummary,
        targetAtRiskPct: entry.targetAtRiskPct,
      })),
      viewerReadOnly:
        context.callerIsAgentViewer === true ||
        context.callerCanWrite === false,
    };
  });

const unknownHoldings = (reason: string): OverlapHoldings => ({
  connected: false,
  dataAsOf: null,
  names: null,
  notCompared: 0,
  reason,
});

// The names held now. A failed read, or an empty list without a live connection, is unknown: it
// must not read as "nothing is held".
const readHoldings = async (context: ApiContext): Promise<OverlapHoldings> => {
  try {
    const snapshot = await readIbkrMonitorSnapshot(context);
    const { connected, dataAsOf } = snapshot.status;
    if (snapshot.positions.length === 0 && (!connected || dataAsOf === null))
      return unknownHoldings(
        "Could not read the held names: ibkr-monitor has no live IBKR positions"
      );
    const { names, unread } = heldUnderlyings(snapshot);
    return { connected, dataAsOf, names, notCompared: unread, reason: null };
  } catch (error) {
    return unknownHoldings(
      `Could not read the held names: ${
        error instanceof IbkrMonitorError
          ? error.message
          : "ibkr-monitor request failed"
      }`
    );
  }
};

// Read-only, and apart from `latest`: the plan is shown at once and never depends on this answer.
const holdingsOverlap = api.dailyRedeployment.holdingsOverlap
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const { snapshot } = await repository.getByDateOrLatest(input.planDate);
    if (snapshot === null)
      return buildHoldingsOverlap({
        history: [],
        holdings: unknownHoldings("No plan is stored for this date"),
        ideas: [],
        now: new Date(),
        planDate: null,
      });
    await releaseRequestDatabase(context);
    const ideas = snapshot.positions.map((row) => row.symbol);
    const holdings = await readHoldings(context);
    const history = await loadRiskHistory(
      context.marketHistory ?? null,
      overlapSymbols(ideas, holdings.names)
    );
    return buildHoldingsOverlap({
      history,
      holdings,
      ideas,
      now: new Date(),
      planDate: snapshot.plan.planDate,
    });
  });

const ingest = api.dailyRedeployment.ingest
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const extra3xSymbols = await repository.listThreeXLeveragedSymbols();
    const evaluated = evaluateRedeploymentGates(
      input.positions,
      input.nlvReferenceUsd,
      extra3xSymbols
    );
    const positionsToStore = input.positions.map((pos, index) => {
      const risk = evaluated[index] as (typeof evaluated)[number];
      return {
        action: pos.action,
        bucketId: pos.bucketId,
        contracts: pos.contracts,
        currentNlvPct: pos.currentNlvPct,
        dte: pos.dte,
        executionMode: pos.executionMode,
        exitRule: pos.exitRule,
        gateInputsJson: pos.gateInputs,
        gatesJson: risk.gates,
        legsJson: pos.legs,
        maxLossNlvPct: risk.maxLossNlvPct,
        maxLossUsd: risk.maxLossUsd,
        maxProfitUsd: risk.maxProfitUsd,
        phaseId: pos.phaseId,
        positionKey: pos.positionKey,
        rank: pos.rank,
        rationale: pos.rationale,
        spotPrice: pos.spotPrice,
        structure: pos.structure,
        symbol: pos.symbol,
        targetNlvPct: pos.targetNlvPct,
      };
    });

    const stored = await repository.upsertPlan(
      {
        blockedProposalsJson: completeBlockedProposals(input),
        bottomVerdict: input.bottomVerdict?.verdict ?? null,
        bottomVerdictReason: input.bottomVerdict?.reason ?? null,
        bucketsJson: input.buckets,
        currentAtRiskPct: input.currentAtRiskPct,
        generatedAt: new Date(input.generatedAt),
        marketNotesJson: input.marketNotes,
        nlvReferenceUsd: input.nlvReferenceUsd,
        nlvSource: input.nlvSource,
        phasesJson: input.phases,
        planDate: input.planDate,
        regimeSummary: input.regimeSummary,
        reportUrlsJson: input.reportUrls,
        sourceMetadataJson: input.sourceMetadata,
        summaryHeadline: input.summaryHeadline,
        targetAtRiskPct: input.targetAtRiskPct,
      },
      positionsToStore
    );

    const statuses = evaluated.map((entry) =>
      summarizeRedeploymentGates(entry.gates)
    );
    const countOf = (status: (typeof statuses)[number]): number =>
      statuses.filter((entry) => entry === status).length;

    return {
      allPassedCount: countOf("pass"),
      blockedCount: countOf("blocked"),
      planDate: stored.planDate,
      positionCount: stored.positionCount,
      quotesNotLiveCount: countOf("not_live"),
      storedAt: stored.storedAt.toISOString(),
    };
  });

const setPreference = api.dailyRedeployment.setPreference
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const existing = await repository.getPosition(
      input.planDate,
      input.positionKey
    );
    if (existing === null) {
      throw failures.NOT_FOUND({
        message: `Redeployment position ${input.positionKey} not found for ${input.planDate}`,
      });
    }

    const allGatesPassed = existing.gatesJson.every((gate) => gate.passed);
    if (
      (input.preference === "approved_proposal" ||
        input.preference === "auto_rebalance_eligible") &&
      !allGatesPassed
    ) {
      throw failures.BAD_REQUEST({
        message:
          "Cannot approve or mark auto-rebalance eligible while any Vertex safety gate is blocked or its bid/ask quotes are not live",
      });
    }
    if (
      input.preference === "auto_rebalance_eligible" &&
      existing.executionMode !== "auto_eligible_intraday"
    ) {
      throw failures.BAD_REQUEST({
        message:
          "Only positions classified as auto_eligible_intraday may be marked auto_rebalance_eligible",
      });
    }

    const normalizedNote =
      input.note === undefined || input.note === null || input.note.length === 0
        ? null
        : input.note;

    const updated = await repository.setPreference({
      note: normalizedNote,
      planDate: input.planDate,
      positionKey: input.positionKey,
      preference: input.preference,
      updatedBy: context.principal.userId,
    });
    if (updated === null) {
      throw failures.NOT_FOUND({
        message: `Redeployment position ${input.positionKey} not found for ${input.planDate}`,
      });
    }

    const { snapshot } = await repository.getByDateOrLatest(input.planDate);
    const bucketNameById = new Map(
      (snapshot?.plan.bucketsJson ?? []).map(
        (bucket) => [bucket.id, bucket.name] as const
      )
    );
    const phaseLabelById = new Map(
      (snapshot?.plan.phasesJson ?? []).map(
        (phase) => [phase.id, phase.label] as const
      )
    );

    return {
      liveExecutionEnabled: false as const,
      position: toPositionOutput(
        updated,
        bucketNameById,
        phaseLabelById,
        false
      ),
      proposalOnly: true as const,
    };
  });

export const dailyRedeploymentRouter = {
  holdingsOverlap,
  ingest,
  latest,
  setPreference,
};
