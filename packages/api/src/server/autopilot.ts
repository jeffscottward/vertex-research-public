import {
  type AutopilotCampaignRecord,
  type AutopilotCandidateSummary,
  type AutopilotRepository,
  DatabaseConflictError,
  DeploymentRequestStateError,
  InvalidRepositoryInputError,
  normalizeDeploymentLimits,
  normalizeDeploymentSymbol,
  normalizeDeploymentTimeframe,
} from "@darkfactory/db/server";
import {
  etfTwinOfFuture,
  isFuturesSymbol,
} from "@darkfactory/shared/universes";
import { implement } from "@orpc/server";

import { AUTOPILOT_GATE } from "../autopilot-gate.ts";
import { getGateProfile } from "../gate-profiles.ts";
import {
  autopilotDefinitionId,
  autopilotLibraryStrategy,
  autopilotLiveReadiness,
  nautilusPaperConfig,
} from "../autopilot-handoff.ts";
import { appContract } from "../contract.ts";
import {
  AUTOPILOT_LEADERBOARD_MAX,
  AUTOPILOT_TICK_MAX,
  type AutopilotCampaignOutput,
  AutopilotCampaignSchema,
  AutopilotCandidateDetailSchema,
  type AutopilotCandidateSummaryOutput,
  AutopilotCandidateSummarySchema,
  AutopilotGateSchema,
  type AutopilotTickResult,
} from "../contracts/autopilot.ts";
import {
  StrategyDefinitionSchema,
  serverStrategyRefusal,
} from "../strategy-dsl.ts";
import { loadMeasured } from "./autopilot-measured.ts";
import {
  AUTOPILOT_SUPPORT,
  type AutopilotRunnerDependencies,
  seriesKey,
  tickAutopilotCampaign,
} from "./autopilot-runner.ts";
import type { ApiContext } from "./context.ts";
import { comparisonQueueFor } from "./engine-comparison.ts";
import { requireOperator } from "./operator-access.ts";
import { strategyDefinitionSha256 } from "./strategy-definitions.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Autopilot procedures (autopilot.*). Operator sessions only, except autopilot.campaigns.tick,
// which an operator WRITE key may call (the scheduler; see AGENT_API_KEY_PROCEDURE_PATHS).
// sendToPaper also refuses keys itself: only an operator session creates the PAPER deployment
// request, which then waits for the owner's approval in the existing flow. Nothing here arms,
// routes or submits orders, and nothing requests live.

export const AUTOPILOT_SESSION_REQUIRED_MESSAGE =
  "Sending a candidate to paper needs an operator session; API keys are refused";

const api = implement(appContract).$context<ApiContext>();

type Failures = Readonly<
  Record<
    | "NOT_FOUND"
    | "CONFLICT"
    | "FORBIDDEN"
    | "STORAGE_ERROR"
    | "VALIDATION_ERROR",
    (options?: { message?: string }) => Error
  >
>;

const repositoryFor = (
  context: ApiContext,
  failures: Failures
): AutopilotRepository => {
  const repository = context.repositories.autopilot;
  if (repository === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Autopilot"),
    });
  return repository;
};

const campaignOutput = (
  row: AutopilotCampaignRecord
): AutopilotCampaignOutput => AutopilotCampaignSchema.parse(row);

const summaryOutput = (
  row: AutopilotCandidateSummary
): AutopilotCandidateSummaryOutput =>
  AutopilotCandidateSummarySchema.parse({
    ...row,
    gate: row.gate === null ? null : AutopilotGateSchema.parse(row.gate),
  });

const runnerFor = (
  context: ApiContext,
  failures: Failures
): AutopilotRunnerDependencies => {
  const { marketBars, marketDailySeries, sectorRotation } =
    context.repositories;
  if (marketBars === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Market bar"),
    });
  return {
    autopilot: repositoryFor(context, failures),
    clock: () => performance.now(),
    generateId: () => crypto.randomUUID(),
    marketBars,
    ...(marketDailySeries === undefined ? {} : { marketDailySeries }),
    ...(sectorRotation === undefined ? {} : { sectorRotation }),
  };
};

