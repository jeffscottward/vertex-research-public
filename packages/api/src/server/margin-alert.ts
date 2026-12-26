import { randomUUID } from "node:crypto";
import type { OpenbbFreshnessRepository } from "@darkfactory/db/server";
import type { NotificationFetch } from "@darkfactory/notifications/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type {
  MarginAlertChat,
  MarginAlertCheckOutput,
} from "../contracts/margin-alert.ts";
import type { PortfolioMonitorOutput } from "../contracts/portfolio-monitor.ts";
import {
  assessMargin,
  assessReaderFailure,
  diffMarginAlert,
  MARGIN_ALERT_MONITOR,
  type MarginAlertDiff,
} from "../margin-alert.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusFetch } from "./deploy-status.ts";
import { requireOperator } from "./operator-access.ts";
import { scheduleOrderCostTask } from "./order-cost-task.ts";
import { recordOrderFills } from "./order-fill-recorder.ts";
import {
  fetchPortfolioMonitor,
  PortfolioMonitorError,
} from "./portfolio-monitor.ts";
import { sendPriceAlertsNtfy } from "./price-alerts-ntfy.ts";
import type { PriceAlertsNtfyConfig } from "./service-config.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Server side of the read-only margin alert (docs/vertex-rebuild/margin-alert.md). It reads the
// portfolio snapshot with GET, keeps its incident in the shared monitor state table, and sends ntfy.
// No order, arming or risk path.

// Second row of the monitor state table: since when the reader gave no usable snapshot.
const READER_MONITOR = "margin-reader";
const READER_FAILED_KEY = "margin-reader:failed";

type FailureFactory = (options?: { message?: string }) => Error;
export type MarginAlertFailures = Readonly<{
  FORBIDDEN: FailureFactory;
  NOT_CONFIGURED: FailureFactory;
  STORAGE_ERROR: FailureFactory;
}>;

type ReaderFailure = Readonly<{ failure: string }>;

export type MarginAlertDeps = Readonly<{
  clock: () => Date;
  failures: MarginAlertFailures;
  monitors: OpenbbFreshnessRepository;
  notify?: NotificationFetch | undefined;
  ntfy: PriceAlertsNtfyConfig | null;
  /** The snapshot, or why there is none. */
  readSnapshot: () => Promise<PortfolioMonitorOutput | ReaderFailure>;
}>;

const storageFailure = (
  failures: MarginAlertFailures,
  procedure: string,
  error: unknown
): Error =>
  failures.STORAGE_ERROR({
    message: `marginAlert.${procedure}: ${error instanceof Error ? error.message : String(error)}`,
  });

/**
 * Start of the current reader failure, kept between checks so that a restart of the reader does not
 * count as stale data. Writes only when the reader fails or comes back.
 */
const readerFailedSince = async (
  monitors: OpenbbFreshnessRepository,
  failed: boolean,
  now: Date,
  dryRun: boolean
): Promise<Date> => {
  const state = await monitors.getFreshnessState(READER_MONITOR);
  const known = state !== null && state.activeKeys.length > 0;
  if (failed !== known && !dryRun)
    await monitors.stageFreshnessTransition(
      READER_MONITOR,
      () => ({
        activeKeys: failed ? [READER_FAILED_KEY] : [],
        kind: "prune-active",
      }),
      now
    );
  return known ? (state.lastTransitionAt ?? now) : now;
};

/** Write-key scheduler handler for `marginAlert.check`. */
export const handleMarginAlertCheck = async (
  deps: MarginAlertDeps,
  dryRun: boolean
): Promise<MarginAlertCheckOutput> => {
  const snapshot = await deps.readSnapshot();
  const now = deps.clock();
  const stored = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw storageFailure(deps.failures, "check", error);
    }
  };
  const failed = "failure" in snapshot;
  const failedSince = await stored(() =>
    readerFailedSince(deps.monitors, failed, now, dryRun)
  );
  const assessment = failed
    ? assessReaderFailure(snapshot.failure, failedSince, now)
    : assessMargin(snapshot, now);
  const output = (
    transition: MarginAlertDiff,
    activeAlertKeys: readonly string[],
    outcome: MarginAlertCheckOutput["delivery"],
    pendingEventId: string | null = null
  ): MarginAlertCheckOutput => ({
    accountMode: assessment.accountMode,
    action: transition.action,
    activeAlertKeys: [...activeAlertKeys],
    checkedAt: now,
    dataState: assessment.dataState,
    delivery: outcome,
    dryRun,
    marginAsOf: assessment.asOf,
    marginUseComplete: assessment.useComplete,
    marginUseLevel: assessment.useLevel,
    marginUsePct: assessment.usePct,
    ntfyConfigured: deps.ntfy !== null,
    pendingChat:
      pendingEventId === null || transition.message === null
        ? null
        : { ...transition.message, eventId: pendingEventId },
    plannedAlert: transition.message,
    staleReason: assessment.staleReason,
  });

  // A dry run only reads: no state write, no message.
  if (dryRun) {
    const state = await stored(() =>
      deps.monitors.getFreshnessState(MARGIN_ALERT_MONITOR)
    );
    const diff = diffMarginAlert(assessment, state, now);
    return output(
      diff,
      state?.activeKeys ?? [],
      diff.message === null ? null : "dry-run"
    );
  }

  const eventId = randomUUID();
  // The transition runs under the monitor's lock; the ntfy request runs outside any transaction.
  const box: { diff: MarginAlertDiff | null } = { diff: null };
  const staged = await stored(() =>
    deps.monitors.stageFreshnessTransition(
      MARGIN_ALERT_MONITOR,
      (state) => {
        const diff = diffMarginAlert(assessment, state, now);
        box.diff = diff;
        switch (diff.action) {
          case "alert":
          case "recovery":
            return {
              eventId,
              kind: "stage-pending",
              pendingKeys: diff.nextActiveKeys,
              pendingKind: diff.action,
            };
          case "prune-active":
            return { activeKeys: diff.nextActiveKeys, kind: "prune-active" };
          default:
            return { kind: diff.action };
        }
      },
      now
    )
  );
  const { diff } = box;
  if (diff === null)
    throw storageFailure(deps.failures, "check", "transition did not run");
  if (diff.message === null) return output(diff, staged.activeKeys, null);

  const delivery = await sendPriceAlertsNtfy(
    deps.ntfy,
    { body: diff.message.body, title: diff.message.title },
    `${MARGIN_ALERT_MONITOR}:${eventId}`,
    now,
    deps.notify
  );
  const committed = await stored(() =>
    deps.monitors.completeFreshnessDelivery(
      MARGIN_ALERT_MONITOR,
      eventId,
      delivery,
      deps.clock()
    )
  );
  if (delivery === "sent")
    return output(
      diff,
      committed ? diff.nextActiveKeys : staged.activeKeys,
      delivery
    );
  // Not committed: a newer check took over, and it owns the chat fallback.
  return output(diff, staged.activeKeys, delivery, committed ? eventId : null);
};

