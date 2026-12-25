import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./install-web-unit.sh", import.meta.url));
const committedUnit = readFileSync(
  new URL("./vertex-web.service", import.meta.url),
  "utf8"
);
const OLD_UNIT = "[Service]\nUser=root\n";
const RELEASE_ID = `${"a".repeat(40)}-20261221T210000Z`;
const me = userInfo().username;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const executable = (path: string, body: string): void => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
};

const file = (path: string, text: string, mode: number): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};

interface HostOptions {
  currentTarget?: string | null;
  dropIn?: boolean;
  passwd?: string;
  stateMode?: number;
  verifyExit?: number;
}

interface FakeHost {
  base: string;
  calls: string;
  releaseDir: string;
  root: string;
}

const fakeHost = (options: HostOptions = {}): FakeHost => {
  const base = mkdtempSync(join(tmpdir(), "vertex-web-unit-install-"));
  temps.push(base);
  const root = join(base, "root");
  const opt = join(root, "opt/vertex-web");
  const shared = join(opt, "shared");
  const releases = join(opt, "releases");
  const releaseDir = join(releases, RELEASE_ID);

  mkdirSync(join(opt, "bin"), { recursive: true });
  executable(join(opt, "bin/node"), 'echo "v24.21.0"');
  chmodSync(opt, 0o755);

  mkdirSync(join(shared, "private/basic-app-named"), { recursive: true });
  chmodSync(shared, 0o755);
  chmodSync(join(shared, "private"), 0o711);
  file(
    join(shared, "private/basic-app-named/.prod.vars"),
    "APP_ENV=x\n",
    0o600
  );
  chmodSync(
    join(shared, "private/basic-app-named"),
    options.stateMode ?? 0o700
  );

  mkdirSync(releases, { recursive: true });
  chmodSync(releases, 0o755);
  mkdirSync(join(releaseDir, "apps/web/dist/client"), { recursive: true });
  mkdirSync(join(releaseDir, "node_modules/vinext"), { recursive: true });
  mkdirSync(join(releaseDir, "node_modules/pg"), { recursive: true });
  file(join(releaseDir, "RELEASE_SHA"), `${"a".repeat(40)}\n`, 0o644);
  file(join(releaseDir, "apps/web/dist/server/index.js"), "", 0o644);
  file(join(releaseDir, "infra/quant-vps/web/run-server.mjs"), "", 0o644);
  chmodSync(releaseDir, 0o755);

  if (options.currentTarget !== null) {
    symlinkSync(
      options.currentTarget ?? `releases/${RELEASE_ID}`,
      join(opt, "current")
    );
  }

  file(join(root, "etc/systemd/system/vertex-web.service"), OLD_UNIT, 0o644);
  if (options.dropIn) {
    mkdirSync(join(root, "etc/systemd/system/vertex-web.service.d"));
  }
  const calls = join(base, "calls.log");
  executable(join(base, "systemctl"), `echo "systemctl $*" >> "${calls}"`);
  executable(
    join(base, "systemd-analyze"),
    `echo "systemd-analyze $1" >> "${calls}"; exit ${options.verifyExit ?? 0}`
  );
  executable(
    join(base, "getent"),
    `echo '${options.passwd ?? "vertex-web:x:996:996::/opt/vertex-web:/usr/sbin/nologin"}'`
  );
  executable(
    join(base, "ssh"),
    [
      `export VERTEX_INSTALL_ROOT="${root}" VERTEX_SYSTEMCTL="${base}/systemctl"`,
      `export VERTEX_SYSTEMD_ANALYZE="${base}/systemd-analyze" VERTEX_GETENT="${base}/getent"`,
      `export VERTEX_ROOT_OWNER="${me}" VERTEX_WEB_OWNER="${me}"`,
      'exec bash -c "$*"',
    ].join("\n")
  );
  return { base, calls, releaseDir, root };
};

