// Agent outcomes outbox timeout and retention tick for the scheduler (observability only, no orders).
// See scripts/agent-outcomes/tick.ts and docs/vertex-rebuild/durable-agent-outcomes-design.md.
import { runAgentOutcomesTick } from "./agent-outcomes/tick.ts";

process.exitCode = await runAgentOutcomesTick({
  env: process.env,
  stderr: process.stderr,
  stdout: process.stdout,
});
