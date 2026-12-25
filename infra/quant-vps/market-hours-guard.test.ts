import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const START = "# market-hours-guard:start\n";
const END = "# market-hours-guard:end\n";

const GUARD_SOURCES = [
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "H=/opt/vertex-history",
    label: "history/install-history.sh",
    rel: "./history/install-history.sh",
  },
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "H=/opt/vertex-ibkr-recovery",
    label: "recovery/install-recovery.sh",
    rel: "./recovery/install-recovery.sh",
  },
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "H=/opt/vertex-portfolio",
    label: "portfolio/install-portfolio.sh",
    rel: "./portfolio/install-portfolio.sh",
  },
  {
    afterAnchor: 'TS="$(date -u +%Y%m%dT%H%M%SZ)"',
    beforeAnchor: "STAGE=",
    label: "odte-quotes/install.sh",
    rel: "./odte-quotes/install.sh",
  },
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "BackendState",
    label: "status/install-tailnet.sh",
    rel: "./status/install-tailnet.sh",
  },
  {
    afterAnchor: "VERTEX_STATUS_ENABLE_V2",
    beforeAnchor: "mkdir -p",
    label: "status/install-remote.sh",
    rel: "./status/install-remote.sh",
  },
  {
    afterAnchor: "RIG_IPS=$(",
    beforeAnchor: "for req in",
    label: "status/deploy-status-v2-alert.sh",
    rel: "./status/deploy-status-v2-alert.sh",
  },
  {
    afterAnchor: "SRC_DIR=",
    beforeAnchor: "mkdir",
    label: "status/deploy-status-v2-ibkr-monitor.sh",
    rel: "./status/deploy-status-v2-ibkr-monitor.sh",
  },
  {
    afterAnchor: "#!/usr/bin/env bash",
    beforeAnchor: null,
    label: "lib/market-hours-guard.sh",
    rel: "./lib/market-hours-guard.sh",
  },
] as const;

const readScript = (rel: string): string =>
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
      env: { ...process.env, VERTEX_DEPLOY_NY_TIME: time },
    }
  );
  if (result.error) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout };
};

