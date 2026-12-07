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
const me = userInfo().username;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { force: true, recursive: true });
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
  passwd?: string;
  verifyExit?: number;
  stateMode?: number;
  dropIn?: boolean;
}

// A fake QuantVPS root. Both owner checks use the test user, because the test cannot chown.
interface FakeHost {
  base: string;
  root: string;
  calls: string;
}

const fakeHost = (options: HostOptions = {}): FakeHost => {
  const base = mkdtempSync(join(tmpdir(), "vertex-web-unit-install-"));
  temps.push(base);
  const root = join(base, "root");
  const app = join(root, "opt/vertex-web/app");
  mkdirSync(join(root, "opt/vertex-web/bin"), { recursive: true });
  executable(join(root, "opt/vertex-web/bin/node"), 'echo "v24.0.0"');
  chmodSync(join(root, "opt/vertex-web"), 0o755);
  file(join(app, "apps/web/dist/server/wrangler.json"), "{}", 0o644);
  file(join(app, "infra/quant-vps/web/run-preview.mjs"), "", 0o644);
  mkdirSync(join(app, "apps/web/.wrangler/state"), { recursive: true });
  chmodSync(join(app, "apps/web/.wrangler/state"), 0o700);
  file(join(app, "private/basic-app-named/.prod.vars"), "APP_ENV=x\n", 0o600);
  chmodSync(join(app, "private/basic-app-named"), options.stateMode ?? 0o700);
  chmodSync(app, 0o755);
  file(join(root, "etc/systemd/system/vertex-web.service"), OLD_UNIT, 0o644);
  if (options.dropIn)
    mkdirSync(join(root, "etc/systemd/system/vertex-web.service.d"));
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
  return { base, root, calls };
};

const run = (args: string[], host: FakeHost) => {
  const result = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      VERTEX_WEB_UNIT_ALLOW_DIRTY: "1",
      VERTEX_WEB_UNIT_SSH: join(host.base, "ssh"),
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
    calls: existsSync(host.calls) ? readFileSync(host.calls, "utf8") : "",
    unit: readFileSync(
      join(host.root, "etc/systemd/system/vertex-web.service"),
      "utf8"
    ),
  };
};

describe("install-web-unit.sh", () => {
  it("--check verifies the prerequisites and the committed unit, and changes nothing", () => {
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

  it("backs up the installed unit, installs the committed one and reloads without a restart", () => {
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
    expect(result.output).toContain(
      "not restarted: run infra/quant-vps/web/restart-when-idle.sh"
    );
    const backups = readdirSync(join(host.root, "var/lib/vertex-web"));
    expect(backups).toHaveLength(1);
    const [backup] = backups;
    expect(backup).toMatch(/^unit-backup-\d{8}T\d{6}Z$/u);
    expect(
      readFileSync(
        join(
          host.root,
          "var/lib/vertex-web",
          String(backup),
          "vertex-web.service"
        ),
        "utf8"
      )
    ).toBe(OLD_UNIT);
    expect(statSync(join(host.root, "var/lib/vertex-web")).mode % 0o1000).toBe(
      0o700
    );

    const timestamp = String(backup).replace("unit-backup-", "");
    const rollback = run(["--rollback", timestamp], host);
    expect(rollback.status, rollback.output).toBe(0);
    expect(rollback.unit).toBe(OLD_UNIT);
    expect(rollback.output).toContain(
      `restored the unit of unit-backup-${timestamp}`
    );
    expect(rollback.calls.endsWith("systemctl daemon-reload\n")).toBe(true);
  });

  it("refuses a rollback to a missing backup", () => {
    const host = fakeHost();
    const result = run(["--rollback", "20261130T010203Z"], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain("no saved unit");
    expect(result.unit).toBe(OLD_UNIT);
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
  ] as const)("refuses %j and changes nothing", (options, message) => {
    const host = fakeHost(options);
    const result = run([], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain(message);
    expect(result.output).toContain("NOT INSTALLED");
    expect(result.unit).toBe(OLD_UNIT);
    expect(result.calls).not.toContain("daemon-reload");
    expect(existsSync(join(host.root, "var/lib/vertex-web"))).toBe(false);
  });

  it("refuses a private folder that the service user cannot search", () => {
    const host = fakeHost();
    chmodSync(join(host.root, "opt/vertex-web/app/private"), 0o700);
    const result = run(["--check"], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain("searchable by the service user");
  });

  it("refuses a build output folder that others can write", () => {
    const host = fakeHost();
    chmodSync(
      join(host.root, "opt/vertex-web/app/apps/web/dist/server"),
      0o777
    );
    const result = run(["--check"], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain(
      "apps/web/dist/server must be a directory owned by"
    );
  });

  it("refuses an app tree or node binary that others can write", () => {
    const host = fakeHost();
    chmodSync(join(host.root, "opt/vertex-web/app"), 0o777);
    chmodSync(join(host.root, "opt/vertex-web/bin/node"), 0o777);
    const result = run(["--check"], host);
    expect(result.status).toBe(3);
    expect(result.output).toContain("opt/vertex-web/app must be a directory");
    expect(result.output).toContain(
      "opt/vertex-web/bin/node must be an executable"
    );
  });

  it("exits 4 when the daemon-reload fails after the install", () => {
    const host = fakeHost();
    executable(join(host.base, "systemctl"), "exit 1");
    const result = run([], host);
    expect(result.status).toBe(4);
    expect(result.unit).toBe(committedUnit);
  });

  it("refuses a unit file that differs from HEAD unless the test override is set", () => {
    const host = fakeHost();
    const repo = join(host.base, "repo");
    mkdirSync(repo);
    for (const name of ["install-web-unit.sh", "vertex-web.service"])
      writeFileSync(join(repo, name), readFileSync(join(script, "..", name)));
    const git = (...args: string[]) =>
      spawnSync("git", ["-C", repo, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.test",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.test",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "unit");
    writeFileSync(
      join(repo, "vertex-web.service"),
      `${committedUnit}# local edit\n`
    );
    const result = spawnSync("bash", [join(repo, "install-web-unit.sh")], {
      encoding: "utf8",
      env: { ...process.env, VERTEX_WEB_UNIT_SSH: join(host.base, "ssh") },
    });
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("differs from HEAD");
    expect(existsSync(host.calls)).toBe(false);
    const allowed = spawnSync(
      "bash",
      [join(repo, "install-web-unit.sh"), "--check"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          VERTEX_WEB_UNIT_ALLOW_DIRTY: "1",
          VERTEX_WEB_UNIT_SSH: join(host.base, "ssh"),
        },
      }
    );
    expect(allowed.status, allowed.stdout).toBe(0);
    expect(allowed.stderr).toContain("WARNING: VERTEX_WEB_UNIT_ALLOW_DIRTY=1");
  });

  it.each([
    [["--check", "extra"]],
    [["--rollback"]],
    [["--rollback", "yesterday"]],
    [["--deploy"]],
  ])("prints usage for %j", (args) => {
    const host = fakeHost();
    const result = run(args, host);
    expect(result.status).toBe(2);
    expect(result.output).toContain("install-web-unit.sh --check");
  });
});
