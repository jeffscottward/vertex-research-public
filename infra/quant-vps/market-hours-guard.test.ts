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

describe("QuantVPS market-hours-guard parity (recovery & shared lib)", () => {
  it("keeps one byte-identical guard block across history, recovery, and lib/market-hours-guard.sh", () => {
    const blocks = GUARD_SOURCES.map(({ rel }) =>
      extractGuard(readScript(rel))
    );
    expect(new Set(blocks).size).toBe(1);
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
        env: { ...process.env, VERTEX_DEPLOY_NY_TIME: "2 1030 EST" },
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

    it("refuses weekdays 08:30-15:59 New York time and changes nothing", () => {
      for (const time of ["1 0830 EST", "3 1200 EDT", "5 1559 EDT"]) {
        const result = runGuard(block, time);
        expect(result.status).toBe(3);
        expect(result.stdout).toContain(
          "market hours (08:30-16:00 New York time on a weekday) or unknown time: no QuantVPS deploy now; nothing changed"
        );
        expect(result.stdout).not.toContain("guard-passed");
      }
    });

    it("allows 08:29, 16:00, and weekends", () => {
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

    it("fails closed on unreadable, UTC, or malformed clock values", () => {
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
