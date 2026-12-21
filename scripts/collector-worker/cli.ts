// Production IO wiring for the background collector worker CLI.
// Kept separate from scripts/vertex-collector-worker.ts so the root entry stays a thin wrapper
// and this module is 100% covered by unit tests.
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import {
  executeFlowCollect,
  executeSectorBreadthCollect,
  executeSectorRotationCollect,
} from "@darkfactory/api/server";
import {
  createCollectorJobsRepository,
  createFlowRepository,
  createNodeDatabase,
  createSectorBreadthRepository,
  createSectorRotationRepository,
} from "@darkfactory/db/server";

import {
  type CollectorWorkerIo,
  type CollectorWorkerRuntime,
  runCollectorWorker,
} from "./worker.ts";

const WORKER_DB_MAX_CONNECTIONS = 6;
const WORKER_DB_QUERY_TIMEOUT_MS = 30_000;

export const sleepWithSignal = (
  ms: number,
  signal?: AbortSignal
): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (signal?.aborted === true) {
    resolve();
    return promise;
  }
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
};

export const openCollectorWorkerRuntime = (
  databaseUrl: string,
  stderr: Readonly<{ write: (text: string) => unknown }> = process.stderr
): CollectorWorkerRuntime => {
  const resource = createNodeDatabase({
    connectionString: databaseUrl,
    maxConnections: WORKER_DB_MAX_CONNECTIONS,
    onError: (error) => {
      stderr.write(`collector worker: pool error: ${error.message}\n`);
    },
    queryTimeoutMillis: WORKER_DB_QUERY_TIMEOUT_MS,
  });
  return {
    close: resource.close,
    collectorJobs: createCollectorJobsRepository(resource.db),
    flow: createFlowRepository(resource.db),
    sectorBreadth: createSectorBreadthRepository(resource.db),
    sectorRotation: createSectorRotationRepository(resource.db),
  };
};

export const createCollectorWorkerCliIo = (
  overrides: Partial<CollectorWorkerIo> = {}
): CollectorWorkerIo => ({
  argv: process.argv.slice(2),
  env: process.env,
  fetch: (url, init) => globalThis.fetch(url, init),
  host: hostname(),
  now: () => new Date(),
  openRuntime: (databaseUrl) =>
    openCollectorWorkerRuntime(databaseUrl, overrides.stderr ?? process.stderr),
  pid: process.pid,
  randomId: randomUUID,
  registerSignal: (signal, listener) => {
    process.on(signal, listener);
    return () => process.off(signal, listener);
  },
  runBreadth: executeSectorBreadthCollect,
  runFlow: executeFlowCollect,
  runSectorRotation: executeSectorRotationCollect,
  sleep: sleepWithSignal,
  stderr: process.stderr,
  stdout: process.stdout,
  ...overrides,
});

export const runCollectorWorkerCli = (
  overrides: Partial<CollectorWorkerIo> = {}
): Promise<number> => runCollectorWorker(createCollectorWorkerCliIo(overrides));
