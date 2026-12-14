import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { scaledTimeout } from "../lib/test-timeout-scale.ts";

// Import boundary (owner 2026-11-14, card orochi-gitlab, D3): biome.jsonc forbids
// server-only modules in apps/web/src/components/**. The test lints probe files with
// the real biome.jsonc in a temporary copy of the repository layout, so nothing is
// written into the checkout and a parallel `bun run lint` never sees a probe.
// Biome 2.5 does not report diagnostics for --stdin-file-path input, so the probes
// are real files.
const root = fileURLToPath(new URL("../..", import.meta.url));
const biome = join(root, "node_modules", ".bin", "biome");
const RULE = "lint/style/noRestrictedImports";
const FOCUSED_RULE = "lint/suspicious/noFocusedTests";
const SKIPPED_RULE = "lint/suspicious/noSkippedTests";
const CONSOLE_RULE = "lint/suspicious/noConsole";
const TIMEOUT = scaledTimeout(60_000);

let workspace = "";

const lintSourceProbe = (
  directory: string,
  source: string,
  extension = ".tsx"
): { status: number | null; output: string } => {
  const file = join(
    directory,
    `probe-${Math.random().toString(36).slice(2)}${extension}`
  );
  writeFileSync(join(workspace, file), source);
  const result = spawnSync(biome, ["lint", "--vcs-enabled=false", file], {
    cwd: workspace,
    encoding: "utf8",
  });
  return { output: `${result.stdout}${result.stderr}`, status: result.status };
};

const lintProbe = (
  directory: string,
  specifier: string
): { status: number | null; output: string } =>
  lintSourceProbe(
    directory,
    `import { x } from "${specifier}";\n\nexport const y = x;\n`
  );

beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), "lint-boundary-"));
  copyFileSync(join(root, "biome.jsonc"), join(workspace, "biome.jsonc"));
  // biome.jsonc extends a shared preset that resolves from node_modules.
  symlinkSync(join(root, "node_modules"), join(workspace, "node_modules"));
  // biome.jsonc `plugins` names ./scripts/lint/*.grit (card trust-layers-checks); biome fails to
  // load the config if those paths are missing, so mirror the directory into the probe workspace.
  mkdirSync(join(workspace, "scripts"), { recursive: true });
  symlinkSync(
    join(root, "scripts", "lint"),
    join(workspace, "scripts", "lint"),
    "dir"
  );
  for (const directory of [
    "apps/web/src/components/trading",
    "apps/web/src/app",
    "apps/operator/src/components/runs",
    "packages/api/src",
    "packages/observability/src",
  ]) {
    mkdirSync(join(workspace, directory), { recursive: true });
  }
});

afterAll(() => {
  if (workspace) {
    rmSync(workspace, { force: true, recursive: true });
  }
});

describe("web component import boundary (biome.jsonc)", () => {
  it.each([
    "@darkfactory/api/server",
    "@darkfactory/db/server",
    "@darkfactory/api/server/vertex-trading",
    "../../../../../packages/api/src/server",
    "../../../../../packages/api/src/server/orders.ts",
  ])(
    "rejects %s in a UI component",
    (specifier) => {
      const result = lintProbe("apps/web/src/components/trading", specifier);
      expect(result.status).toBe(1);
      expect(result.output).toContain(RULE);
    },
    TIMEOUT
  );

  it.each(["@darkfactory/api/client", "@darkfactory/api/vertex"])(
    "accepts %s in a UI component",
    (specifier) => {
      const result = lintProbe("apps/web/src/components/trading", specifier);
      expect(result.output).not.toContain(RULE);
      expect(result.status).toBe(0);
    },
    TIMEOUT
  );

  it(
    "leaves server imports outside apps/web/src/components to other guards",
    () => {
      const result = lintProbe("apps/web/src/app", "@darkfactory/api/server");
      expect(result.output).not.toContain(RULE);
      expect(result.status).toBe(0);
    },
    TIMEOUT
  );

  // `bun run init --without-operator` deletes apps/operator and its biome.jsonc
  // override, so this probe runs only where the operator app exists.
  it.runIf(existsSync(join(root, "apps", "operator")))(
    "rejects server imports in operator UI components",
    () => {
      const result = lintProbe(
        "apps/operator/src/components/runs",
        "@darkfactory/api/server"
      );
      expect(result.status).toBe(1);
      expect(result.output).toContain(RULE);
    },
    TIMEOUT
  );
});

describe("determinism lint rules (biome.jsonc)", () => {
  it(
    "rejects focused and skipped tests",
    () => {
      const focused = lintSourceProbe(
        "packages/api/src",
        'import { it } from "vitest";\nit.only("focused", () => {});\n',
        ".test.ts"
      );
      expect(focused.status).toBe(1);
      expect(focused.output).toContain(FOCUSED_RULE);

      const skipped = lintSourceProbe(
        "packages/api/src",
        'import { it } from "vitest";\nit.skip("skipped", () => {});\n',
        ".test.ts"
      );
      expect(skipped.status).toBe(1);
      expect(skipped.output).toContain(SKIPPED_RULE);
    },
    TIMEOUT
  );

  it(
    "rejects console.* in app and package source while allowing tests and logger.ts",
    () => {
      const inApp = lintSourceProbe(
        "apps/web/src/app",
        'export const log = () => { console.info("noise"); };\n',
        ".ts"
      );
      expect(inApp.status).toBe(1);
      expect(inApp.output).toContain(CONSOLE_RULE);

      const inPkg = lintSourceProbe(
        "packages/api/src",
        'export const log = () => { console.error("noise"); };\n',
        ".ts"
      );
      expect(inPkg.status).toBe(1);
      expect(inPkg.output).toContain(CONSOLE_RULE);

      const inTest = lintSourceProbe(
        "packages/api/src",
        'export const log = () => { console.info("ok in test"); };\n',
        ".test.ts"
      );
      expect(inTest.output).not.toContain(CONSOLE_RULE);
      expect(inTest.status).toBe(0);

      const loggerFile = "packages/observability/src/logger.ts";
      writeFileSync(
        join(workspace, loggerFile),
        "export const writeLine = (line: string) => { console.info(line); };\n"
      );
      const inLogger = spawnSync(
        biome,
        ["lint", "--vcs-enabled=false", loggerFile],
        { cwd: workspace, encoding: "utf8" }
      );
      expect(`${inLogger.stdout}${inLogger.stderr}`).not.toContain(
        CONSOLE_RULE
      );
      expect(inLogger.status).toBe(0);
    },
    TIMEOUT
  );
});
