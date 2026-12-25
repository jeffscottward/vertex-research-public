import { spawnSync } from "node:child_process";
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

const script = fileURLToPath(new URL("./prune-releases.sh", import.meta.url));
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const mkRelease = (
  root: string,
  hex: string,
  ts: string,
  options: { failed?: boolean; staging?: boolean } = {}
) => {
  const id = `${hex.repeat(40)}-${ts}${options.staging ? ".staging" : ""}`;
  const dir = join(root, "releases", id);
  mkdirSync(dir, { recursive: true });
  if (!options.staging) {
    writeFileSync(join(dir, "RELEASE_SHA"), `${hex.repeat(40)}\n`);
  }
  if (options.failed) {
    writeFileSync(join(dir, "FAILED"), "1\n");
  }
  return { dir, id };
};

const setup = () => {
  const base = mkdtempSync(join(tmpdir(), "vertex-prune-releases-"));
  temps.push(base);
  const root = join(base, "opt");
  const fakeProc = join(base, "proc");
  mkdirSync(join(root, "releases"), { recursive: true });
  mkdirSync(fakeProc, { recursive: true });
  const ssh = join(base, "ssh.sh");
  writeFileSync(ssh, '#!/usr/bin/env bash\nexec bash -c "$1"\n');
  chmodSync(ssh, 0o755);
  return { base, fakeProc, lock: join(base, "restart.lock"), root, ssh };
};

const run = (
  ctx: ReturnType<typeof setup>,
  args: string[] = [],
  env: Record<string, string> = {}
) => {
  const res = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      VERTEX_PRUNE_NY_TIME: "6 2100 EST",
      VERTEX_PRUNE_PROC_DIR: ctx.fakeProc,
      VERTEX_PRUNE_UTC_TIME: "0400",
      VERTEX_RESTART_LOCK: ctx.lock,
      VERTEX_WEB_ROOT: ctx.root,
      VERTEX_WEB_SSH: ctx.ssh,
      ...env,
    },
  });
  return { output: `${res.stdout}\n${res.stderr}`, status: res.status };
};

describe("prune-releases.sh", () => {
  it("previews and applies retention keeping 5 healthy, 2 failed, current, staged, and *.staging", () => {
    const ctx = setup();
    const h1 = mkRelease(ctx.root, "1", "20261201T010000Z");
    const h2 = mkRelease(ctx.root, "2", "20261202T010000Z");
    const h3 = mkRelease(ctx.root, "3", "20261203T010000Z");
    const h4 = mkRelease(ctx.root, "4", "20261204T010000Z");
    const h5 = mkRelease(ctx.root, "5", "20261205T010000Z");
    const h6 = mkRelease(ctx.root, "6", "20261206T010000Z");
    const h7 = mkRelease(ctx.root, "7", "20261207T010000Z");
    const f1 = mkRelease(ctx.root, "a", "20261201T020000Z", { failed: true });
    const f2 = mkRelease(ctx.root, "b", "20261202T020000Z", { failed: true });
    const f3 = mkRelease(ctx.root, "c", "20261203T020000Z", { failed: true });
    const stg = mkRelease(ctx.root, "d", "20261208T010000Z", { staging: true });

    // Point current to the oldest healthy release h1 to prove active protection!
    symlinkSync(`releases/${h1.id}`, join(ctx.root, "current"));

    const preview = run(ctx);
    expect(preview.status, preview.output).toBe(0);
    expect(preview.output).toContain(`keep healthy ${h1.id} (in use)`);
    expect(preview.output).toContain(`delete healthy ${h2.id}`);
    expect(preview.output).toContain(`keep healthy ${h3.id}`);
    expect(preview.output).toContain(`delete failed ${f1.id}`);
    expect(preview.output).toContain(`skip ${stg.id} (staging)`);

    const auditLog = join(ctx.base, "prune.log");
    const apply = run(ctx, ["--apply"], { VERTEX_PRUNE_LOG: auditLog });
    expect(apply.status, apply.output).toBe(0);
    expect(existsSync(h1.dir)).toBe(true);
    expect(existsSync(h2.dir)).toBe(false);
    expect(existsSync(h3.dir)).toBe(true);
    expect(existsSync(h4.dir)).toBe(true);
    expect(existsSync(h5.dir)).toBe(true);
    expect(existsSync(h6.dir)).toBe(true);
    expect(existsSync(h7.dir)).toBe(true);
    expect(existsSync(f1.dir)).toBe(false);
    expect(existsSync(f2.dir)).toBe(true);
    expect(existsSync(f3.dir)).toBe(true);
    expect(existsSync(stg.dir)).toBe(true);
    const logText = readFileSync(auditLog, "utf8");
    expect(logText).toContain(`rename ${h2.id}`);
    expect(logText).toContain(
      "run renamed=2 deleted=2 keep=5 keep_failed=2 leftover=0 rc=0"
    );
  });

  it("skips deletion during US trading hours and UTC maintenance window", () => {
    const ctx = setup();
    const h1 = mkRelease(ctx.root, "1", "20261201T010000Z");
    const trading = run(ctx, ["--apply"], {
      VERTEX_PRUNE_NY_TIME: "1 1030 EST",
    });
    expect(trading.status).toBe(0);
    expect(trading.output).toContain("NOT PRUNED: US trading hours");

    for (const time of ["2026-12-01 2 0830 EST", "2026-12-01 2 1700 EST"]) {
      const blackout = run(ctx, ["--apply"], { VERTEX_PRUNE_NY_TIME: time });
      expect(blackout.status).toBe(0);
      expect(blackout.output).toContain("NOT PRUNED: deploy blackout");
    }

    const maint = run(ctx, ["--apply"], {
      VERTEX_PRUNE_UTC_TIME: "0230",
    });
    expect(maint.status).toBe(0);
    expect(maint.output).toContain("NOT PRUNED: UTC maintenance window");
    expect(existsSync(h1.dir)).toBe(true);
  });

  it("protects releases referenced via /proc/<pid>/fd/*", () => {
    const ctx = setup();
    const old = mkRelease(ctx.root, "1", "20261201T010000Z");
    for (let i = 2; i <= 7; i += 1) {
      mkRelease(ctx.root, String(i), `2026120${i}T010000Z`);
    }
    mkdirSync(join(ctx.fakeProc, "12345/fd"), { recursive: true });
    symlinkSync(join(old.dir, "RELEASE_SHA"), join(ctx.fakeProc, "12345/fd/9"));
    const preview = run(ctx);
    expect(preview.status, preview.output).toBe(0);
    expect(preview.output).toContain(`keep healthy ${old.id} (in use)`);
  });
});
