import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "install.sh");
const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { force: true, recursive: true });
  }
});

interface FakeHost {
  base: string;
  calls: string;
  root: string;
}

const fakeHost = (
  options: { envFile?: boolean; node?: boolean } = {}
): FakeHost => {
  const base = mkdtempSync(join(tmpdir(), "collector-worker-install-"));
  temps.push(base);
  const root = join(base, "root");
  const calls = join(base, "systemctl.log");
  mkdirSync(join(root, "opt/vertex-autopilot/bin"), { recursive: true });
  if (options.node !== false) {
    writeFileSync(
      join(root, "opt/vertex-autopilot/bin/node"),
      `#!/usr/bin/env bash\nexec "${process.execPath}" "$@"\n`
    );
    chmodSync(join(root, "opt/vertex-autopilot/bin/node"), 0o755);
  }
  if (options.envFile !== false) {
    mkdirSync(join(root, "etc/vertex-collector-worker"), { recursive: true });
    writeFileSync(
      join(root, "etc/vertex-collector-worker/worker.env"),
      "DATABASE_URL=postgres://localhost/test\n"
    );
  }
  writeFileSync(
    join(base, "systemctl"),
    `#!/usr/bin/env bash\necho "$*" >> "${calls}"\nexit 0\n`
  );
  chmodSync(join(base, "systemctl"), 0o755);
  writeFileSync(join(base, "ssh"), `#!/usr/bin/env bash\nexec bash -c "$1"\n`);
  chmodSync(join(base, "ssh"), 0o755);
  return { base, calls, root };
};

const install = (
  host: FakeHost,
  nyTime = "6 1200 EST",
  path = process.env["PATH"]
) =>
  spawnSync("bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: path,
      VERTEX_COLLECTOR_ALLOW_DIRTY: "1",
      VERTEX_COLLECTOR_SSH: join(host.base, "ssh"),
      VERTEX_DEPLOY_NY_TIME: nyTime,
      VERTEX_INSTALL_ROOT: host.root,
      VERTEX_SYSTEMCTL: join(host.base, "systemctl"),
    },
  });

describe("infra/collector-worker/quant-vps/install.sh", () => {
  it("refuses when a window opens during the build", {
    timeout: 60_000,
  }, () => {
    const host = fakeHost();
    const used = join(host.base, "clock-used");
    writeFileSync(
      join(host.base, "date"),
      `#!/usr/bin/env bash
if [[ "$*" == *%u* ]]; then
  if [ -e "${used}" ]; then echo "2026-12-01 2 0700 EST"; else touch "${used}"; echo "2026-12-01 2 0659 EST"; fi
else exec /usr/bin/date "$@"; fi
`
    );
    chmodSync(join(host.base, "date"), 0o755);
    const blocked = install(host, "", `${host.base}:${process.env["PATH"]}`);
    expect(existsSync(used)).toBe(true);
    expect(blocked.status, blocked.stderr).toBe(3);
    expect(blocked.stdout).toContain("data releases");
    expect(existsSync(host.calls)).toBe(false);
  });

  it("refuses during the deploy blackout before calling ssh", () => {
    const host = fakeHost();
    const blocked = install(host, "2 0830 EST");
    expect(blocked.status).toBe(3);
    expect(blocked.stdout).toContain("deploy blackout (");
    expect(existsSync(host.calls)).toBe(false);
  });

  it("builds a Node-parseable bundle, installs unit/bundle, and keeps *.prev on update", {
    timeout: 60_000,
  }, () => {
    const host = fakeHost();
    const first = install(host);
    expect(first.status).toBe(0);
    const app = join(host.root, "opt/vertex-collector-worker");
    expect(existsSync(join(app, "vertex-collector-worker.mjs"))).toBe(true);
    expect(existsSync(join(app, "SOURCE_SHA"))).toBe(true);
    expect(
      existsSync(
        join(host.root, "etc/systemd/system/vertex-collector-worker.service")
      )
    ).toBe(true);
    expect(existsSync(join(app, "vertex-collector-worker.mjs.prev"))).toBe(
      false
    );
    const systemctlCalls = readFileSync(host.calls, "utf8");
    expect(systemctlCalls).toContain("enable vertex-collector-worker.service");
    expect(systemctlCalls).toContain("restart vertex-collector-worker.service");

    // Identical reinstall keeps no *.prev; changed bundle backs up *.prev
    expect(install(host).status).toBe(0);
    expect(existsSync(join(app, "vertex-collector-worker.mjs.prev"))).toBe(
      false
    );
    writeFileSync(join(app, "vertex-collector-worker.mjs"), "// older\n");
    writeFileSync(join(app, "SOURCE_SHA"), "older\n");
    expect(install(host).status).toBe(0);
    expect(
      readFileSync(join(app, "vertex-collector-worker.mjs.prev"), "utf8")
    ).toBe("// older\n");
    expect(readFileSync(join(app, "SOURCE_SHA.prev"), "utf8")).toBe("older\n");
  });

  it("refuses missing Node or missing worker.env before modifying host", {
    timeout: 60_000,
  }, () => {
    const noNode = fakeHost({ node: false });
    const res1 = install(noNode);
    expect(res1.status).toBe(1);
    expect(res1.stderr).toContain("install the Autopilot tick first");

    const noEnv = fakeHost({ envFile: false });
    const res2 = install(noEnv);
    expect(res2.status).toBe(1);
    expect(res2.stderr).toContain("/etc/vertex-collector-worker/worker.env");
  });

  it("builds standalone output with --build-only and rejects unknown flags", {
    timeout: 60_000,
  }, () => {
    const base = mkdtempSync(join(tmpdir(), "collector-worker-build-"));
    temps.push(base);
    const res = spawnSync("bash", [script, "--build-only", "out"], {
      cwd: base,
      encoding: "utf8",
      env: { ...process.env, VERTEX_COLLECTOR_ALLOW_DIRTY: "1" },
    });
    expect(res.status).toBe(0);
    for (const file of [
      "vertex-collector-worker.mjs",
      "SOURCE_SHA",
      "vertex-collector-worker.service",
      "remote-install.sh",
    ]) {
      expect(existsSync(join(base, "out", file))).toBe(true);
    }
    // Verify bundled worker parses and executes --bad cleanly under Node (pg-native externalized)
    const run = spawnSync(
      process.execPath,
      [join(base, "out/vertex-collector-worker.mjs"), "--bogus"],
      { encoding: "utf8" }
    );
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("unknown argument");

    const bad = spawnSync("bash", [script, "--bogus"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
  });
});
