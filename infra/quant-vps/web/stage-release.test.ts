import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./stage-release.sh", import.meta.url));
const realRunner = readFileSync(
  new URL("./run-server.mjs", import.meta.url),
  "utf8"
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

interface Fixture {
  base: string;
  lock: string;
  pnpm: string;
  repo: string;
  sha: string;
  ssh: string;
  target: string;
}

const makeFixture = (options: { smokeFail?: boolean } = {}): Fixture => {
  const base = mkdtempSync(join(tmpdir(), "vertex-stage-release-"));
  temps.push(base);
  const repo = join(base, "repo");
  const target = join(base, "target");
  mkdirSync(join(target, "releases"), { recursive: true });
  mkdirSync(join(target, "bin"), { recursive: true });
  symlinkSync(process.execPath, join(target, "bin/node"));

  write(join(repo, "infra/quant-vps/web/run-server.mjs"), realRunner);
  write(join(repo, "node_modules/.modules.yaml"), "storeDir: /tmp\n");
  write(
    join(repo, "apps/web/node_modules/vinext/package.json"),
    '{"name":"vinext","version":"1.4.0"}'
  );
  write(
    join(repo, "apps/web/node_modules/vinext/dist/server/prod-server.js"),
    "export function startProdServer() {}\n"
  );
  write(
    join(repo, "apps/web/node_modules/react/package.json"),
    '{"name":"react","version":"19.0.0"}'
  );
  write(
    join(repo, "packages/db/node_modules/pg/package.json"),
    '{"name":"pg","version":"8.23.1","main":"index.js","dependencies":{"pg-pool":"3.14.0"}}'
  );
  write(
    join(repo, "packages/db/node_modules/pg/index.js"),
    "module.exports = { Pool: function Pool() {}, Client: function Client() {} };\n"
  );
  write(
    join(repo, "packages/db/node_modules/pg/node_modules/pg-pool/package.json"),
    '{"name":"pg-pool","version":"3.14.0"}'
  );

  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["config", "user.email", "test@example.test"], {
    cwd: repo,
  });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
  execFileSync("git", ["add", "infra/quant-vps/web/run-server.mjs"], {
    cwd: repo,
  });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();

  write(
    join(repo, "apps/web/dist/server/index.js"),
    options.smokeFail
      ? "throw new Error('broken-bundle');\n"
      : 'import * as cw from "cloudflare:workers"; export default { fetch() { return cw.env; } };\n'
  );
  write(join(repo, "apps/web/dist/server/.dev.vars"), "SECRET=never-copy\n");
  write(join(repo, "apps/web/dist/client/app.js"), "console.log(1);\n");
  write(join(repo, "apps/web/dist/DEPLOYED_SHA"), `${sha}\n`);

  const ssh = join(base, "fake-ssh.sh");
  write(ssh, '#!/usr/bin/env bash\nexec bash -c "$1"\n', 0o755);
  const pnpm = join(base, "fake-pnpm.sh");
  write(pnpm, "#!/usr/bin/env bash\nexit 0\n", 0o755);

  return {
    base,
    lock: join(base, "restart.lock"),
    pnpm,
    repo,
    sha,
    ssh,
    target,
  };
};

const run = (
  fix: Fixture,
  env: Record<string, string> = {},
  args: string[] = []
) => {
  const result = spawnSync("bash", [script, ...args], {
    cwd: fix.repo,
    encoding: "utf8",
    env: {
      ...process.env,
      VERTEX_RELEASE_MIN_FREE_KB: "1024",
      VERTEX_RELEASE_PNPM: fix.pnpm,
      VERTEX_RELEASE_RSYNC_TARGET: fix.target,
      VERTEX_RESTART_LOCK: fix.lock,
      VERTEX_WEB_ROOT: fix.target,
      VERTEX_WEB_SSH: fix.ssh,
      ...env,
    },
  });
  return {
    output: `${result.stdout}\n${result.stderr}`,
    status: result.status,
  };
};

describe("stage-release.sh", () => {
  it("stages an immutable release with minimal node_modules, smoke-checks it, and excludes .dev.vars", () => {
    const fix = makeFixture();
    const res = run(fix);
    expect(res.status, res.output).toBe(0);
    expect(res.output).toContain("smoke check: smoke-ok");

    const stagedId = readFileSync(
      join(fix.target, ".staged-release"),
      "utf8"
    ).trim();
    expect(stagedId).toMatch(new RegExp(`^${fix.sha}-\\d{8}T\\d{6}Z$`, "u"));
    const relDir = join(fix.target, "releases", stagedId);
    expect(readFileSync(join(relDir, "RELEASE_SHA"), "utf8").trim()).toBe(
      fix.sha
    );
    expect(existsSync(join(relDir, "apps/web/dist/server/index.js"))).toBe(
      true
    );
    expect(existsSync(join(relDir, "apps/web/dist/server/.dev.vars"))).toBe(
      false
    );
    expect(existsSync(join(relDir, "infra/quant-vps/web/run-server.mjs"))).toBe(
      true
    );
    expect(
      existsSync(join(relDir, "node_modules/vinext/dist/server/prod-server.js"))
    ).toBe(true);
    expect(existsSync(join(relDir, "node_modules/pg/index.js"))).toBe(true);
    expect(existsSync(join(relDir, "node_modules/pg-pool/package.json"))).toBe(
      true
    );
    expect(existsSync(join(relDir, "node_modules/react/package.json"))).toBe(
      true
    );
  });

  it("cleans up .staging and returns exit 4 when remote Node smoke check fails", () => {
    const fix = makeFixture({ smokeFail: true });
    const res = run(fix);
    expect(res.status).toBe(4);
    expect(res.output).toContain("remote Node smoke check failed");
    expect(existsSync(join(fix.target, ".staged-release"))).toBe(false);
  });

  it("refuses extra arguments, dirty worktree, mismatched DEPLOYED_SHA, and low disk space", () => {
    const fix = makeFixture();
    expect(run(fix, {}, ["--extra"]).status).toBe(2);

    const lowDisk = run(fix, { VERTEX_RELEASE_MIN_FREE_KB: "999999999999" });
    expect(lowDisk.status).toBe(3);
    expect(lowDisk.output).toContain("prune-releases.sh --apply");

    write(join(fix.repo, "apps/web/dist/DEPLOYED_SHA"), `${"0".repeat(40)}\n`);
    expect(run(fix).status).toBe(3);

    write(join(fix.repo, "apps/web/dist/DEPLOYED_SHA"), `${fix.sha}\n`);
    write(join(fix.repo, "infra/quant-vps/web/run-server.mjs"), "// dirty\n");
    expect(run(fix).status).toBe(3);
  });
});
