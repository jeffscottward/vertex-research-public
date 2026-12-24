// Historical test of the option model gap (research only). See scripts/research/option-model-gap.ts.
import { runOptionModelGapCli } from "./research/option-model-gap.ts";

process.exitCode = await runOptionModelGapCli(process.argv.slice(2), {
  stderr: process.stderr,
  stdout: process.stdout,
});