const run = (args: string[], host: FakeHost, nyTime = "6 1200 EST") => {
  const result = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      VERTEX_DEPLOY_NY_TIME: nyTime,
      VERTEX_WEB_UNIT_ALLOW_DIRTY: "1",
      VERTEX_WEB_UNIT_SSH: join(host.base, "ssh"),
    },
  });
  return {
    calls: existsSync(host.calls) ? readFileSync(host.calls, "utf8") : "",
    output: `${result.stdout}\n${result.stderr}`,
    status: result.status,
    unit: readFileSync(
      join(host.root, "etc/systemd/system/vertex-web.service"),
      "utf8"
    ),
  };
};

describe("install-web-unit.sh", () => {
  it("--check verifies prerequisites and the committed unit without changing anything", () => {
    const host = fakeHost();
    const result = run(["--check"], host);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      "check: all prerequisites pass (nothing changed)"
    );
    expect(result.output).toContain("+User=vertex-web");
    expect(result.unit).toBe(OLD_UNIT);
    expect(result.calls).toBe("systemd-analyze verify\n");
  });

  it("backs up the installed unit, installs the committed one, reloads, and supports rollback", () => {
    const host = fakeHost();
    const result = run([], host);
    expect(result.status, result.output).toBe(0);
    expect(result.unit).toBe(committedUnit);
    expect(
      statSync(join(host.root, "etc/systemd/system/vertex-web.service")).mode %
        0o1000
    ).toBe(0o644);
    expect(result.calls).toBe(
      "systemd-analyze verify\nsystemctl daemon-reload\n"
    );
    const backups = readdirSync(join(host.root, "var/lib/vertex-web"));
    expect(backups).toHaveLength(1);
    const [backup] = backups;
    const timestamp = String(backup).replace("unit-backup-", "");
    // A rollback also runs during the deploy blackout.
    const rollback = run(["--rollback", timestamp], host, "2 0830 EST");
    expect(rollback.status, rollback.output).toBe(0);
    expect(rollback.unit).toBe(OLD_UNIT);
  });

  it("refuses an install during the deploy blackout, and still runs --check", () => {
    const host = fakeHost();
    const blocked = run([], host, "2 0830 EST");
    expect(blocked.status).toBe(3);
    expect(blocked.output).toContain("deploy blackout (");
    expect(blocked.calls).toBe("");
    expect(run(["--check"], host, "2 0830 EST").status).toBe(0);
  });

  it("refuses rollback to a missing backup", () => {
    const host = fakeHost();
    const result = run(["--rollback", "20261130T010203Z"], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain("no saved unit");
  });

  it.each([
    [{ passwd: "" }, "user vertex-web does not exist"],
    [
      { passwd: "vertex-web:x:1001:1001::/home/v:/usr/sbin/nologin" },
      "must be a system account (UID 1-999), not UID 1001",
    ],
    [
      { passwd: "vertex-web:x:0:0::/root:/usr/sbin/nologin" },
      "must be a system account",
    ],
    [
      { passwd: "vertex-web:x:996:996::/opt/vertex-web:/bin/bash" },
      "must have a nologin shell, not /bin/bash",
    ],
    [{ stateMode: 0o750 }, "must be owned by"],
    [{ dropIn: true }, "a drop-in would change the installed unit"],
    [{ verifyExit: 1 }, "systemd-analyze verify failed"],
    [{ currentTarget: null }, "must be a symlink pointing inside"],
    [
      { currentTarget: "shared" },
      "must resolve to a release directory strictly inside",
    ],
  ] as const)("refuses %j and changes nothing", (options, message) => {
    const host = fakeHost(options);
    const result = run([], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain(message);
    expect(result.output).toContain("NOT INSTALLED");
    expect(result.unit).toBe(OLD_UNIT);
    expect(result.calls).not.toContain("daemon-reload");
  });

  it("refuses unsearchable shared/private and world-writable release dirs or node binary", () => {
    const host = fakeHost();
    chmodSync(join(host.root, "opt/vertex-web/shared/private"), 0o700);
    chmodSync(join(host.releaseDir, "apps/web/dist/server"), 0o777);
    chmodSync(join(host.root, "opt/vertex-web/bin/node"), 0o777);
    const result = run(["--check"], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain("searchable by the service user");
    expect(result.output).toContain("apps/web/dist/server must be a directory");
    expect(result.output).toContain(
      "opt/vertex-web/bin/node must be an executable"
    );
  });
});
