// What: Persistent background collector worker daemon (sector_rotation, sector_breadth, flow).
// Claims queued collector_jobs rows directly from Postgres via FOR UPDATE SKIP LOCKED + advisory
// locks, executes collectors with a single persistent 48-req/min QuantDataClient (preserving
// /charts headroom), renews 60 s heartbeat leases every 20 s, handles graceful SIGTERM abort,
// forwards sector-rotation chat alerts, and prunes terminal collector_jobs rows (14-day retention).
// Also supports `--enqueue <collector>` for thin systemd timers (exits in <50 ms, zero web HTTP).
// Research only: no order path, no arming, no risk-gate mutations.
// Used by: scripts/vertex-collector-worker.ts, infra/collector-worker/quant-vps/vertex-collector-worker.service.
// See: docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
import {
  createQuantDataClient,
  type executeFlowCollect,
  type executeSectorBreadthCollect,
  type executeSectorRotationCollect,
  type QuantDataClient,
  resolveMarketHistoryConfig,
  resolvePriceAlertsNtfyConfig,
  resolveQuantDataConfig,
} from "@darkfactory/api/server";
import { COLLECTOR_KINDS, type CollectorKind } from "@darkfactory/db/schema";
import type {
  CollectorJobRecord,
  CollectorJobsRepository,
  FlowRepository,
  SectorBreadthRepository,
  SectorRotationRepository,
} from "@darkfactory/db/server";

import { checkConnectivityAlertsNow } from "../connectivity/tick.ts";

export const WORKER_DEFAULT_POLL_MS = 2000;
const WORKER_MIN_POLL_MS = 500;
const WORKER_MAX_POLL_MS = 30_000;
const WORKER_LEASE_TTL_MS = 60_000;
const WORKER_LEASE_RENEW_MS = 20_000;
const WORKER_QUANTDATA_MAX_PER_MINUTE = 48;
export const WORKER_DEFAULT_BREADTH_BUDGET_MS = 240_000;
const CHAT_TIMEOUT_MS = 10_000;
const AUTH_FAILURE_PATTERN =
  /\bHTTP\s+(?:401|403)\b|\b(authentication failed|access forbidden|unauthorized)\b/iu;

export type CollectorWorkerArgs = Readonly<{
  allowUnconfigured: boolean;
  chainBreadth: boolean;
  collectors: readonly CollectorKind[];
  enqueue: CollectorKind | null;
  once: boolean;
  pollMs: number;
}>;

export type CollectorWorkerRuntime = Readonly<{
  collectorJobs: CollectorJobsRepository;
  flow: FlowRepository;
  sectorBreadth: SectorBreadthRepository;
  sectorRotation: SectorRotationRepository;
  close: () => Promise<void>;
}>;

export type CollectorWorkerIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  host: string;
  leaseRenewMs?: number;
  leaseTtlMs?: number;
  now: () => Date;
  openRuntime: (databaseUrl: string) => CollectorWorkerRuntime;
  pid: number;
  randomId: () => string;
  registerSignal: (
    signal: "SIGINT" | "SIGTERM",
    listener: () => void
  ) => () => void;
  runBreadth: typeof executeSectorBreadthCollect;
  runFlow: typeof executeFlowCollect;
  runSectorRotation: typeof executeSectorRotationCollect;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
  stdout: Readonly<{ write: (text: string) => unknown }>;
}>;

const isCollectorKind = (value: string): value is CollectorKind =>
  (COLLECTOR_KINDS as readonly string[]).includes(value);

const parsePollMs = (raw: string): number => {
  const parsed = Number(raw.trim());
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < WORKER_MIN_POLL_MS ||
    parsed > WORKER_MAX_POLL_MS
  ) {
    throw new Error(
      `poll interval must be an integer between ${WORKER_MIN_POLL_MS} and ${WORKER_MAX_POLL_MS}`
    );
  }
  return parsed;
};