describe("QuantVPS market-hours-guard parity", () => {
  it("keeps one byte-identical guard block across every installer and lib/market-hours-guard.sh", () => {
    const blocks = GUARD_SOURCES.map(({ rel }) =>
      extractGuard(readScript(rel))
    );
    expect(new Set(blocks).size).toBe(1);
    const lib = readScript("./lib/deploy-blackout.sh");
    const blackout = lib.slice(lib.indexOf("# deploy-blackout:start\n"));
    expect(blackout).toMatch(/# deploy-blackout:end\n$/u);
    expect(blocks[0]).toContain(blackout);
  });

  it("lists the Fed decision days of every covered year", () => {
    // Second day of each scheduled meeting:
    // https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
    const lib = readScript("./lib/deploy-blackout.sh");
    const value = (name: string): string[] =>
      (new RegExp(`^${name}="([^"]+)"`, "mu").exec(lib)?.[1] ?? "").split(
        /\s+/u
      );
    expect(value("FED_DECISION_YEARS")).toEqual(["2026", "2027"]);
    expect(value("FED_DECISION_DAYS")).toEqual([
      "2026-01-28",
      "2026-03-18",
      "2026-04-29",
      "2026-06-17",
      "2026-07-29",
      "2026-09-16",
      "2026-10-28",
      "2026-12-09",
      "2027-01-27",
      "2027-03-17",
      "2027-04-28",
      "2027-06-09",
      "2027-07-28",
      "2027-09-15",
      "2027-10-27",
      "2027-11-17",
    ]);
  });

  it("refuses when the shared function is missing", () => {
    const block = extractGuard(readScript("./lib/market-hours-guard.sh"));
    const broken = block.replace("deploy_allowed() {", "renamed() {");
    expect(broken).not.toBe(block);
    expect(runGuard(broken, "6 1200 EST").status).toBe(3);
  });

  it("finds a guard or a stated exemption in every QuantVPS install, deploy and restart script", () => {
    const exempt = new Map([
      ["infra/quant-vps/lib/deploy-blackout.sh", "the definition"],
      [
        "infra/quant-vps/web/stage-release.sh",
        "copies files, restarts nothing",
      ],
      [
        "infra/quant-vps/research-lenses/push-research-lenses.sh",
        "copies data, restarts nothing",
      ],
    ]);
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const listed = spawnSync("git", ["ls-files", "infra"], {
      cwd: root,
      encoding: "utf8",
    });
    const scripts = listed.stdout.split("\n").filter(
      (path) =>
        /quant-vps\/.*\.sh$|^infra\/openbb\/(?:freshness|overdue)\/.*\.sh$/u.test(
          path
        ) &&
        // Programs that services run on the host, not install or deploy scripts.
        !/\/exec-node\/(?:runtime|consumers)\/|\/resolve-gateway\.sh$/u.test(
          path
        )
    );
    expect(scripts.length).toBeGreaterThan(15);
    const unguarded = scripts.filter(
      (path) =>
        !(
          exempt.has(path) ||
          /^(?:# market-hours-guard:start$|\s*source ".*\/(?:market-hours-guard|deploy-blackout|install-node-collector)\.sh")/mu.test(
            readFileSync(`${root}${path}`, "utf8")
          )
        )
    );
    expect(unguarded).toEqual([]);
  });

  it("backs up existing runtime files before overwriting in install-portfolio.sh", () => {
    const portfolio = readScript("./portfolio/install-portfolio.sh");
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

  it("executes lib/market-hours-guard.sh directly when sourced", () => {
    const libPath = fileURLToPath(
      new URL("./lib/market-hours-guard.sh", import.meta.url)
    );
    const blocked = spawnSync(
      "bash",
      ["-c", `set -euo pipefail; source "$1"; echo sourced-ok`, "--", libPath],
      {
        encoding: "utf8",
        env: { ...process.env, VERTEX_DEPLOY_NY_TIME: "2 0830 EST" },
      }
    );
    expect(blocked.status).toBe(3);
    expect(blocked.stdout).not.toContain("sourced-ok");

    const allowed = spawnSync(
      "bash",
      ["-c", `set -euo pipefail; source "$1"; echo sourced-ok`, "--", libPath],
      {
        encoding: "utf8",
        env: { ...process.env, VERTEX_DEPLOY_NY_TIME: "6 1200 EST" },
      }
    );
    expect(allowed.status).toBe(0);
    expect(allowed.stdout).toContain("sourced-ok");
  });
});

describe.each(GUARD_SOURCES)(
  "$label market-hours-guard",
  ({ afterAnchor, beforeAnchor, rel }) => {
    const text = readScript(rel);
    const block = extractGuard(text);

    it("sits after preconditions and before any host probe or mutation", () => {
      expect(text.indexOf(START)).toBeGreaterThan(text.indexOf(afterAnchor));
      expect(text.indexOf(END)).toBeGreaterThan(text.indexOf(START));
      if (beforeAnchor !== null) {
        expect(text.indexOf(beforeAnchor)).toBeGreaterThan(text.indexOf(END));
      }
      expect(block).toContain("America/New_York");
    });

    it.each([
      ["2026-12-01 2 0700 EST", "data releases"],
      ["2026-12-01 2 0830 EST", "data releases"],
      ["2026-12-01 2 0959 EST", "data releases"],
      ["2026-12-01 2 1600 EST", "earnings reports"],
      ["2026-12-01 2 1859 EST", "earnings reports"],
      // Early-close day (13:00): the earnings block stays.
      ["2026-11-27 5 1600 EST", "earnings reports"],
      ["2026-11-27 5 1859 EST", "earnings reports"],
      // Fed decision days.
      ["2026-12-09 3 1300 EST", "Fed decision day"],
      ["2027-06-09 3 1559 EDT", "Fed decision day"],
      ["2026-12-09 3 1600 EST", "earnings reports"],
      // No Fed calendar for the year, or no date: fail closed.
      ["2028-02-01 2 1300 EST", "no Fed calendar"],
      ["2025-02-04 2 1559 EST", "no Fed calendar"],
      ["2 1400 EST", "no Fed calendar"],
    ])("refuses %s (%s) and changes nothing", (time, reason) => {
      const result = runGuard(block, time);
      expect(result.status).toBe(3);
      expect(result.stdout).toContain("deploy blackout (");
      expect(result.stdout).toContain(reason);
      expect(result.stdout).toContain("nothing changed");
      expect(result.stdout).not.toContain("guard-passed");
    });

    it.each([
      "2026-12-01 2 0000 EST",
      "2026-12-01 2 0659 EST",
      "2026-12-01 2 1000 EST",
      "2026-12-01 2 1300 EST",
      "2026-12-01 2 1559 EST",
      "2026-12-01 2 1900 EST",
      "2026-11-27 5 1400 EST",
      "2026-12-09 3 1000 EST",
      "2026-12-09 3 1259 EST",
      "2026-12-09 3 1900 EST",
      "2028-02-01 2 1259 EST",
      "2026-12-05 6 0830 EST",
      "2026-12-06 7 1700 EST",
      "6 1400 EST",
      "2 1259 EST",
    ])("allows %s", (time) => {
      const result = runGuard(block, time);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("guard-passed");
      expect(result.stdout).toContain(
        "market hours guard: test hook VERTEX_DEPLOY_NY_TIME replaces the clock"
      );
    });

    it("fails closed on unreadable, UTC, or malformed clock values", () => {
      for (const time of [
        "6 1200 UTC",
        "6 1200",
        "2026-12-05 6 1200 UTC",
        "2026-12-05 6 1200",
        "2026-12-5 6 1200 EST",
        "2026-12-05 6 1200 EST x",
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
