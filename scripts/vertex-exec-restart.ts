// Safe restart of one Vertex exec engine (no order in flight, outside 07:00-16:00 New York time on
// NYSE trading days). See scripts/exec-restart/run.ts and docs/exec-safe-restart.md.
import { runSafeRestart, systemSafeRestartIo } from "./exec-restart/run.ts";

process.exitCode = await runSafeRestart(systemSafeRestartIo(process));