export const parseCollectorWorkerArgs = (
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {}
): CollectorWorkerArgs => {
  let allowUnconfigured = false;
  let chainBreadth = false;
  let collectors: CollectorKind[] = [...COLLECTOR_KINDS];
  let enqueue: CollectorKind | null = null;
  let once = false;
  const envPoll = env["VERTEX_COLLECTOR_POLL_MS"]?.trim() ?? "";
  let pollMs = envPoll === "" ? WORKER_DEFAULT_POLL_MS : parsePollMs(envPoll);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--once") {
      once = true;
      continue;
    }
    if (arg === "--allow-unconfigured") {
      allowUnconfigured = true;
      continue;
    }
    if (arg === "--chain-breadth") {
      chainBreadth = true;
      continue;
    }
    if (arg === "--enqueue") {
      const value = argv[index + 1];
      if (value === undefined || !isCollectorKind(value)) {
        throw new Error(
          `--enqueue requires one of: ${COLLECTOR_KINDS.join(", ")}`
        );
      }
      enqueue = value;
      index += 1;
      continue;
    }
    if (arg === "--collectors") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "") {
        throw new Error("--collectors requires a comma-separated list");
      }
      const parsed = value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== "");
      if (parsed.length === 0 || !parsed.every(isCollectorKind)) {
        throw new Error(
          `--collectors values must be in: ${COLLECTOR_KINDS.join(", ")}`
        );
      }
      collectors = Array.from(new Set(parsed));
      index += 1;
      continue;
    }
    if (arg === "--poll-ms") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--poll-ms requires a number");
      pollMs = parsePollMs(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }

  return {
    allowUnconfigured,
    chainBreadth,
    collectors,
    enqueue,
    once,
    pollMs,
  };
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readNumberField = (
  payload: Readonly<Record<string, unknown>>,
  key: string,
  fallback: number
): number => {
  const value = payload[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : fallback;
};

const postUndeliveredRotationAlerts = async (
  io: CollectorWorkerIo,
  repository: SectorRotationRepository,
  alerts: readonly Readonly<{
    date: string;
    delivery: string;
    line: string;
    symbol: string;
    to: "leading" | "weakening" | "lagging" | "improving";
  }>[]
): Promise<void> => {
  const url = io.env["VERTEX_ALERT_POST_URL"]?.trim() ?? "";
  const channel = io.env["VERTEX_ALERT_CHANNEL"]?.trim() ?? "";
  if (url === "" || channel === "") return;
  for (const alert of alerts) {
    if (alert.delivery !== "not-configured" && alert.delivery !== "failed") {
      continue;
    }
    let delivered = false;
    try {
      const response = await io.fetch(url, {
        body: JSON.stringify({ channel, text: alert.line }),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      if (response.ok) {
        const body: unknown = await response.json().catch(() => null);
        delivered =
          typeof body === "object" &&
          body !== null &&
          "ok" in body &&
          body.ok === true;
      }
    } catch (error) {
      io.stderr.write(
        `collector worker: chat alert post failed for ${alert.symbol}: ${messageOf(error)}\n`
      );
    }
    try {
      await repository.recordChatDelivery({
        delivery: delivered ? "sent" : "failed",
        enteredOn: alert.date,
        quadrant: alert.to,
        symbol: alert.symbol,
      });
    } catch (error) {
      io.stderr.write(
        `collector worker: chat delivery record failed for ${alert.symbol}: ${messageOf(error)}\n`
      );
    }
  }
};

type ExecutionDeps = Readonly<{
  io: CollectorWorkerIo;
  marketHistory: ReturnType<typeof resolveMarketHistoryConfig>;
  priceAlertsNtfy: ReturnType<typeof resolvePriceAlertsNtfyConfig>;
  quantDataClient: QuantDataClient | null;
  runtime: CollectorWorkerRuntime;
}>;

const ABORTED_SENTINEL = Symbol("collector-job-aborted");

const executeJob = async (
  job: CollectorJobRecord,
  deps: ExecutionDeps,
  signal: AbortSignal
): Promise<
  Readonly<{
    prunedAt: Date | null;
    result: Readonly<Record<string, unknown>>;
  }>
> => {
  const { io, marketHistory, priceAlertsNtfy, quantDataClient, runtime } = deps;

  if (job.collector === "sector_rotation") {
    const output = await io.runSectorRotation({
      dryRun: false,
      marketHistory,
      priceAlertsNtfy,
      repository: runtime.sectorRotation,
      signal,
    });
    if (signal.aborted) return { prunedAt: null, result: {} };
    await postUndeliveredRotationAlerts(
      io,
      runtime.sectorRotation,
      output.alerts
    );
    if (signal.aborted) return { prunedAt: null, result: {} };
    if (job.payload["chainBreadth"] === true) {
      const budgetMs = readNumberField(
        job.payload,
        "breadthBudgetMs",
        WORKER_DEFAULT_BREADTH_BUDGET_MS
      );
      await runtime.collectorJobs.enqueue({
        collector: "sector_breadth",
        payload: { budgetMs },
        requestedBy: job.requestedBy ?? "scheduler",
        trigger: job.trigger,
      });
    }
    return {
      prunedAt: null,
      result: {
        alerts: output.alerts.length,
        asOf: output.asOf,
        fetchErrors: output.fetchErrors.length,
        storedDaily: output.stored.daily,
        storedWeekly: output.stored.weekly,
        transitions: output.transitions.length,
      },
    };
  }

  if (job.collector === "sector_breadth") {
    const budgetMs = readNumberField(
      job.payload,
      "budgetMs",
      WORKER_DEFAULT_BREADTH_BUDGET_MS
    );
    const output = await io.runBreadth({
      budgetMs,
      repository: runtime.sectorBreadth,
      signal,
    });
    return {
      prunedAt: null,
      result: {
        failed: output.failed,
        fetched: output.fetched,
        notReached: output.notReached,
        requested: output.requested,
        rowsInserted: output.rowsInserted,
        status: output.status,
        targetSession: output.targetSession,
        throttled: output.throttled,
      },
    };
  }

  const lastPruned = await runtime.collectorJobs.lastPruneAt("flow");
  if (signal.aborted) return { prunedAt: null, result: {} };
  const { output, prunedAt } = await io.runFlow({
    dryRun: false,
    lastPruneAt: lastPruned,
    marketHistory,
    now: io.now,
    quantData: quantDataClient,
    repository: runtime.flow,
    seed: false,
    signal,
  });
  if (signal.aborted) return { prunedAt: null, result: {} };

  if (prunedAt !== null) {
    await runtime.collectorJobs.pruneTerminalJobs().catch((error: unknown) => {
      io.stderr.write(
        `collector worker: terminal job prune failed: ${messageOf(error)}\n`
      );
    });
  }

  const authFailures = output.runs.filter(
    (entry) =>
      entry.status === "unavailable" &&
      entry.message !== null &&
      AUTH_FAILURE_PATTERN.test(entry.message)
  );
  if (authFailures.length > 0 && !signal.aborted) {
    for (const entry of authFailures) {
      io.stderr.write(
        `collector worker auth failure: ${entry.symbol} ${entry.source}: ${entry.message}\n`
      );
    }
    const origin = io.env["VERTEX_ORIGIN"]?.trim() ?? "";
    const apiKey = io.env["VERTEX_AGENT_API_KEY"]?.trim() ?? "";
    if (origin !== "" && apiKey !== "") {
      await checkConnectivityAlertsNow(
        {
          argv: [],
          env: io.env,
          post: io.fetch,
          stderr: io.stderr,
          stdout: io.stdout,
        },
        { apiKey, origin: new URL(origin).origin },
        false
      ).catch((error: unknown) => {
        io.stderr.write(
          `collector worker: connectivity alert check failed: ${messageOf(error)}\n`
        );
      });
    }
  }

  return {
    prunedAt,
    result: {
      at: output.at,
      authFailures: authFailures.length,
      pruned: output.pruned,
      runSeconds: output.budget.runSeconds,
      runs: output.runs.length,
      unavailable: output.runs.filter((entry) => entry.status === "unavailable")
        .length,
    },
  };
};

const runWithLeaseHeartbeat = async (
  job: CollectorJobRecord,
  leaseOwner: string,
  deps: ExecutionDeps,
  shutdown: AbortSignal,
  leaseTtlMs: number,
  leaseRenewMs: number
): Promise<void> => {
  const { io, runtime } = deps;
  if (shutdown.aborted) {
    await runtime.collectorJobs
      .fail({
        error: "Worker stopped before completion",
        jobId: job.id,
        leaseOwner,
      })
      .catch(() => undefined);
    return;
  }
  const controller = new AbortController();
  let leaseLost = false;
  let consecutiveRenewErrors = 0;

  const onShutdown = () => controller.abort("shutdown");
  shutdown.addEventListener("abort", onShutdown, { once: true });

  const abortRace = Promise.withResolvers<typeof ABORTED_SENTINEL>();
  const onAbort = () => abortRace.resolve(ABORTED_SENTINEL);
  controller.signal.addEventListener("abort", onAbort, { once: true });

  const renewTimer = setInterval(() => {
    void runtime.collectorJobs
      .renewLease({ jobId: job.id, leaseOwner, leaseTtlMs })
      .then((renewed) => {
        if (!renewed) {
          leaseLost = true;
          controller.abort("lease-lost");
          return;
        }
        consecutiveRenewErrors = 0;
      })
      .catch(() => {
        consecutiveRenewErrors += 1;
        if (consecutiveRenewErrors >= 2) {
          leaseLost = true;
          controller.abort("lease-renew-failed");
        }
      });
  }, leaseRenewMs);

  const jobPromise = executeJob(job, deps, controller.signal);
  // Suppress late rejections when the abort race settles first during shutdown/lease loss.
  void jobPromise.catch(() => undefined);

  try {
    const outcome = await Promise.race([jobPromise, abortRace.promise]);
    if (
      outcome === ABORTED_SENTINEL ||
      leaseLost ||
      controller.signal.aborted
    ) {
      if (shutdown.aborted) {
        await runtime.collectorJobs.fail({
          error: "Worker stopped before completion",
          jobId: job.id,
          leaseOwner,
        });
      }
      return;
    }
    const completed = await runtime.collectorJobs.complete({
      jobId: job.id,
      leaseOwner,
      prunedAt: outcome.prunedAt,
      result: outcome.result,
    });
    if (completed === null) {
      io.stderr.write(
        `collector worker: lease lost before complete for ${job.collector} job=${job.id}\n`
      );
      return;
    }
    io.stdout.write(
      `completed ${job.collector} job=${job.id} ${JSON.stringify(outcome.result)}\n`
    );
  } catch (error) {
    const reason = shutdown.aborted
      ? "Worker stopped before completion"
      : messageOf(error);
    io.stderr.write(`failed ${job.collector} job=${job.id}: ${reason}\n`);
    await runtime.collectorJobs
      .fail({ error: reason, jobId: job.id, leaseOwner })
      .catch(() => undefined);
  } finally {
    clearInterval(renewTimer);
    controller.signal.removeEventListener("abort", onAbort);
    shutdown.removeEventListener("abort", onShutdown);
  }
};

export const runCollectorWorker = async (
  io: CollectorWorkerIo
): Promise<number> => {
  let args: CollectorWorkerArgs;
  try {
    args = parseCollectorWorkerArgs(io.argv, io.env);
  } catch (error) {
    io.stderr.write(`collector worker failed: ${messageOf(error)}\n`);
    return 2;
  }

  const databaseUrl = io.env["DATABASE_URL"]?.trim() ?? "";
  if (databaseUrl === "") {
    io.stderr.write("collector worker failed: DATABASE_URL is required\n");
    return 1;
  }

  // Thin timer mode: enqueue a scheduled job directly in Postgres and exit (<50 ms).
  if (args.enqueue !== null) {
    const runtime = io.openRuntime(databaseUrl);
    try {
      const payload: Record<string, unknown> =
        args.enqueue === "sector_rotation" && args.chainBreadth
          ? { chainBreadth: true }
          : {};
      const outcome = await runtime.collectorJobs.enqueue({
        collector: args.enqueue,
        payload,
        requestedBy: "scheduler",
        trigger: "scheduled",
      });
      io.stdout.write(
        `enqueued ${args.enqueue} job=${outcome.job.id} status=${outcome.job.status} deduplicated=${String(outcome.deduplicated)}\n`
      );
      return 0;
    } catch (error) {
      io.stderr.write(`collector enqueue failed: ${messageOf(error)}\n`);
      return 1;
    } finally {
      await runtime.close();
    }
  }

  const marketHistory = resolveMarketHistoryConfig(
    io.env["VERTEX_HISTORY_URL"],
    io.env["VERTEX_DEPLOY_STATUS_TOKEN"]
  );
  const quantDataConfig = resolveQuantDataConfig(
    io.env["QUANTDATA_API_BASE_URL"],
    io.env["QUANTDATA_API_KEY"]
  );
  const priceAlertsNtfy = resolvePriceAlertsNtfyConfig(
    io.env["VERTEX_PRICE_ALERTS_NTFY_ORIGIN"],
    io.env["VERTEX_PRICE_ALERTS_NTFY_TOPIC"],
    io.env["VERTEX_PRICE_ALERTS_NTFY_TOKEN"]
  );

  // Fail closed in daemon mode when flow is enabled without its upstream provider credentials.
  if (
    !args.allowUnconfigured &&
    args.collectors.includes("flow") &&
    (quantDataConfig === null || marketHistory === null)
  ) {
    io.stderr.write(
      "collector worker failed: flow collector requires QUANTDATA_API_KEY and VERTEX_HISTORY_URL + VERTEX_DEPLOY_STATUS_TOKEN (pass --allow-unconfigured only in dev/tests)\n"
    );
    return 1;
  }

  const leaseTtlMs = io.leaseTtlMs ?? WORKER_LEASE_TTL_MS;
  const leaseRenewMs = io.leaseRenewMs ?? WORKER_LEASE_RENEW_MS;

  const quantDataClient =
    quantDataConfig === null
      ? null
      : createQuantDataClient(quantDataConfig, {
          fetch: io.fetch,
          maxRequestsPerMinute: WORKER_QUANTDATA_MAX_PER_MINUTE,
          now: () => io.now().getTime(),
        });

  const runtime = io.openRuntime(databaseUrl);
  const shutdown = new AbortController();
  const stop = () => shutdown.abort("signal");

  const unsubTerm = io.registerSignal("SIGTERM", stop);
  const unsubInt = io.registerSignal("SIGINT", stop);

  const activeByCollector = new Map<CollectorKind, Promise<void>>();
  const deps: ExecutionDeps = {
    io,
    marketHistory,
    priceAlertsNtfy,
    quantDataClient,
    runtime,
  };

  try {
    while (!shutdown.signal.aborted) {
      const idleCollectors = args.collectors.filter(
        (collector) => !activeByCollector.has(collector)
      );
      if (idleCollectors.length > 0) {
        const leaseOwner = `${io.host}:${io.pid}:${io.randomId()}`.slice(
          0,
          128
        );
        const claimed = await runtime.collectorJobs.claimNext({
          collectors: idleCollectors,
          leaseOwner,
          leaseTtlMs,
        });
        if (claimed !== null) {
          const work = runWithLeaseHeartbeat(
            claimed,
            leaseOwner,
            deps,
            shutdown.signal,
            leaseTtlMs,
            leaseRenewMs
          ).finally(() => {
            activeByCollector.delete(claimed.collector);
          });
          activeByCollector.set(claimed.collector, work);
          continue;
        }
      }

      if (args.once) {
        if (activeByCollector.size === 0) break;
        await Promise.race(activeByCollector.values());
        continue;
      }

      await io.sleep(args.pollMs, shutdown.signal);
    }

    await Promise.allSettled(activeByCollector.values());
    return 0;
  } catch (error) {
    io.stderr.write(`collector worker error: ${messageOf(error)}\n`);
    await Promise.allSettled(activeByCollector.values());
    return 1;
  } finally {
    unsubTerm();
    unsubInt();
    await runtime.close();
  }
};