const create = api.autopilot.campaigns.create
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    // Campaign filters join every candidate; the runner loads sector points and daily series.
    const refusal = serverStrategyRefusal(
      { filters: input.filters },
      input.timeframe,
      AUTOPILOT_SUPPORT
    );
    if (refusal !== undefined)
      throw failures.VALIDATION_ERROR({ message: refusal.message });
    const repository = repositoryFor(context, failures);
    const marketBars = context.repositories.marketBars;
    if (marketBars === undefined)
      throw failures.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Market bar"),
      });
    if (input.strategyFamily !== undefined) {
      const profile = getGateProfile(input.strategyFamily);
      if (profile.researchScope !== "underlying-signal-only") {
        throw failures.VALIDATION_ERROR({
          message: `Autopilot breeds underlying-bar strategies only; options-native family "${profile.family}" must be validated with NBBO combo spread stress via evaluateStrategyFamilyGate.`,
        });
      }
    }
    const series = await marketBars.getSeries(input.symbol, input.timeframe);
    if (series === null || series.barCount < AUTOPILOT_GATE.minBars)
      throw failures.VALIDATION_ERROR({
        message: `Autopilot needs at least ${AUTOPILOT_GATE.minBars} stored ${input.timeframe} bars for ${input.symbol}; found ${series?.barCount ?? 0}.`,
      });
    // A research seed for reproducible breeding, not a secret.
    const seed = input.seed ?? Math.floor(Math.random() * 2_147_483_647);
    const row = await repository.createCampaign({
      config: {
        budget: input.budget,
        costBps: input.costBps,
        ...(input.filters === undefined ? {} : { filters: input.filters }),
        gateVersion: AUTOPILOT_GATE.version,
        seed,
        ...(input.strategyFamily === undefined
          ? {}
          : { strategyFamily: input.strategyFamily }),
      },
      createdBy: context.principal.userId,
      name: input.name,
      symbol: input.symbol,
      timeframe: input.timeframe,
    });
    return campaignOutput(row);
  });

const list = api.autopilot.campaigns.list
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const repository = repositoryFor(context, errors as unknown as Failures);
    return {
      campaigns: (await repository.listCampaigns(100)).map(campaignOutput),
    };
  });

const get = api.autopilot.campaigns.get
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const campaign = await repository.getCampaign(input.id);
    if (campaign === null)
      throw failures.NOT_FOUND({ message: "Campaign not found" });
    const [leaderboard, verified, rejected, ledger] = await Promise.all([
      repository.listCandidates({
        campaignId: campaign.id,
        limit: AUTOPILOT_LEADERBOARD_MAX,
        order: "fitness",
      }),
      repository.listCandidates({
        campaignId: campaign.id,
        limit: AUTOPILOT_LEADERBOARD_MAX,
        order: "fitness",
        status: "verified",
      }),
      repository.listCandidates({
        campaignId: campaign.id,
        limit: AUTOPILOT_LEADERBOARD_MAX,
        order: "recent",
        status: "rejected",
      }),
      repository.ledger({
        excludeId: "",
        sample: 1,
        series: seriesKey(campaign),
      }),
    ]);
    return {
      campaign: campaignOutput(campaign),
      gated: [...verified, ...rejected].map(summaryOutput),
      leaderboard: leaderboard.map(summaryOutput),
      seriesTrials: ledger.total,
    };
  });

const setStatus = api.autopilot.campaigns.setStatus
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const row = await repository.transitionCampaign({
      id: input.id,
      note: input.action === "stop" ? "Stopped by an operator." : null,
      to: input.action === "start" ? "running" : "stopped",
    });
    if (row !== null) return campaignOutput(row);
    const existing = await repository.getCampaign(input.id);
    if (existing === null)
      throw failures.NOT_FOUND({ message: "Campaign not found" });
    throw failures.CONFLICT({
      message: `The campaign is ${existing.status}; it cannot ${input.action}.`,
    });
  });

