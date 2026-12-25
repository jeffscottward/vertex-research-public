import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(
  new URL("./restart-when-idle.sh", import.meta.url)
);
const fixturesDir = fileURLToPath(
  new URL("./fixtures/restart-when-idle", import.meta.url)
);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const write = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};

const mkRelease = (
  root: string,
  sha: string,
  ts: string,
  options: { failed?: boolean } = {}
) => {
  const id = `${sha}-${ts}`;
  const dir = join(root, "releases", id);
  mkdirSync(join(dir, "apps/web/dist/client"), { recursive: true });
  write(join(dir, "apps/web/dist/server/index.js"), "export default {};\n");
  write(join(dir, "infra/quant-vps/web/run-server.mjs"), "// runner\n");
  write(join(dir, "RELEASE_SHA"), `${sha}\n`);
  if (options.failed) write(join(dir, "FAILED"), "1\n");
  return { dir, id };
};

interface HarnessOptions {
  containerChanged?: boolean;
  healthSequence?: string[];
  migrationExit?: number;
  nyTime?: string;
  probe?: string;
  skipTimestampBump?: boolean;
}

const makeHarness = (options: HarnessOptions = {}) => {
  const base = mkdtempSync(join(tmpdir(), "vertex-restart-atomic-"));
  temps.push(base);
  const gitRepo = join(base, "git");
  mkdirSync(gitRepo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: gitRepo });
  execFileSync("git", ["config", "user.email", "t@e.test"], { cwd: gitRepo });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: gitRepo });
  write(join(gitRepo, "a.txt"), "1\n");
  execFileSync("git", ["add", "a.txt"], { cwd: gitRepo });
  execFileSync("git", ["commit", "-q", "-m", "c1"], { cwd: gitRepo });
  const oldSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: gitRepo,
    encoding: "utf8",
  }).trim();
  write(join(gitRepo, "a.txt"), "2\n");
  execFileSync("git", ["add", "a.txt"], { cwd: gitRepo });
  execFileSync("git", ["commit", "-q", "-m", "c2"], { cwd: gitRepo });
  const newSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: gitRepo,
    encoding: "utf8",
  }).trim();

  const webRoot = join(base, "opt");
  const prev = mkRelease(webRoot, oldSha, "20261220T010000Z");
  const next = mkRelease(webRoot, newSha, "20261221T210000Z");
  symlinkSync(`releases/${prev.id}`, join(webRoot, "current"));
  write(join(webRoot, "DEPLOYED_SHA"), `${oldSha}\n`);
  write(join(webRoot, ".staged-release"), `${next.id}\n`);

  const stateFile = join(base, "state.json");
  write(
    stateFile,
    JSON.stringify({
      healthIdx: 0,
      healthSequence: options.healthSequence ?? [
        "root=200 dashboard=307 http://127.0.0.1:3450/sign-in active=active",
      ],
      restarts: 0,
      startsCount: 0,
    })
  );

  const probeText =
    options.probe ??
    readFileSync(join(fixturesDir, "idle-keepalive.txt"), "utf8");
  const probeFile = join(base, "probe.txt");
  write(probeFile, probeText);

  const alertsFile = join(base, "alerts.log");
  const alertBin = join(base, "alert.sh");
  write(
    alertBin,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$1" >> "${alertsFile}"\n`,
    0o755
  );

  const migBin = join(base, "mig.sh");
  write(
    migBin,
    `#!/usr/bin/env bash
if [ "\${1:-}" = "--print-sql" ]; then echo "SELECT 1;"; exit 0; fi
echo "migrations checked"
exit ${options.migrationExit ?? 0}
`,
    0o755
  );

  // Fake ssh executing real release/rollback commands locally while mocking systemctl/docker/curl/probe.
  const sshBin = join(base, "ssh.sh");
  write(
    sshBin,
    `#!/usr/bin/env bash
set -uo pipefail
cmd="$1"
case "$cmd" in
  ": probe;"*)
    cat "${probeFile}"
    ;;
  ": health;"*)
    node -e '
      const fs = require("node:fs");
      const s = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"));
      const line = s.healthSequence[Math.min(s.healthIdx, s.healthSequence.length - 1)];
      s.healthIdx += 1;
      fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(s));
      console.log(line);
    '
    ;;
  ": starts;"*)
    node -e '
      const fs = require("node:fs");
      const s = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"));
      s.startsCount += 1;
      fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(s));
      const ts = ${options.skipTimestampBump ? "0" : "s.restarts"};
      const contTs = ${options.containerChanged ? "s.startsCount" : "1"};
      console.log("vertex-web Mon 2026-12-21 0" + ts + ":00:00 UTC");
      console.log("/nautilus-trader 2026-12-21T0" + contTs + ":00:00Z");
    '
    ;;
  ": migrations;"*)
    echo "ok"
    ;;
  *)
    fakebin="${base}/fakebin"
    mkdir -p "$fakebin"
    cat >"$fakebin/systemctl" <<'SC'
#!/usr/bin/env bash
node -e '
  const fs = require("node:fs");
  const s = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"));
  s.restarts += 1;
  fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(s));
'
SC
    chmod +x "$fakebin/systemctl"
    PATH="$fakebin:$PATH" bash -c "$cmd"
    ;;
esac
`,
    0o755
  );

  const run = (args: string[] = [], extraEnv: Record<string, string> = {}) => {
    const res = spawnSync("bash", [script, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: gitRepo,
        VERTEX_DEPLOY_NY_TIME: options.nyTime ?? "2026-12-21 1 2030 EST",
        VERTEX_MIGRATIONS_CHECKER: migBin,
        VERTEX_RESTART_ALERT: alertBin,
        VERTEX_RESTART_BASH_VERSION: "5.3",
        VERTEX_RESTART_HEALTH_TIMEOUT: "1",
        VERTEX_RESTART_LOCK: join(base, "restart.lock"),
        VERTEX_RESTART_POLL: "0",
        VERTEX_RESTART_SLEEP: "true",
        VERTEX_WEB_ROOT: webRoot,
        VERTEX_WEB_SSH: sshBin,
        VERTEX_WORKER_PAUSE_FILE: join(base, "worker.pause"),
        ...extraEnv,
      },
    });
    return {
      alerts: existsSync(alertsFile) ? readFileSync(alertsFile, "utf8") : "",
      current: readlinkSync(join(webRoot, "current")),
      deployedSha: readFileSync(join(webRoot, "DEPLOYED_SHA"), "utf8").trim(),
      output: `${res.stdout}\n${res.stderr}`,
      status: res.status,
    };
  };

  return { base, newSha, next, oldSha, prev, run, webRoot };
};

