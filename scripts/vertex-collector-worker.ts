// Background collector worker CLI (sector_rotation, sector_breadth, flow; research only, no orders).
// See scripts/collector-worker/worker.ts.
import { runCollectorWorkerCli } from "./collector-worker/cli.ts";

process.exitCode = await runCollectorWorkerCli();