const tick = api.autopilot.campaigns.tick
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const queue = comparisonQueueFor(context, context.principal.userId);
    const dependencies = {
      ...runnerFor(context, failures),
      ...(queue === null ? {} : { comparison: queue }),
    };
    let campaigns: AutopilotCampaignRecord[];
    if (input.id === undefined) {
      campaigns = await dependencies.autopilot.dueCampaigns(AUTOPILOT_TICK_MAX);
    } else {
      const campaign = await dependencies.autopilot.getCampaign(input.id);
      if (campaign === null)
        throw failures.NOT_FOUND({ message: "Campaign not found" });
      if (campaign.status !== "running")
        throw failures.CONFLICT({
          message: `The campaign is ${campaign.status}.`,
        });
      campaigns = [campaign];
    }
    const results: AutopilotTickResult[] = [];
    for (const campaign of campaigns)
      results.push(await tickAutopilotCampaign(dependencies, campaign));
    return { results };
  });

const candidateGet = api.autopilot.candidates.get
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const row = await repository.getCandidate(input.id);
    if (row === null)
      throw failures.NOT_FOUND({ message: "Candidate not found" });
    const campaign = await repository.getCampaign(row.campaignId);
    if (campaign === null)
      throw failures.NOT_FOUND({ message: "Campaign not found" });
    const definition = StrategyDefinitionSchema.parse(row.definition);
    const curve = AutopilotCandidateDetailSchema.shape.curve.parse(
      row.gate?.["curve"] ?? []
    );
    const candidate = summaryOutput(row);
    const [parents, children, measured] = await Promise.all([
      repository.getCandidates(row.parentIds),
      repository.children(row.id, AUTOPILOT_LEADERBOARD_MAX),
      loadMeasured(
        context.repositories,
        campaign,
        curve,
        candidate.gate?.splitT ?? null
      ),
    ]);
    return {
      candidate,
      children: children.map(summaryOutput),
      curve,
      definition,
      liveReadiness: autopilotLiveReadiness({
        paperRequestId: row.deploymentRequestId,
        verified: row.status === "verified",
      }),
      measured,
      // No paper config for a definition the paper path refuses (options block, series filters).
      nautilus:
        row.status === "verified" &&
        serverStrategyRefusal(definition, campaign.timeframe) === undefined
          ? nautilusPaperConfig(
              row,
              {
                gateVersion: AUTOPILOT_GATE.version,
                symbol: campaign.symbol,
                timeframe: campaign.timeframe,
              },
              definition,
              await strategyDefinitionSha256(definition)
            )
          : null,
      parents: parents.map(summaryOutput),
    };
  });

const refuseApiKeys = api.middleware(async ({ context, next, errors }) => {
  if (context.agentApiKeyPresented === true)
    throw (errors as unknown as Failures).FORBIDDEN({
      message: AUTOPILOT_SESSION_REQUIRED_MESSAGE,
    });
  return await next();
});

