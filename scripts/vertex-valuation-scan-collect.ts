// Whole-market valuation scan collector for the QuantVPS timer (research only, no orders). See
// scripts/valuation-scan/collect.ts.
import { setTimeout as delay } from "node:timers/promises";

import { runValuationScanCollect } from "./valuation-scan/collect.ts";

process.exitCode = await runValuationScanCollect({
  argv: process.argv.slice(2),
  env: process.env,
  fetch: (url, init) => globalThis.fetch(url, init),
  now: () => Date.now(),
  sleep: (ms) => delay(ms),
  stderr: process.stderr,
  stdout: process.stdout,
});
