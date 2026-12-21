// Background collector worker CLI (sector_rotation, sector_breadth, flow; research only, no orders).
// See scripts/collector-worker/worker.ts.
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

import { runCollectorWorker } from "./collector-worker/worker.ts";

const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (signal?.aborted === true) {
    resolve();
    return promise;
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
};

process.exitCode = await runCollectorWorker({
  argv: process.argv.slice(2),
  env: process.env,
  fetch: (url, init) => globalThis.fetch(url, init),
  host: hostname(),
  now: () => new Date(),
  openRuntime: (databaseUrl) => {
    const resource = createNodeDatabase({
      connectionString: databaseUrl,
      maxConnections: 6,
      onError: (error) => {
        process.stderr.write(
          `collector worker: pool error: ${error.message}\n`
        );
      },
      queryTimeoutMillis: 30_000,
    });
    return {
      close: resource.close,
      collectorJobs: createCollectorJobsRepository(resource.db),
      flow: createFlowRepository(resource.db),
      sectorBreadth: createSectorBreadthRepository(resource.db),
      sectorRotation: createSectorRotationRepository(resource.db),
    };
  },
  pid: process.pid,
  randomId: randomUUID,
  registerSignal: (signal, listener) => {
    process.on(signal, listener);
    return () => process.off(signal, listener);
  },
  runBreadth: executeSectorBreadthCollect,
  runFlow: executeFlowCollect,
  runSectorRotation: executeSectorRotationCollect,
  sleep,
  stderr: process.stderr,
  stdout: process.stdout,
});
