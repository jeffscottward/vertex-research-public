import { readFile, writeFile } from "node:fs/promises";
import { runCoverageRatchet } from "./lib/coverage-ratchet.ts";

process.exitCode = await runCoverageRatchet(process.argv.slice(2), {
  cwd: process.cwd(),
  error: (line) => process.stderr.write(`${line}\n`),
  output: (line) => process.stdout.write(`${line}\n`),
  readText: (path) => readFile(path, "utf8"),
  writeText: (path, text) => writeFile(path, text),
});
