import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const scriptPath = fileURLToPath(
  new URL("./backfill-migrations-ledger.sh", import.meta.url)
);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

interface FixtureRepo {
  readonly base: string;
  readonly hash0: string;
  readonly hash1: string;
  readonly repo: string;
  readonly sha: string;
}

function createFixtureRepo(): FixtureRepo {
  const base = mkdtempSync(join(tmpdir(), "vtx-backfill-"));
  temps.push(base);
  const repo = join(base, "repo");
  const migDir = join(repo, "packages/db/migrations");
  const metaDir = join(migDir, "meta");
  const initRes = spawnSync("git", ["init", "-q", repo], { encoding: "utf8" });
  expect(initRes.status).toBe(0);

  const sql0 = "CREATE TABLE alpha (id text PRIMARY KEY);\n";
  const sql1 = "CREATE TABLE beta (id text PRIMARY KEY);\n";
  const hash0 = createHash("sha256").update(sql0).digest("hex");
  const hash1 = createHash("sha256").update(sql1).digest("hex");

  spawnSync("mkdir", ["-p", metaDir]);
  writeFileSync(join(migDir, "0000_alpha.sql"), sql0);
  writeFileSync(join(migDir, "0001_beta.sql"), sql1);
  writeFileSync(
    join(metaDir, "_journal.json"),
    JSON.stringify({
      entries: [
        { idx: 0, tag: "0000_alpha", when: 1_700_000_000_000 },
        { idx: 1, tag: "0001_beta", when: 1_700_000_001_000 },
      ],
    })
  );

  const commit = spawnSync(
    "bash",
    [
      "-c",
      'git -C "$1" add . && git -C "$1" -c user.name=t -c user.email=t@t.test commit -q -m init && git -C "$1" rev-parse HEAD',
      "--",
      repo,
    ],
    { encoding: "utf8" }
  );
  expect(commit.status).toBe(0);
  return { base, hash0, hash1, repo, sha: commit.stdout.trim() };
}

function makeFakeSsh(
  base: string,
  options: {
    readonly firstSnapshot: string;
    readonly secondSnapshot?: string;
    readonly applyExitCode?: number;
  }
) {
  const sshPath = join(base, "fake-ssh");
  const callsLog = join(base, "ssh-calls.log");
  const appliedSql = join(base, "applied.sql");
  const snap1File = join(base, "snap1.txt");
  const snap2File = join(base, "snap2.txt");
  const countFile = join(base, "snap-count.txt");
  writeFileSync(snap1File, options.firstSnapshot);
  writeFileSync(snap2File, options.secondSnapshot ?? options.firstSnapshot);
  writeFileSync(countFile, "0");

  writeFileSync(
    sshPath,
    `#!/usr/bin/env bash
set -euo pipefail
cmd="$*"
printf '%s\\n' "$cmd" >> "${callsLog}"
if [[ "$cmd" == *"--single-transaction"* ]]; then
  cat > "${appliedSql}"
  exit ${options.applyExitCode ?? 0}
fi
cat >/dev/null
n="$(cat "${countFile}")"
n=$((n + 1))
printf '%s' "$n" > "${countFile}"
if [ "$n" -eq 1 ]; then
  cat "${snap1File}"
else
  cat "${snap2File}"
fi
`
  );
  chmodSync(sshPath, 0o755);
  return { appliedSql, callsLog, sshPath };
}

