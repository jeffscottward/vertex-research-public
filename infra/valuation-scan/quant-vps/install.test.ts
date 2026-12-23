import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The QuantVPS route for the whole-market valuation scan collector (research only, no orders).
// The shared installer (infra/quant-vps/lib/install-node-collector.sh) has its own tests; these
// check the units and that the bundle builds. No test reaches QuantVPS or calls systemctl.
const here = (name: string): string =>
  fileURLToPath(new URL(`./${name}`, import.meta.url));
const read = (name: string): string => readFileSync(here(name), "utf8");

const directives = (text: string, key: string): string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));

describe("QuantVPS units", () => {
  const service = read("vertex-valuation-scan.service");
  const timer = read("vertex-valuation-scan.timer");

  it("runs the installed bundle once with the Autopilot Node", () => {
    expect(directives(service, "ExecStart")).toEqual([
      "/opt/vertex-autopilot/bin/node /opt/vertex-valuation-scan/vertex-valuation-scan-collect.mjs",
    ]);
    expect(directives(service, "WorkingDirectory")).toEqual([
      "/opt/vertex-valuation-scan",
    ]);
    expect(directives(service, "Type")).toEqual(["oneshot"]);
    expect(directives(service, "TimeoutStartSec")).toEqual(["1800"]);
    expect(directives(service, "After")).toEqual([
      "network-online.target vertex-web.service",
    ]);
    const install = read("install.sh");
    expect(install).toContain("unit=vertex-valuation-scan\n");
    expect(install).toContain(
      "entry=scripts/vertex-valuation-scan-collect.ts\n"
    );
    expect(install).toContain("bundle=vertex-valuation-scan-collect.mjs\n");
    expect(install).toContain("dropins=none\n");
  });

  it("reads secrets from the Autopilot environment file only", () => {
    expect(directives(service, "EnvironmentFile")).toEqual([
      "/etc/vertex-autopilot/autopilot.env",
    ]);
    expect(directives(service, "Environment")).toEqual([]);
    expect(directives(timer, "Environment")).toEqual([]);
  });

  it("keeps the hardening lines of the sector rotation service", () => {
    const model = readFileSync(
      fileURLToPath(
        new URL(
          "../../sector-rotation/quant-vps/vertex-sector-rotation.service",
          import.meta.url
        )
      ),
      "utf8"
    );
    const hardening = (text: string): string[] => {
      const lines = text.split("\n");
      return lines.slice(lines.indexOf("Nice=10"));
    };
    expect(hardening(service)).toEqual(hardening(model));
  });

  it("fires on weekdays after the close and catches up a missed run", () => {
    expect(directives(timer, "OnCalendar")).toEqual([
      "Mon..Fri 19:40 America/New_York",
    ]);
    expect(directives(timer, "Persistent")).toEqual(["true"]);
    expect(directives(timer, "WantedBy")).toEqual(["timers.target"]);
  });
});

describe("install.sh", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("builds the bundle with --build-only", { timeout: 60_000 }, () => {
    const base = mkdtempSync(join(tmpdir(), "valuation-scan-build-"));
    temps.push(base);
    const result = spawnSync(
      "bash",
      [here("install.sh"), "--build-only", "out"],
      {
        cwd: base,
        encoding: "utf8",
        env: { ...process.env, VERTEX_VALUATION_SCAN_ALLOW_DIRTY: "1" },
      }
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    for (const name of ["SOURCE_SHA", "remote-install.sh"]) {
      expect(existsSync(join(base, "out", name))).toBe(true);
    }
    const bundle = readFileSync(
      join(base, "out", "vertex-valuation-scan-collect.mjs"),
      "utf8"
    );
    expect(bundle).toContain("// scripts/valuation-scan/collect.ts");
    expect(bundle).toContain("valuationScan/collect");
  });

  it("rejects unknown arguments", () => {
    const result = spawnSync("bash", [here("install.sh"), "--bogus"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--build-only DIR");
  });
});
