import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const libPath = fileURLToPath(
  new URL("./install-node-collector.sh", import.meta.url)
);

const WRAPPERS = [
  {
    envPrefix: "VERTEX_FLOW",
    rel: "../../flow/quant-vps/install.sh",
    unit: "vertex-flow",
  },
  {
    envPrefix: "VERTEX_RESEARCH_SCREEN",
    rel: "../../research-screen/quant-vps/install.sh",
    unit: "vertex-research-screen",
  },
  {
    envPrefix: "VERTEX_SECTOR_ROTATION",
    rel: "../../sector-rotation/quant-vps/install.sh",
    unit: "vertex-sector-rotation",
  },
  {
    envPrefix: "VERTEX_OPENBB_FRESHNESS",
    rel: "../../openbb/freshness/install.sh",
    unit: "vertex-openbb-freshness",
  },
  {
    envPrefix: "VERTEX_OPENBB_OVERDUE",
    rel: "../../openbb/overdue/install.sh",
    unit: "vertex-openbb-overdue",
  },
  {
    envPrefix: "VERTEX_VALUATION_SCAN",
    rel: "../../valuation-scan/quant-vps/install.sh",
    unit: "vertex-valuation-scan",
  },
  {
    envPrefix: "VERTEX_MARGIN_ALERT",
    rel: "../margin-alert/install.sh",
    unit: "vertex-margin-alert",
  },
] as const;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("install-node-collector.sh shared helper", () => {
  it("is delegated to by all 7 Node-bundled QuantVPS collector installers", () => {
    for (const { rel, unit } of WRAPPERS) {
      const text = readFileSync(
        fileURLToPath(new URL(rel, import.meta.url)),
        "utf8"
      );
      expect(text).toContain("infra/quant-vps/lib/install-node-collector.sh");
      expect(text).toContain(`unit=${unit}`);
    }
  });

  it("refuses live deploys during the deploy blackout before calling SSH", () => {
    const dir = mkdtempSync(join(tmpdir(), "collector-guard-"));
    temps.push(dir);
    const sshSentinel = join(dir, "ssh-called");
    const fakeSsh = join(dir, "ssh");
    writeFileSync(fakeSsh, `#!/usr/bin/env bash\ntouch "${sshSentinel}"\n`);
    chmodSync(fakeSsh, 0o755);

    for (const { envPrefix, rel } of WRAPPERS) {
      const wrapperPath = fileURLToPath(new URL(rel, import.meta.url));
      const result = spawnSync("bash", [wrapperPath], {
        encoding: "utf8",
        env: {
          ...process.env,
          VERTEX_DEPLOY_NY_TIME: "3 0830 EDT",
          [`${envPrefix}_ALLOW_DIRTY`]: "1",
          [`${envPrefix}_SSH`]: fakeSsh,
        },
      });
      expect(result.status).toBe(3);
      expect(result.stdout).toContain(
        "no QuantVPS deploy now; nothing changed"
      );
      expect(existsSync(sshSentinel)).toBe(false);
    }
  });

  it("refuses when a window opens during the build", {
    timeout: 60_000,
  }, () => {
    const dir = mkdtempSync(join(tmpdir(), "collector-clock-"));
    temps.push(dir);
    const used = join(dir, "clock-used");
    const sshSentinel = join(dir, "ssh-called");
    const fakeSsh = join(dir, "ssh");
    writeFileSync(fakeSsh, `#!/usr/bin/env bash\ntouch "${sshSentinel}"\n`);
    chmodSync(fakeSsh, 0o755);
    writeFileSync(
      join(dir, "date"),
      `#!/usr/bin/env bash
if [[ "$*" == *%u* ]]; then
  if [ -e "${used}" ]; then echo "2026-12-01 2 0700 EST"; else touch "${used}"; echo "2026-12-01 2 0659 EST"; fi
else exec /usr/bin/date "$@"; fi
`
    );
    chmodSync(join(dir, "date"), 0o755);
    const wrapper = WRAPPERS[0];
    const result = spawnSync(
      "bash",
      [fileURLToPath(new URL(wrapper.rel, import.meta.url))],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}:${process.env["PATH"] ?? ""}`,
          VERTEX_DEPLOY_NY_TIME: "",
          [`${wrapper.envPrefix}_ALLOW_DIRTY`]: "1",
          [`${wrapper.envPrefix}_SSH`]: fakeSsh,
        },
      }
    );
    expect(existsSync(used)).toBe(true);
    expect(result.status, result.stderr).toBe(3);
    expect(result.stdout).toContain("data releases");
    expect(existsSync(sshSentinel)).toBe(false);
  });

  it("allows --build-only during the deploy blackout because it never touches QuantVPS", {
    timeout: 60_000,
  }, () => {
    const dir = mkdtempSync(join(tmpdir(), "collector-build-"));
    temps.push(dir);
    const out = join(dir, "stage");
    const wrapperPath = fileURLToPath(
      new URL(WRAPPERS[0].rel, import.meta.url)
    );
    const result = spawnSync("bash", [wrapperPath, "--build-only", out], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_NY_TIME: "3 0830 EDT",
        VERTEX_FLOW_ALLOW_DIRTY: "1",
      },
    });
    expect(result.status).toBe(0);
    expect(existsSync(join(out, "remote-install.sh"))).toBe(true);
  });

  it.each([
    [
      "missing config var",
      "unit=vertex-test; entry=a; bundle=b.mjs; env_prefix=X; dropins=none",
    ],
    [
      "invalid unit",
      "here=/tmp; unit=BAD_UNIT; entry=a; bundle=b.mjs; env_prefix=X; dropins=none",
    ],
    [
      "invalid bundle",
      "here=/tmp; unit=vertex-test; entry=a; bundle=bad.js; env_prefix=X; dropins=none",
    ],
    [
      "invalid env_prefix",
      "here=/tmp; unit=vertex-test; entry=a; bundle=b.mjs; env_prefix=bad; dropins=none",
    ],
    [
      "invalid dropins mode",
      "here=/tmp; unit=vertex-test; entry=a; bundle=b.mjs; env_prefix=X; dropins=bogus",
    ],
  ])("fails closed on %s", (_label, setup) => {
    const result = spawnSync(
      "bash",
      ["-c", `set -euo pipefail; ${setup}; source "$1"`, "--", libPath],
      { encoding: "utf8" }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("install.sh:");
  });
});