describe("backfill-migrations-ledger.sh", () => {
  it("refuses live runs during weekday market hours before any SSH call", () => {
    const fx = createFixtureRepo();
    const fake = makeFakeSsh(fx.base, {
      firstSnapshot: "@@START\t\t\t\n@@END\t\t\t\n",
    });
    const res = spawnSync("bash", [scriptPath, "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "2 1100 EST",
        VERTEX_MIGRATE_SSH: fake.sshPath,
      },
    });
    expect(res.status).toBe(3);
    expect(res.stdout).toContain("no QuantVPS deploy now; nothing changed");
    expect(existsSync(fake.callsLog)).toBe(false);
  });

  it("supports read-only --dry-run during weekday market hours without writing SQL", () => {
    const fx = createFixtureRepo();
    const partialSnap = [
      "@@START\t\t\t",
      `H\t${fx.hash0}\t\t`,
      "T\talpha\t\t",
      "T\tbeta\t\t",
      "C\talpha\tid\tNO",
      "C\tbeta\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const fake = makeFakeSsh(fx.base, { firstSnapshot: partialSnap });
    const res = spawnSync("bash", [scriptPath, "--dry-run", "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "2 1100 EST",
        VERTEX_MIGRATE_SSH: fake.sshPath,
      },
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("dry-run: market hours guard would refuse");
    expect(res.stdout).toContain("would backfill 1 missing");
    expect(res.stdout).toContain(fx.hash1);
    expect(existsSync(fake.appliedSql)).toBe(false);
  });

  it("backfills missing ledger rows in one transaction and verifies post-apply completeness", () => {
    const fx = createFixtureRepo();
    const partialSnap = [
      "@@START\t\t\t",
      `H\t${fx.hash0}\t\t`,
      "T\talpha\t\t",
      "T\tbeta\t\t",
      "C\talpha\tid\tNO",
      "C\tbeta\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const completeSnap = [
      "@@START\t\t\t",
      `H\t${fx.hash0}\t\t`,
      `H\t${fx.hash1}\t\t`,
      "T\talpha\t\t",
      "T\tbeta\t\t",
      "C\talpha\tid\tNO",
      "C\tbeta\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const fake = makeFakeSsh(fx.base, {
      firstSnapshot: partialSnap,
      secondSnapshot: completeSnap,
    });
    const res = spawnSync("bash", [scriptPath, "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "6 1200 EST",
        VERTEX_MIGRATE_SSH: fake.sshPath,
      },
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      "backfilled 1 drizzle.__drizzle_migrations row(s)"
    );
    expect(res.stdout).toContain("2 in drizzle ledger");
    const sqlSent = readFileSync(fake.appliedSql, "utf8");
    expect(sqlSent).toContain(`SELECT '${fx.hash1}', 1700000001000`);
    expect(sqlSent).not.toContain(fx.hash0);
    const sshCalls = readFileSync(fake.callsLog, "utf8");
    expect(sshCalls).toContain("vertex-postgres");
    expect(sshCalls).not.toContain("ibkr-nautilus-exec-node-postgres-1");
  });

  it("exits 0 as a no-op without calling psql apply when ledger is already complete", () => {
    const fx = createFixtureRepo();
    const completeSnap = [
      "@@START\t\t\t",
      `H\t${fx.hash0}\t\t`,
      `H\t${fx.hash1}\t\t`,
      "T\talpha\t\t",
      "T\tbeta\t\t",
      "C\talpha\tid\tNO",
      "C\tbeta\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const fake = makeFakeSsh(fx.base, { firstSnapshot: completeSnap });
    const res = spawnSync("bash", [scriptPath, "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "6 1200 EST",
        VERTEX_MIGRATE_SSH: fake.sshPath,
      },
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("ledger already complete");
    expect(existsSync(fake.appliedSql)).toBe(false);
  });

  it("fails closed with exit 4 when a migration is structurally unapplied", () => {
    const fx = createFixtureRepo();
    const missingBetaSnap = [
      "@@START\t\t\t",
      "T\talpha\t\t",
      "C\talpha\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const fake = makeFakeSsh(fx.base, { firstSnapshot: missingBetaSnap });
    const res = spawnSync("bash", [scriptPath, "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "6 1200 EST",
        VERTEX_MIGRATE_SSH: fake.sshPath,
      },
    });
    expect(res.status).toBe(4);
    expect(res.stderr).toContain("preflight refused");
    expect(res.stderr).toContain("0001_beta");
    expect(existsSync(fake.appliedSql)).toBe(false);
  });

  it("exits 6 when post-backfill verification still sees unrecorded hashes", () => {
    const fx = createFixtureRepo();
    const partialSnap = [
      "@@START\t\t\t",
      `H\t${fx.hash0}\t\t`,
      "T\talpha\t\t",
      "T\tbeta\t\t",
      "C\talpha\tid\tNO",
      "C\tbeta\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const fake = makeFakeSsh(fx.base, {
      firstSnapshot: partialSnap,
      secondSnapshot: partialSnap,
    });
    const res = spawnSync("bash", [scriptPath, "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "6 1200 EST",
        VERTEX_MIGRATE_SSH: fake.sshPath,
      },
    });
    expect(res.status).toBe(6);
    expect(res.stderr).toContain("unrecorded hashes remaining");
  });

  it("keeps SSH and checker stderr warnings out of snapshot and backfill SQL stdout", () => {
    const fx = createFixtureRepo();
    const completeSnap = [
      "@@START\t\t\t",
      `H\t${fx.hash0}\t\t`,
      `H\t${fx.hash1}\t\t`,
      "T\talpha\t\t",
      "T\tbeta\t\t",
      "C\talpha\tid\tNO",
      "C\tbeta\tid\tNO",
      "@@END\t\t\t",
    ].join("\n");
    const noisySsh = join(fx.base, "noisy-ssh");
    const snapFile = join(fx.base, "noisy-snap.txt");
    writeFileSync(snapFile, completeSnap);
    writeFileSync(
      noisySsh,
      `#!/usr/bin/env bash
set -euo pipefail
echo "Warning: SSH banner noise on stderr" >&2
cat >/dev/null
cat "${snapFile}"
`
    );
    chmodSync(noisySsh, 0o755);

    const noisyChecker = join(fx.base, "noisy-checker");
    const realChecker = fileURLToPath(
      new URL("../../../scripts/db-migrations-check.ts", import.meta.url)
    );
    writeFileSync(
      noisyChecker,
      `#!/usr/bin/env bash
set -euo pipefail
echo "ExperimentalWarning: Type Stripping is an experimental feature" >&2
exec bun "${realChecker}" "$@"
`
    );
    chmodSync(noisyChecker, 0o755);

    const res = spawnSync("bash", [scriptPath, "--sha", fx.sha], {
      encoding: "utf8",
      env: {
        ...process.env,
        VERTEX_DEPLOY_GIT_DIR: fx.repo,
        VERTEX_DEPLOY_NY_TIME: "6 1200 EST",
        VERTEX_MIGRATE_SSH: noisySsh,
        VERTEX_MIGRATIONS_CHECKER: noisyChecker,
      },
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("ledger already complete");
  });

  it("rejects unknown arguments and empty --sha with exit 2", () => {
    for (const args of [["--bogus"], ["--sha"], ["--sha", ""]]) {
      const res = spawnSync("bash", [scriptPath, ...args], {
        encoding: "utf8",
      });
      expect(res.status).toBe(2);
      expect(res.stderr).toContain("usage:");
    }
  });
});
