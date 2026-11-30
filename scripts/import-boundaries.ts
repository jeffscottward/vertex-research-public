// Import boundary gate entry point; verify:core runs it (bun run boundaries:check). See scripts/ci/import-boundaries.ts.
import { fileURLToPath } from "node:url";
import { runImportBoundariesCli } from "./ci/import-boundaries.ts";

process.exitCode = await runImportBoundariesCli({
  root: fileURLToPath(new URL("..", import.meta.url)),
  stderr: process.stderr,
  stdout: process.stdout,
});
