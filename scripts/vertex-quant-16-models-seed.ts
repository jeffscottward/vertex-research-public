// 16 quant models strategy-library seed CLI. See scripts/strategy-library/quant-16-models.ts.
import { runQuant16ModelsSeed } from "./strategy-library/quant-16-models.ts";

process.exitCode = await runQuant16ModelsSeed(process.argv.slice(2), {
  env: process.env,
  stderr: process.stderr,
  stdout: process.stdout,
});