describe("restart-when-idle.sh --decide fixtures", () => {
  it.each([
    ["idle-keepalive.txt", "idle"],
    ["idle-no-connections.txt", "idle"],
    ["idle-unit-inactive.txt", "idle"],
    ["busy-cut-probe.txt", "busy"],
    ["busy-empty-probe.txt", "busy"],
    ["busy-missing-lastsnd.txt", "busy"],
    ["busy-new-connection.txt", "busy"],
    ["busy-open-request.txt", "busy"],
    ["busy-queued-bytes.txt", "busy"],
    ["busy-recent-data.txt", "busy"],
    ["busy-recent-log.txt", "busy"],
  ])("classifies %s as %s", (fixture, expected) => {
    const res = spawnSync(
      "bash",
      [script, "--decide", join(fixturesDir, fixture), "30"],
      { encoding: "utf8" }
    );
    expect(res.status).toBe(0);
    expect(res.stdout.split("\n")[0]).toBe(expected);
  });
});

describe("restart-when-idle.sh atomic symlink deploy & rollback", () => {
  it("flips current atomically to staged release, restarts vertex-web, and records DEPLOYED_SHA", () => {
    const h = makeHarness();
    const res = h.run(["--deploy", h.newSha]);
    expect(res.status, res.output).toBe(0);
    expect(res.current).toBe(`releases/${h.next.id}`);
    expect(res.deployedSha).toBe(h.newSha);
    expect(res.output).toContain("protected containers: start times unchanged");
    expect(existsSync(join(h.base, "worker.pause"))).toBe(false);
  });

  it("atomically rolls back to previous release and marks failed release FAILED on unhealthy deploy", () => {
    const h = makeHarness({
      healthSequence: [
        "root=502 dashboard=502  active=failed",
        "root=200 dashboard=307 http://127.0.0.1:3450/sign-in active=active",
      ],
    });
    const res = h.run(["--deploy", h.newSha], {
      VERTEX_RESTART_HEALTH_TIMEOUT: "0",
    });
    expect(res.status, res.output).toBe(5);
    expect(res.current).toBe(`releases/${h.prev.id}`);
    expect(res.deployedSha).toBe(h.oldSha);
    expect(existsSync(join(h.next.dir, "FAILED"))).toBe(true);
    expect(res.alerts).toContain("Atomically rolled back");

    // A second deploy of the same FAILED staged release is refused (exit 3).
    const retry = h.run(["--deploy", h.newSha]);
    expect(retry.status).toBe(3);
    expect(retry.output).toContain("marked FAILED");
  });

  it("refuses self-rollback when current already points to the target release on initial cutover", () => {
    const h = makeHarness({
      healthSequence: ["root=502 dashboard=502  active=failed"],
    });
    // Simulate initial cutover where only one release exists and current already points to it.
    rmSync(h.prev.dir, { force: true, recursive: true });
    rmSync(join(h.webRoot, "current"));
    symlinkSync(`releases/${h.next.id}`, join(h.webRoot, "current"));

    const res = h.run(["--deploy", h.newSha], {
      VERTEX_RESTART_HEALTH_TIMEOUT: "0",
    });
    expect(res.status, res.output).toBe(6);
    expect(res.output).toContain("refusing self-rollback");
  });

  it("restores PREV_TARGET (even when --backup names an older release) and exits 3 when ActiveEnterTimestamp did not change", () => {
    const h = makeHarness({ skipTimestampBump: true });
    const older = mkRelease(h.webRoot, h.oldSha, "20261219T010000Z");
    const res = h.run(["--deploy", h.newSha, "--backup", older.id]);
    expect(res.status, res.output).toBe(3);
    expect(res.current).toBe(`releases/${h.prev.id}`);
    expect(res.output).toContain("ActiveEnterTimestamp did not change");
  });

  it("refuses self-referencing --backup before restarting", () => {
    const h = makeHarness();
    const res = h.run(["--deploy", h.newSha, "--backup", h.next.id]);
    expect(res.status, res.output).toBe(3);
    expect(res.output).toContain("equals the target release");
    expect(res.current).toBe(`releases/${h.prev.id}`);
  });

  // The boundary minutes are in ../market-hours-guard.test.ts; these cases prove the wiring.
  it.each([
    ["2026-12-21 1 0959 EST", true, "data releases"],
    ["2026-12-24 4 1600 EST", true, "early close keeps the earnings block"],
    ["2026-12-09 3 1300 EST", true, "Fed decision day"],
    ["2028-02-01 2 1300 EST", true, "no Fed calendar"],
    ["2026-12-21 1 1200 UTC", true, "unknown time"],
    ["2026-12-21 2 1200 EST", true, "wrong day of the week"],
    ["2026-12-21 1 1000 EST", false, "after the data releases"],
    ["2026-12-21 1 1900 EST", false, "after the earnings reports"],
    ["2026-12-25 5 0830 EST", false, "NYSE holiday"],
  ])("deploy blackout at %s: refused %s (%s)", (nyTime, refused) => {
    const h = makeHarness({ nyTime });
    expect(
      h.run(["--dry-run"]).output.includes("market hours guard would refuse: ")
    ).toBe(refused);
  });

  it("does not restart when a window opens after the first check", () => {
    const h = makeHarness();
    const clock = join(h.base, "clock");
    writeFileSync(
      clock,
      `#!/usr/bin/env bash\nif [ -e "${clock}.used" ]; then echo "2026-12-21 1 0700 EST"; else touch "${clock}.used"; echo "2026-12-21 1 0659 EST"; fi\n`
    );
    chmodSync(clock, 0o755);
    const res = h.run(["--deploy", h.newSha], { VERTEX_DEPLOY_NY_TIME: clock });
    expect(res.status).toBe(14);
    expect(res.output).toContain("data releases");
    expect(res.current).toBe(`releases/${h.prev.id}`);
  });

  it("keeps the blackout on a holiday when the NYSE calendar cannot be read", () => {
    const h = makeHarness({ nyTime: "2026-12-25 5 0830 EST" });
    expect(
      h.run(["--deploy", h.newSha], {
        VERTEX_DEPLOY_NYSE_CALENDAR: join(h.base, "missing.txt"),
      })
    ).toMatchObject({
      output: expect.stringContaining("NYSE calendar error"),
      status: 14,
    });
  });

  it("enforces market hours guard (exit 14), bash version guard (exit 2), version guard (exit 9), migration guard (exit 15), and container guard (exit 7)", () => {
    const market = makeHarness({ nyTime: "2026-12-21 1 0830 EST" });
    expect(market.run(["--deploy", market.newSha]).status).toBe(14);

    const oldBash = makeHarness();
    expect(
      oldBash.run(["--deploy", oldBash.newSha], {
        VERTEX_RESTART_BASH_VERSION: "5.2",
      }).status
    ).toBe(2);

    const older = makeHarness();
    write(join(older.webRoot, "DEPLOYED_SHA"), `${older.newSha}\n`);
    write(join(older.webRoot, ".staged-release"), `${older.prev.id}\n`);
    expect(older.run(["--deploy", older.oldSha]).status).toBe(9);

    const mig = makeHarness({ migrationExit: 3 });
    expect(mig.run(["--deploy", mig.newSha]).status).toBe(15);

    const container = makeHarness({ containerChanged: true });
    expect(container.run(["--deploy", container.newSha]).status).toBe(7);
  });

  it("supports --dry-run without modifying current symlink", () => {
    const h = makeHarness();
    const res = h.run(["--dry-run", "--deploy", h.newSha]);
    expect(res.status, res.output).toBe(0);
    expect(res.current).toBe(`releases/${h.prev.id}`);
    expect(res.output).toContain("dry run: no restart");
  });
});