/** Write-key scheduler handler for `marginAlert.recordChat`. */
const handleMarginAlertRecordChat = async (
  deps: Pick<MarginAlertDeps, "clock" | "failures" | "monitors">,
  input: MarginAlertChat
): Promise<MarginAlertChat & { committed: boolean }> => {
  try {
    const committed = await deps.monitors.completeFreshnessDelivery(
      MARGIN_ALERT_MONITOR,
      input.eventId,
      input.delivery,
      deps.clock()
    );
    return { ...input, committed };
  } catch (error) {
    throw storageFailure(deps.failures, "recordChat", error);
  }
};

// --- oRPC router wiring ---

export type MarginAlertTestOptions = Readonly<{
  clock?: () => Date;
  fetch?: DeployStatusFetch;
  notify?: NotificationFetch;
}>;
let testOptions: MarginAlertTestOptions = {};
export const setMarginAlertOptionsForTesting = (
  options: MarginAlertTestOptions = {}
): void => {
  testOptions = options;
};

const readSnapshotFor =
  (context: ApiContext, failures: MarginAlertFailures) =>
  async (): Promise<PortfolioMonitorOutput | ReaderFailure> => {
    try {
      return await fetchPortfolioMonitor(
        context.portfolioMonitor ?? null,
        testOptions.fetch === undefined ? {} : { fetch: testOptions.fetch }
      );
    } catch (error) {
      const code =
        error instanceof PortfolioMonitorError ? error.code : "UPSTREAM_ERROR";
      if (code === "NOT_CONFIGURED")
        throw failures.NOT_CONFIGURED({
          message:
            "Portfolio monitor endpoint not configured (VERTEX_PORTFOLIO_URL)",
        });
      return {
        failure:
          code === "UNAVAILABLE"
            ? "the IBKR reader did not answer"
            : "the answer of the IBKR reader was not usable",
      };
    }
  };

const depsFor = (context: ApiContext, errors: unknown): MarginAlertDeps => {
  const failures = errors as MarginAlertFailures;
  // Scheduler only: a browser session must not send alerts or change their state.
  if (context.agentApiKeyPresented !== true)
    throw failures.FORBIDDEN({
      message: "marginAlert needs an agent API key",
    });
  const monitors = context.repositories.openbbFreshness;
  if (monitors === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Margin alert"),
    });
  return {
    clock: testOptions.clock ?? (() => new Date()),
    failures,
    monitors,
    notify: testOptions.notify,
    ntfy: context.priceAlertsNtfy ?? null,
    readSnapshot: readSnapshotFor(context, failures),
  };
};

const api = implement(appContract).$context<ApiContext>();

const check = api.marginAlert.check
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const deps = depsFor(context, errors);
    const seen: { snapshot: PortfolioMonitorOutput | null } = {
      snapshot: null,
    };
    const output = await handleMarginAlertCheck(
      {
        ...deps,
        readSnapshot: async () => {
          const read = await deps.readSnapshot();
          if (!("failure" in read)) seen.snapshot = read;
          return read;
        },
      },
      input.dryRun
    );
    // This check is the one regular read of the IBKR fills of the day, so its snapshot also feeds
    // the fill cost report (docs/order-costs.md), after the answer and without any effect on it.
    const { snapshot } = seen;
    const { orderCosts } = context.repositories;
    if (snapshot !== null && orderCosts !== undefined && !input.dryRun)
      scheduleOrderCostTask(context, "recordFills", {}, () =>
        recordOrderFills(orderCosts, snapshot, deps.clock())
      );
    return output;
  });

const recordChat = api.marginAlert.recordChat
  .use(requireOperator)
  .handler(
    async ({ context, errors, input }) =>
      await handleMarginAlertRecordChat(depsFor(context, errors), input)
  );

export const marginAlertRouter = { check, recordChat };
