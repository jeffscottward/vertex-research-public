// Trader master-rules importer (knowledge-base _master-rules or research pack → Postgres).
// See scripts/master-rules/import-master-rules.ts.
import { homedir } from "node:os";

import { runMasterRulesImport } from "./master-rules/import-master-rules.ts";

process.exitCode = await runMasterRulesImport(
  process.argv.slice(2),
  { env: process.env, stderr: process.stderr, stdout: process.stdout },
  { home: homedir() }
);