const sendToPaper = api.autopilot.candidates.sendToPaper
  .use(refuseApiKeys)
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const { deploymentRequests, strategyDefinitions, strategyLibrary } =
      context.repositories;
    // Name the one store that is missing, so the cause is exact.
    if (deploymentRequests === undefined)
      throw failures.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Deployment request"),
      });
    if (strategyDefinitions === undefined)
      throw failures.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Strategy definition"),
      });
    if (strategyLibrary === undefined)
      throw failures.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Strategy library"),
      });
    const row = await repository.getCandidate(input.id);
    if (row === null)
      throw failures.NOT_FOUND({ message: "Candidate not found" });
    if (row.status !== "verified")
      throw failures.CONFLICT({
        message: "Only a verified candidate can go to paper.",
      });
    if (row.deploymentRequestId !== null)
      throw failures.CONFLICT({
        message: `This candidate already has paper request ${row.deploymentRequestId}.`,
      });
    const parsedGate = AutopilotGateSchema.safeParse(row.gate);
    if (!parsedGate.success) {
      throw failures.VALIDATION_ERROR({
        message:
          "Candidate gate record is invalid and cannot be handed off to paper.",
      });
    }
    const requiresOptionTwin =
      parsedGate.data.strategyFamily !== undefined &&
      getGateProfile(parsedGate.data.strategyFamily).costModel
        .stage2OptionTwinRequired;
    if (
      (requiresOptionTwin &&
        parsedGate.data.stage2OptionTwinStatus !== "passed") ||
      parsedGate.data.stage2OptionTwinStatus === "not-evaluated" ||
      parsedGate.data.stage2OptionTwinStatus === "failed"
    ) {
      throw failures.VALIDATION_ERROR({
        message:
          "Stage-2 Option-Twin NBBO cost verification must pass before paper hand-off (Vertex enforces No Shares Ever).",
      });
    }
    const campaign = await repository.getCampaign(row.campaignId);
    if (campaign === null)
      throw failures.NOT_FOUND({ message: "Campaign not found" });
    // Check what the paper request will refuse before any write, so a refused hand-off leaves
    // nothing behind (no saved revision, no library strategy).
    // Owner rule: futures are research signals only; paper and live use options on the twin.
    if (isFuturesSymbol(campaign.symbol)) {
      const twin = etfTwinOfFuture(campaign.symbol);
      throw failures.VALIDATION_ERROR({
        message:
          twin === null
            ? `${campaign.symbol} is a research-only future. Paper and live trades use options on an ETF; run a campaign on an ETF to hand off.`
            : `${campaign.symbol} is a research-only future. Paper and live trades use options on its ETF twin ${twin}; run a campaign on ${twin} to hand off.`,
      });
    }
    try {
      normalizeDeploymentLimits(input.limits);
      normalizeDeploymentSymbol(campaign.symbol);
      normalizeDeploymentTimeframe(campaign.timeframe);
    } catch (error) {
      // The normalizers throw DeploymentRequestInputError, an Error with the reason.
      throw failures.VALIDATION_ERROR({ message: (error as Error).message });
    }
    const definition = StrategyDefinitionSchema.parse(row.definition);
    // The paper path runs equity definitions only; refuse before any write.
    const refusal = serverStrategyRefusal(definition, campaign.timeframe);
    if (refusal !== undefined)
      throw failures.VALIDATION_ERROR({ message: refusal.message });
    const sha256 = await strategyDefinitionSha256(definition);
    const definitionId = autopilotDefinitionId(row.id);
    await strategyDefinitions.insert({
      createdBy: context.principal.userId,
      definition: row.definition,
      definitionId,
      name: definition.name,
      note: `Autopilot candidate ${row.id}, verified by ${AUTOPILOT_GATE.version}.`,
      revision: 1,
      sha256,
    });
    const handoff = { gateVersion: AUTOPILOT_GATE.version, ...campaign };
    try {
      const strategy = await strategyLibrary.create(
        autopilotLibraryStrategy(row, handoff, sha256)
      );
      const draft = await deploymentRequests.create({
        limits: input.limits,
        requestedBy: context.principal.userId,
        strategyId: strategy.id,
        symbol: campaign.symbol,
        timeframe: campaign.timeframe,
      });
      if (draft === null)
        throw failures.CONFLICT({
          message: "The library strategy was removed.",
        });
      const request = await deploymentRequests.transition({
        action: "submit",
        actorId: context.principal.userId,
        id: draft.id,
      });
      const recorded = await repository.recordHandoff({
        deploymentRequestId: draft.id,
        id: row.id,
        strategyId: strategy.id,
      });
      if (recorded === null)
        throw failures.CONFLICT({
          message: "Another hand-off of this candidate finished first.",
        });
      return {
        candidate: summaryOutput(recorded),
        request: {
          brokerSubmissionAllowed: false as const,
          executionAuthorized: false as const,
          id: draft.id,
          mode: "paper" as const,
          status: request?.status ?? draft.status,
          strategyId: strategy.id,
        },
      };
    } catch (error) {
      if (error instanceof InvalidRepositoryInputError)
        throw failures.VALIDATION_ERROR({ message: error.message });
      if (
        error instanceof DatabaseConflictError ||
        error instanceof DeploymentRequestStateError
      )
        throw failures.CONFLICT({
          message: `A hand-off of this candidate already started (library strategy autopilot-${row.id}). Finish it on Deployments.`,
        });
      throw error;
    }
  });

export const autopilotRouter = {
  campaigns: { create, get, list, setStatus, tick },
  candidates: { get: candidateGet, sendToPaper },
};
