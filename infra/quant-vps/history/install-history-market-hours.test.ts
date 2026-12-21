import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// QuantVPS installers run as root or over SSH to QuantVPS, so this test never executes a full
// installer. It slices the marked market-hours-guard block out of each guarded installer, verifies
// all guarded installers carry the exact same fail-closed block before any host probe or mutation,
// and executes that block under bash with a fixed New York time via VERTEX_DEPLOY_NY_TIME.
const START = "# market-hours-guard:start\n";
const END = "# market-hours-guard:end\n";

const INSTALLERS = [
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "H=/opt/vertex-history",
    label: "install-history.sh",
    rel: "./install-history.sh",
  },
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "H=/opt/vertex-portfolio",
    label: "install-portfolio.sh",
    rel: "../portfolio/install-portfolio.sh",
  },
  {
    afterAnchor: 'TS="$(date -u +%Y%m%dT%H%M%SZ)"',
    beforeAnchor: "STAGE=",
    label: "odte-quotes/install.sh",
    rel: "../odte-quotes/install.sh",
  },
] as const;

const readInstaller = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const extractGuard = (text: string): string => {
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start < 0 || end <= start) {
    throw new Error("market-hours-guard markers missing");
  }
  return text.slice(start, end);
};

const runGuard = (block: string, time: string) => {
  const result = spawnSync(
    "bash",
    ["-c", `set -euo pipefail\n${block}\necho guard-passed`],
    {
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        VERTEX_DEPLOY_NY_TIME: time,
      },
    }
  );
  return { status: result.status, stdout: result.stdout };
};

describe("QuantVPS installer market-hours-guard parity", () => {
  it("uses one byte-identical fail-closed guard block across all guarded installers", () => {
    const blocks = INSTALLERS.map(({ rel }) =>
      extractGuard(readInstaller(rel))
    );
    expect(new Set(blocks).size).toBe(1);
  });

  it("backs up existing runtime files before overwriting in install-portfolio.sh", () => {
    const portfolio = readInstaller("../portfolio/install-portfolio.sh");
    const backupLine =
      'for f in vertex_portfolio.py test_vertex_portfolio.py resolve-gateway.sh; do [ -f "$H/$f" ] && cp -p "$H/$f" "$R/$f" || true; done';
    expect(portfolio).toContain(backupLine);
    expect(portfolio.indexOf(backupLine)).toBeGreaterThan(
      portfolio.indexOf('mkdir -p "$H" "$R"')
    );
    expect(portfolio.indexOf(backupLine)).toBeLessThan(
      portfolio.indexOf("STAGE=$(mktemp -d $H/.stage-XXXXXX)")
    );
  });
});

describe.each(INSTALLERS)(
  "$label market hours guard",
  ({ afterAnchor, beforeAnchor, rel }) => {
    const text = readInstaller(rel);
    const block = extractGuard(text);

    it("sits after initial config/timestamp checks and before the first host probe or write", () => {
      expect(text.indexOf(START)).toBeGreaterThan(text.indexOf(afterAnchor));
      expect(text.indexOf(END)).toBeGreaterThan(text.indexOf(START));
      expect(text.indexOf(beforeAnchor)).toBeGreaterThan(text.indexOf(END));
      expect(block).toContain("America/New_York");
    });

    it("refuses on a weekday from 08:30 to 15:59 New York time and changes nothing", () => {
      for (const time of ["1 0830 EST", "3 1200 EDT", "5 1559 EDT"]) {
        const result = runGuard(block, time);
        expect(result.status).toBe(3);
        expect(result.stdout).toContain(
          "market hours (08:30-16:00 New York time on a weekday) or unknown time: no QuantVPS deploy now; nothing changed"
        );
        expect(result.stdout).not.toContain("guard-passed");
      }
    });

    it("allows 08:29, 16:00 and the weekend", () => {
      for (const time of [
        "1 0829 EST",
        "5 1600 EDT",
        "6 1200 EST",
        "7 0900 EDT",
      ]) {
        const result = runGuard(block, time);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("guard-passed");
        expect(result.stdout).toContain(
          "market hours guard: test hook VERTEX_DEPLOY_NY_TIME replaces the clock"
        );
      }
    });

    it("counts a time that cannot be read as market hours", () => {
      for (const time of [
        "6 1200 UTC",
        "6 1200",
        "8 1200 EST",
        "6 2500 EST",
        "x",
      ]) {
        expect(runGuard(block, time).status).toBe(3);
      }
    });

    it("has no override", () => {
      expect(block).not.toMatch(/ALLOW/u);
    });
  }
);
