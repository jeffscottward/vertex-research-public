// Scheduled JEV verdict refresh for active Go-Live draft symbols (no orders, public bars only).
// See scripts/jev/refresh-active.ts.
import { runJevRefreshTick } from "./jev/refresh-active.ts";

process.exitCode = await runJevRefreshTick({
  argv: process.argv.slice(2),
  env: process.env,
  fetch: (url, init) => globalThis.fetch(url, init),
  stderr: process.stderr,
  stdout: process.stdout,
});
