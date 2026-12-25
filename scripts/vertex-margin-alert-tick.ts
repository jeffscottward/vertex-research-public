// Margin alert tick entrypoint for QuantVPS (read-only for the account). See scripts/margin-alert/tick.ts.
import { runMarginAlertTick } from "./margin-alert/tick.ts";

process.exitCode = await runMarginAlertTick({
  argv: process.argv.slice(2),
  env: process.env,
  post: (url, init) => globalThis.fetch(url, init),
  stderr: process.stderr,
  stdout: process.stdout,
});
