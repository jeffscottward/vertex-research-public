import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The shared installer's behavior is tested in ../lib and infra/openbb/freshness. This file checks
// the margin alert's own units and bundle.
const here = (name: string): string =>
  fileURLToPath(new URL(`./${name}`, import.meta.url));
const read = (name: string): string => readFileSync(here(name), "utf8");
const directives = (text: string, key: string): string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));

describe("QuantVPS margin-alert units", () => {
  it("runs the installed bundle hardened, with settings from environment files", () => {
    const service = read("vertex-margin-alert.service");
    expect(directives(service, "ExecStart")).toEqual([
      "/opt/vertex-autopilot/bin/node /opt/vertex-margin-alert/vertex-margin-alert-tick.mjs",
    ]);
    expect(directives(service, "EnvironmentFile")).toEqual([
      "/etc/vertex-autopilot/autopilot.env",
    ]);
    expect(directives(service, "Environment")).toEqual([]);
    expect(directives(service, "DynamicUser")).toEqual(["yes"]);
    expect(directives(service, "ProtectSystem")).toEqual(["strict"]);
    // Longer than the check (40 s), the chat post (10 s) and the acknowledgement (10 s).
    expect(directives(service, "TimeoutStartSec")).toEqual(["120"]);
    for (const [dropIn, env] of [
      ["agent-key", "agent-key"],
      ["alert-route", "alert"],
    ])
      expect(
        directives(
          read(`vertex-margin-alert.service.d/${dropIn}.conf`),
          "EnvironmentFile"
        )
      ).toEqual([`/etc/vertex-margin-alert/${env}.env`]);
  });

  it("runs every 5 minutes on weekdays around the regular session", () => {
    expect(directives(read("vertex-margin-alert.timer"), "OnCalendar")).toEqual(
      ["Mon..Fri *-*-* 09..16:00/5:00 America/New_York"]
    );
  });

  it("builds a bundle that Node can run", { timeout: 60_000 }, () => {
    const out = mkdtempSync(join(tmpdir(), "margin-alert-build-"));
    try {
      const build = spawnSync(
        "bash",
        [here("install.sh"), "--build-only", out],
        {
          encoding: "utf8",
          env: { ...process.env, VERTEX_MARGIN_ALERT_ALLOW_DIRTY: "1" },
        }
      );
      expect(build.status, build.stderr).toBe(0);
      expect(existsSync(join(out, "vertex-margin-alert.timer"))).toBe(true);
      const tick = spawnSync(
        process.execPath,
        [join(out, "vertex-margin-alert-tick.mjs"), "--bogus"],
        { encoding: "utf8" }
      );
      expect(tick.status).toBe(2);
      expect(tick.stderr).toContain("unknown argument: --bogus");
    } finally {
      rmSync(out, { force: true, recursive: true });
    }
  });
});
