import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const here = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const script = here("./follow-web-release.sh");
const repoRoot = here("../../");
const BRANCH = "vertex/rebuild-darkfactory-20260921";
const WATCHED_FILE = "packages/api/src/options-engine/pricing.ts";
const LOCK_FILE = "services/research/requirements-nautilus-linux-py312.lock";

const temps: string[] = [];
const children: { kill: () => boolean }[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  for (const dir of temps.splice(0))
    rmSync(dir, { force: true, recursive: true });
});

const write = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_AUTHOR_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "t",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  }).trim();

// Fake commands. `$F` holds what they read and the event log that they write. The fake worker
// behaves like the real one: it says "paused while" only when the pause file exists and no batch runs.
const STUBS: Record<string, string> = {
  curl: `[ ! -e "$F/no-alerts" ] || exit 22
while [ $# -gt 0 ]; do [ "$1" != -d ] || jq -r .text <<<"$2" >>"$F/alerts"; shift; done`,
  journalctl: `if [ -e "$F/web-takes-over" ]; then rm "$F/web-takes-over"; echo "pid 1" >"$VERTEX_WORKER_PAUSE_FILE"; fi
if [ -e "$F/person-stops" ]; then rm "$F/person-stops"; echo deactivating >"$F/unit"; fi
busy="$(cat "$F/busy" 2>/dev/null || echo 0)"
if [ "$busy" -gt 0 ]; then echo $((busy - 1)) >"$F/busy"; echo "nautilus worker: pause ended; claiming again"
elif [ -e "$VERTEX_WORKER_PAUSE_FILE" ]; then
  [ -e "$F/said-paused" ] || { echo paused >>"$F/events"; touch "$F/said-paused"; }
  echo "nautilus worker: paused while $VERTEX_WORKER_PAUSE_FILE exists (a web restart waits for idle)"
fi`,
  pnpm: `where="$(basename "$PWD")"
case "$1" in
  install)
    echo "install $where" >>"$F/events"
    if [ "$where" = runner ] && [ -e "$F/kill-on-install" ]; then
      rm "$F/kill-on-install"
      kill -9 "$(sed -n 's/^follower //p' "$VERTEX_WORKER_PAUSE_FILE")"
    fi ;;
  exec) echo "test $where" >>"$F/events"; [ ! -e "$F/tests-fail" ] ;;
esac`,
  ssh: `[ ! -e "$F/no-ssh" ] || exit 255
[ ! -e "$F/no-release-file" ] || exit 1
cat "$F/served" "$F/healthy"`,
  systemctl: `shift; verb="$1"
head="$(git -C "$VERTEX_FOLLOW_CHECKOUT" rev-parse HEAD)"
case "$verb" in
  show) case "$*" in *ActiveState*) cat "$F/unit"
      # A stop that a person started takes one more look.
      if grep -qs deactivating "$F/unit"; then echo inactive >"$F/unit"; fi ;; *) echo id ;; esac ;;
  stop) echo stop >>"$F/events"; echo inactive >"$F/unit"; rm -f "$F/said-paused" ;;
  start)
    echo "start $head" >>"$F/events"
    if grep -qs "$head" "$F/start-fails"; then echo failed >"$F/unit"; else echo active >"$F/unit"; fi
    if [ -e "$F/web-restart-ends" ]; then rm -f "$F/web-restart-ends" "$VERTEX_WORKER_PAUSE_FILE"; fi ;;
esac`,
};

const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), "vertex-worker-follow-"));
  temps.push(root);
  const fake = join(root, "fake");
  const origin = join(root, "origin");
  const runner = join(root, "runner");
  const pause = join(root, "state/worker.pause");
  const webLock = join(root, "state/web.lock");
  for (const [name, body] of Object.entries(STUBS))
    write(join(root, "bin", name), `#!/usr/bin/env bash\n${body}\n`, 0o755);
  // A package that the engine Python has, for the check against the lock.
  write(
    join(root, "site/demo-1.0.dist-info/METADATA"),
    "Metadata-Version: 2.1\nName: demo\nVersion: 1.0\n"
  );
  mkdirSync(fake);
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", BRANCH);
  const release = (files: Record<string, string>): string => {
    for (const [path, text] of Object.entries(files))
      write(join(origin, path), text);
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "release");
    return git(origin, "rev-parse", "HEAD");
  };
  const live = (served: string, healthy = served): void => {
    write(join(fake, "served"), `${served}\n`);
    write(join(fake, "healthy"), `${healthy}\n`);
  };
  const first = release({
    "README.md": "one\n",
    [LOCK_FILE]: "# lock\ndemo==1.0 \\\n    --hash=sha256:0\n",
    [WATCHED_FILE]: "export const spread = 1;\n",
  });
  execFileSync("git", ["clone", "-q", origin, runner]);
  git(runner, "checkout", "-q", "--detach", first);
  write(join(fake, "unit"), "active\n");
  live(first);
  const read = (path: string): string[] =>
    existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
  return {
    alerts: () => read(join(fake, "alerts")),
    /** The commands in order; commits shortened by name. */
    events: () => read(join(fake, "events")),
    fake,
    first,
    head: () => git(runner, "rev-parse", "HEAD"),
    live,
    origin,
    pause,
    release,
    run: (args: string[] = [], env: Record<string, string> = {}) => {
      const result = spawnSync("bash", [script, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          F: fake,
          PATH: `${join(root, "bin")}:${process.env["PATH"]}`,
          PYTHONPATH: join(root, "site"),
          VERTEX_ALERT_CHANNEL: "test",
          VERTEX_ALERT_POST_URL: "http://127.0.0.1:9/post",
          VERTEX_FOLLOW_CHECKOUT: runner,
          VERTEX_FOLLOW_DRAIN_SECONDS: "20",
          VERTEX_FOLLOW_POLL_SECONDS: "0.01",
          VERTEX_FOLLOW_START_SECONDS: "20",
          VERTEX_FOLLOW_STATE_DIR: join(root, "state/follow"),
          VERTEX_NAUTILUS_PYTHON: "python3",
          VERTEX_RESTART_LOCK: webLock,
          VERTEX_WORKER_PAUSE_FILE: pause,
          ...env,
        },
        timeout: 60_000,
      });
      return { out: `${result.stdout}${result.stderr}`, status: result.status };
    },
    runner,
    set: (name: string, text = "") => write(join(fake, name), text),
    state: (name: string) => join(root, "state/follow", name),
    unit: () => read(join(fake, "unit"))[0],
    unset: (name: string) => rmSync(join(fake, name), { force: true }),
    webLock,
  };
};

const priced = (value: number) => ({
  [WATCHED_FILE]: `export const spread = ${value};\n`,
});

describe("follow-web-release.sh", () => {
  it("brings the worker to a release that changes a watched path, after the running backtest", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("busy", "3\n");
    const { out, status } = s.run();
    expect(status, out).toBe(0);
    expect(s.head()).toBe(next);
    expect(s.unit()).toBe("active");
    // Dry check while the worker still runs, then: finished, stopped, installed, started, confirmed.
    expect(s.events()).toEqual([
      "install dry-check",
      "test dry-check",
      "paused",
      "stop",
      "install runner",
      `start ${next}`,
      "paused",
    ]);
    expect(readFileSync(s.state("rollback"), "utf8")).toContain(
      `old ${s.first}\nnew ${next}\n`
    );
    expect(existsSync(s.pause)).toBe(false);
    expect(existsSync(s.state("switching"))).toBe(false);
    expect(existsSync(s.state("dry-check"))).toBe(false);
    expect(s.alerts()).toEqual([]);
    // Same version: the next pass does nothing.
    expect(s.run().status).toBe(0);
    expect(s.events()).toHaveLength(7);
  });

  it("leaves the worker alone when a release changes no watched path", () => {
    const s = scratch();
    s.live(s.release({ "README.md": "two\n" }));
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(s.first);
    expect(s.events()).toEqual([]);
    expect(s.alerts()).toEqual([]);
  });

  it("follows the web app back to an older commit", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    expect(s.run().status).toBe(0);
    s.live(s.first);
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(s.first);
  });

  it("never stops a worker whose backtest still runs at the time limit, and says so once", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    s.set("busy", "100000\n");
    for (const _ of [1, 2])
      expect(s.run([], { VERTEX_FOLLOW_DRAIN_SECONDS: "1" }).status).toBe(1);
    expect(s.events()).not.toContain("stop");
    expect(s.head()).toBe(s.first);
    expect(existsSync(s.pause)).toBe(false);
    expect(s.alerts()).toHaveLength(1);
    expect(s.alerts()[0]).toContain("a backtest still ran");
    expect(existsSync(s.state("attempts"))).toBe(false);
  });

  it("alerts once while the versions differ and once when they match again", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    s.set("tests-fail");
    expect(s.run().status).toBe(1);
    expect(s.run().status).toBe(1);
    expect(s.head()).toBe(s.first);
    expect(s.events()).not.toContain("stop");
    expect(s.alerts()).toHaveLength(1);
    expect(s.alerts()[0]).toContain("differs from the live web app");
    s.unset("tests-fail");
    expect(s.run().status).toBe(0);
    expect(s.run().status).toBe(0);
    expect(s.alerts()).toHaveLength(2);
    expect(s.alerts()[1]).toContain("matches the live web app again");
  });

  it("sends an alert again when it could not be delivered", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    s.set("tests-fail");
    s.set("no-alerts");
    expect(s.run().status).toBe(1);
    s.unset("no-alerts");
    expect(s.run().status).toBe(1);
    expect(s.alerts()).toHaveLength(1);
    // The closing message too.
    s.unset("tests-fail");
    s.set("no-alerts");
    expect(s.run().status).toBe(0);
    s.unset("no-alerts");
    expect(s.run().status).toBe(0);
    expect(s.alerts()).toHaveLength(2);
  });

  it("stops trying after three failures until --retry or six hours later", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("tests-fail");
    for (const _ of [1, 2, 3, 4]) s.run();
    const tests = () => s.events().filter((e) => e === "test dry-check");
    expect(tests()).toHaveLength(3);
    writeFileSync(
      s.state("attempts"),
      `commit ${next}\ncount 3\nat ${Math.floor(Date.now() / 1000) - 21_601}\n`
    );
    s.run();
    s.run();
    expect(tests()).toHaveLength(4);
    s.unset("tests-fail");
    expect(s.run(["--retry"]).status).toBe(0);
    expect(s.head()).toBe(next);
  });

  it("puts the old commit back when the worker does not start on the new code", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("start-fails", next);
    expect(s.run().status).toBe(1);
    expect(s.head()).toBe(s.first);
    expect(s.unit()).toBe("active");
    expect(existsSync(s.pause)).toBe(false);
    expect(s.alerts()).toHaveLength(1);
    expect(s.alerts()[0]).toContain("the start failed on the new code");
  });

  it("says that the worker is down when the old code does not start either, and repairs it later", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("start-fails", `${next}\n${s.first}\n`);
    expect(s.run().status).toBe(1);
    expect(s.alerts().at(-1)).toContain("worker is down");
    // Three passes that cannot repair it do not count for the new commit, and say nothing more.
    for (const _ of [1, 2, 3]) expect(s.run().status).toBe(1);
    expect(s.alerts()).toHaveLength(1);
    expect(readFileSync(s.state("attempts"), "utf8")).toContain(
      `commit ${next}\ncount 1\n`
    );
    s.unset("start-fails");
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(s.first);
    expect(s.unit()).toBe("active");
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
    expect(s.alerts().at(-1)).toContain("matches the live web app again");
  });

  it("finishes the work of a pass that was killed between the stop and the start", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("kill-on-install");
    expect(s.run().status).toBeNull();
    // The dangerous state: the checkout is new, the worker is stopped, the pause file is left.
    expect(s.head()).toBe(next);
    expect(s.unit()).toBe("inactive");
    expect(existsSync(s.pause)).toBe(true);
    // The repair needs no network: the old commit runs again. The next pass updates.
    s.set("no-ssh");
    const { out, status } = s.run();
    expect(status, out).toBe(0);
    expect(s.head()).toBe(s.first);
    expect(s.unit()).toBe("active");
    expect(existsSync(s.pause)).toBe(false);
    expect(existsSync(s.state("switching"))).toBe(false);
    s.unset("no-ssh");
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
  });

  it("repairs a checkout that was cut off between two files", () => {
    const s = scratch();
    const next = s.release({
      ...priced(2),
      "new file.ts": "new\n",
      "other.ts": "new\n",
      "README.md": "two\n",
    });
    s.live(next);
    git(s.runner, "fetch", "-q");
    // Git was killed: HEAD is the old commit, one file is changed, one is added, and git left its
    // lock. A person made another file with the same name as a new one.
    write(join(s.runner, "new file.ts"), "new\n");
    write(join(s.runner, "other.ts"), "by hand\n");
    write(join(s.runner, WATCHED_FILE), "export const spread = 2;\n");
    write(join(s.runner, ".git/index.lock"), "");
    write(s.state("switching"), `old ${s.first}\nnew ${next}\nstart yes\n`);
    s.set("unit", "inactive\n");
    const { out, status } = s.run();
    expect(status, out).toBe(0);
    expect(s.unit()).toBe("active");
    expect(git(s.runner, "status", "--porcelain")).toBe("?? other.ts");
    expect(s.head()).toBe(s.first);
    rmSync(join(s.runner, "other.ts"));
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
  });

  it("does not touch the files of a worker that runs a backtest on the new code", () => {
    const s = scratch();
    const next = s.release({ ...priced(2), "new file.ts": "new\n" });
    s.live(next);
    git(s.runner, "fetch", "-q");
    // The pass was killed after the start of the new worker, before it was confirmed.
    git(s.runner, "checkout", "-q", "--detach", next);
    write(s.state("switching"), `old ${s.first}\nnew ${next}\nstart yes\n`);
    s.set("busy", "100000\n");
    expect(s.run([], { VERTEX_FOLLOW_DRAIN_SECONDS: "1" }).status).toBe(1);
    expect(s.events()).toEqual([]);
    expect(git(s.runner, "status", "--porcelain")).toBe("");
    expect(existsSync(s.state("before-repair.patch"))).toBe(false);
    s.unset("busy");
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(s.first);
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
  });

  it("never overwrites a file that a person added, and keeps a hand-made repair as a patch", () => {
    const s = scratch();
    const next = s.release({ ...priced(2), "added.ts": "release\n" });
    s.live(next);
    write(join(s.runner, "added.ts"), "by hand\n");
    expect(s.run().status).toBe(1);
    expect(readFileSync(join(s.runner, "added.ts"), "utf8")).toBe("by hand\n");
    expect(s.head()).toBe(s.first);
    expect(s.unit()).toBe("active");
    expect(s.alerts()[0]).toContain("the checkout failed on the new code");

    write(join(s.runner, WATCHED_FILE), "repair by hand\n");
    write(s.state("switching"), `old ${s.first}\nnew ${next}\nstart yes\n`);
    expect(s.run().status).toBe(0);
    expect(readFileSync(s.state("before-repair.patch"), "utf8")).toContain(
      "+repair by hand"
    );
  });

  it("starts the worker after an empty switch record, and after a person started it again", () => {
    const s = scratch();
    s.set("unit", "inactive\n");
    write(s.state("switching"), "");
    expect(s.run().status).toBe(0);
    expect(s.unit()).toBe("active");
    write(s.state("switching"), `old ${s.first}\nnew ${s.first}\nstart no\n`);
    expect(s.run().status).toBe(0);
    expect(s.unit()).toBe("active");
    s.set("unit", "inactive\n");
    write(s.state("switching"), `old ${s.first}\nnew ${s.first}\nstart no\n`);
    expect(s.run().status).toBe(0);
    expect(s.unit()).toBe("inactive");
  });

  it("does not stop the worker while another git command uses its checkout", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    write(join(s.runner, ".git/index.lock"), "");
    expect(s.run().status).toBe(1);
    expect(s.events()).not.toContain("stop");
    expect(s.alerts()[0]).toContain("another git command");
    expect(existsSync(join(s.runner, ".git/index.lock"))).toBe(true);
  });

  it("ends the pass when a web restart takes the pause file over during the wait", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    s.set("web-takes-over");
    expect(s.run().status).toBe(0);
    expect(readFileSync(s.pause, "utf8")).toBe("pid 1\n");
    expect(s.events()).not.toContain("stop");
    expect(s.head()).toBe(s.first);
  });

  it.each(["deleted", "locked"])(
    "does the dry check again when an old temporary checkout is %s",
    (left) => {
      const s = scratch();
      const next = s.release(priced(2));
      s.live(next);
      git(s.runner, "worktree", "add", "-q", "--detach", s.state("dry-check"));
      if (left === "deleted") rmSync(s.state("dry-check"), { recursive: true });
      else git(s.runner, "worktree", "lock", s.state("dry-check"));
      expect(s.run().status).toBe(0);
      expect(s.head()).toBe(next);
    }
  );

  it("does not start a worker that a person stops during the wait", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("busy", "3\n");
    s.set("person-stops");
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
    expect(s.unit()).toBe("inactive");
  });

  it("updates the checkout of a worker that a person stopped, and does not start it", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("unit", "inactive\n");
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
    expect(s.unit()).toBe("inactive");
  });

  it.each(["failed", "activating"])(
    "starts a worker that is %s on the new code, without a wait for a backtest",
    (state) => {
      const s = scratch();
      s.live(s.release(priced(2)));
      s.set("unit", `${state}\n`);
      expect(s.run().status).toBe(0);
      expect(s.unit()).toBe("active");
      // One pause line: the confirmation of the new process, after the start.
      expect(s.events().at(-1)).toBe("paused");
      expect(s.events().filter((event) => event === "paused")).toHaveLength(1);
    }
  );

  it("does not roll back when a web restart ends and removes the pause file during the start", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    s.set("web-restart-ends");
    const { out, status } = s.run();
    expect(status, out).toBe(0);
    expect(s.head()).toBe(next);
    expect(existsSync(s.pause)).toBe(false);
  });

  it("gives a web restart priority: its lock or its pause file ends the pass without a change", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    write(s.pause, "pid 1\nsince now\n");
    expect(s.run().status).toBe(0);
    expect(readFileSync(s.pause, "utf8")).toBe("pid 1\nsince now\n");
    rmSync(s.pause);
    write(s.webLock, "");
    const holder = spawn("flock", [s.webLock, "sleep", "30"]);
    children.push(holder);
    const inode = statSync(s.webLock).ino;
    const until = Date.now() + 5000;
    while (
      !readFileSync("/proc/locks", "utf8").includes(`:${inode} `) &&
      Date.now() < until
    )
      spawnSync("sleep", ["0.05"]);
    expect(s.run().status).toBe(0);
    expect(existsSync(s.pause)).toBe(false);
    expect(s.head()).toBe(s.first);
    expect(s.events()).not.toContain("stop");
    expect(s.alerts()).toEqual([]);
  });

  it("removes a pause file that is too old for the worker", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next);
    write(s.pause, "pid 1\nsince long ago\n");
    const old = Date.now() / 1000 - 5401;
    utimesSync(s.pause, old, old);
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
  });

  it("waits for a release in progress, and alerts when the wait passes 90 minutes", () => {
    const s = scratch();
    const next = s.release(priced(2));
    s.live(next, s.first);
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(s.first);
    expect(s.alerts()).toEqual([]);
    writeFileSync(
      s.state("waiting"),
      `${Math.floor(Date.now() / 1000) - 5401}\n`
    );
    expect(s.run().status).toBe(1);
    expect(s.run().status).toBe(1);
    expect(s.alerts()).toHaveLength(1);
    s.live(next);
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
    expect(s.alerts()).toHaveLength(2);
    expect(existsSync(s.state("waiting"))).toBe(false);
  });

  it("refuses local edits, other Python packages and a commit outside the branch", () => {
    const edits = scratch();
    edits.live(edits.release(priced(2)));
    write(join(edits.runner, "README.md"), "edited\n");
    expect(edits.run().status).toBe(1);
    expect(edits.alerts()[0]).toContain("local edits");
    expect(readFileSync(join(edits.runner, "README.md"), "utf8")).toBe(
      "edited\n"
    );

    const python = scratch();
    python.live(python.release({ [LOCK_FILE]: "demo==2.0 \\\n" }));
    const refused = python.run();
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("demo 1.0, lock 2.0");
    expect(python.alerts()[0]).toContain("engine Python packages");

    const outside = scratch();
    git(outside.origin, "checkout", "-q", "-b", "feature");
    outside.live(outside.release(priced(2)));
    expect(outside.run().status).toBe(1);
    expect(outside.alerts()[0]).toContain("is not on");

    for (const s of [edits, python, outside]) {
      expect(s.head()).toBe(s.first);
      expect(s.events()).toEqual([]);
    }
  });

  it("fails without a change when QuantVPS does not answer three times in a row", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    s.set("no-ssh");
    // A check by hand always reports the fault, and does not count as a pass.
    expect(s.run(["--check"]).status).toBe(1);
    expect(s.run(["--retry"]).status).toBe(1);
    expect([1, 2, 3, 4].map(() => s.run().status)).toEqual([0, 0, 1, 1]);
    expect(s.events()).toEqual([]);
    expect(s.head()).toBe(s.first);
  });

  it("starts the count again after an answer from QuantVPS", () => {
    const s = scratch();
    s.live(s.first);
    s.set("no-ssh");
    expect([1, 2].map(() => s.run().status)).toEqual([0, 0]);
    s.unset("no-ssh");
    expect(s.run().status).toBe(0);
    expect(existsSync(s.state("unreachable"))).toBe(false);
    s.set("no-ssh");
    expect([1, 2, 3].map(() => s.run().status)).toEqual([0, 0, 1]);
  });

  it("fails at once when QuantVPS answers without the release files", () => {
    const s = scratch();
    s.live(s.first);
    s.set("no-ssh");
    expect(s.run().status).toBe(0);
    s.set("no-release-file");
    s.unset("no-ssh");
    expect(s.run().status).toBe(1);
    expect(existsSync(s.state("unreachable"))).toBe(false);
  });

  it.each(["count 1x\n", "count 08\n", "count 1\ncount 1\n"])(
    "fails when the count is damaged: %j",
    (count) => {
      const s = scratch();
      s.live(s.first);
      write(s.state("unreachable"), count);
      s.set("no-ssh");
      expect([1, 2].map(() => s.run().status)).toEqual([1, 1]);
      s.unset("no-ssh");
      expect(s.run().status).toBe(0);
    }
  );

  it("fails when it cannot save the count", () => {
    const s = scratch();
    s.live(s.first);
    mkdirSync(s.state("unreachable"), { recursive: true });
    s.set("no-ssh");
    expect(s.run().status).toBe(1);
  });

  it("fails without a change when QuantVPS answers something else", () => {
    const s = scratch();
    s.live(s.release(priced(2)));
    s.set("served", "none\n");
    expect(s.run().status).toBe(1);
    expect(s.events()).toEqual([]);
  });

  it("only prints with --check, and refuses an unknown option", () => {
    const s = scratch();
    expect(s.run(["--check"])).toMatchObject({ status: 0 });
    s.live(s.release(priced(2)));
    const different = s.run(["--check"]);
    expect(different.status).toBe(10);
    expect(different.out).toContain(WATCHED_FILE);
    expect(s.events()).toEqual([]);
    expect(s.run(["--now"]).status).toBe(2);
    expect(s.run(["--check", "--retry"]).status).toBe(2);
  });

  it("uses the list of watched paths of the live commit", () => {
    const s = scratch();
    const next = s.release({
      "infra/research-worker/follow-web-release.sh":
        "WATCHED=(\n  README.md\n)\n",
      "README.md": "two\n",
    });
    s.live(next);
    expect(s.run().status).toBe(0);
    expect(s.head()).toBe(next);
  });

  it("does not wait for a release that changes no watched path", () => {
    const s = scratch();
    s.live(s.release({ "README.md": "two\n" }), s.first);
    expect(s.run().status).toBe(0);
    expect(existsSync(s.state("waiting"))).toBe(false);
  });

  it("reports an old installed copy once per version", () => {
    const s = scratch();
    s.live(
      s.release({
        "infra/research-worker/follow-web-release.sh": "newer\n",
      })
    );
    expect(s.run().status).toBe(0);
    expect(s.run().status).toBe(0);
    expect(s.alerts()).toHaveLength(1);
    expect(s.alerts()[0]).toContain("another version");
    s.live(
      s.release({
        "infra/research-worker/follow-web-release.sh": readFileSync(
          script,
          "utf8"
        ),
      })
    );
    expect(s.run().status).toBe(0);
    expect(s.alerts()).toHaveLength(1);
  });
});

/** The repository files that a program loads, by its import statements (static, also in functions). */
const closure = (
  entry: string,
  importsOf: (file: string, text: string) => (string | undefined)[]
): string[] => {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const next of importsOf(file, readFileSync(file, "utf8")))
      if (next !== undefined) visit(next);
  };
  visit(join(repoRoot, entry));
  return [...seen].map((file) => relative(repoRoot, file)).sort();
};

const existing = (...paths: string[]): string | undefined =>
  paths.find((path) => existsSync(path) && statSync(path).isFile());

const typescriptImports = (file: string, text: string) =>
  [
    ...text.matchAll(
      /^(?:import|export)\s+(?!type\b)(?:[^;"]*?\sfrom\s+)?"([^"]+)";/gmu
    ),
  ].map(([, target]): string | undefined => {
    const name = target as string;
    if (name.startsWith(".")) return existing(resolve(dirname(file), name));
    const shared = name.match(/^@darkfactory\/([^/]+)\/(.+)$/u);
    if (shared === null) return undefined;
    const base = join(
      repoRoot,
      "packages",
      `${shared[1]}`,
      "src",
      `${shared[2]}`
    );
    const found = existing(`${base}.ts`, join(base, "index.ts"));
    if (found === undefined) throw new Error(`cannot resolve ${name}`);
    return found;
  });

const pythonRoot = join(repoRoot, "services/research");
const pythonImports = (file: string, text: string): (string | undefined)[] => {
  const module = (name: string): (string | undefined)[] => {
    const parts = name.split(".").filter((part) => part !== "");
    return parts.flatMap((_, index) => {
      const base = join(pythonRoot, ...parts.slice(0, index + 1));
      return [existing(`${base}.py`), existing(join(base, "__init__.py"))];
    });
  };
  const own = relative(pythonRoot, dirname(file)).split("/");
  const from = [
    ...text.matchAll(
      /^\s*from\s+(\.*)([\w.]*)\s+import\s+(\([^)]*\)|[^\n]+)/gmu
    ),
  ].flatMap(([, dots = "", name = "", names = ""]) => {
    const base =
      dots === ""
        ? name
        : [...own.slice(0, own.length - dots.length + 1), name]
            .filter((part) => part !== "")
            .join(".");
    return [
      ...module(base),
      ...[...names.matchAll(/\w+/gu)].flatMap(([word]) =>
        module(`${base}.${word}`)
      ),
    ];
  });
  const plain = [...text.matchAll(/^\s*import\s+([\w.]+)/gmu)].flatMap(
    ([, name = ""]) => module(name)
  );
  return [...from, ...plain];
};

describe("the watched paths", () => {
  const text = readFileSync(script, "utf8");
  const watched = (text.match(/^WATCHED=\(\n([\s\S]*?)^\)/mu)?.[1] ?? "")
    .trim()
    .split(/\s+/u);
  const missing = (files: string[]) =>
    files.filter(
      (file) =>
        !watched.some((path) => file === path || file.startsWith(`${path}/`))
    );

  it("exist and are sorted", () => {
    expect(watched.filter((path) => !existsSync(join(repoRoot, path)))).toEqual(
      []
    );
    expect(watched).toEqual([...watched].sort());
  });

  it("cover every file that the worker program loads", () => {
    const files = closure(
      "scripts/vertex-backtest-worker-nautilus.ts",
      typescriptImports
    );
    expect(files).toContain("packages/api/src/strategy-dsl.ts");
    expect(files).toContain("packages/shared/src/universes/index.ts");
    expect(missing(files)).toEqual([]);
  });

  it("cover every file that the engine loads", () => {
    const files = closure(
      "services/research/nautilus_backtest/__main__.py",
      pythonImports
    );
    expect(files).toContain("services/research/indicators/trend.py");
    expect(files).toContain(
      "services/research/strategies/qc_ports/portfolio.py"
    );
    expect(missing(files)).toEqual([]);
  });

  it("use the pause lines that the worker logs", () => {
    const worker = readFileSync(
      join(repoRoot, "scripts/backtest-worker/nautilus-worker.ts"),
      "utf8"
    );
    for (const line of ["paused while", "pause ended"]) {
      expect(text).toContain(line);
      expect(worker).toContain(`nautilus worker: ${line}`);
    }
  });
});

describe("vertex-nautilus-worker-follow units", () => {
  const unit = (name: string) => readFileSync(here(`./${name}`), "utf8");

  it("run one research-only pass and name no trading unit", () => {
    const service = unit("vertex-nautilus-worker-follow.service");
    expect(service).toContain("\nType=oneshot\n");
    expect(service).toContain(
      "\nExecStart=%h/.local/bin/vertex-nautilus-worker-follow\n"
    );
    expect(service).toContain("\nNoNewPrivileges=yes\n");
    const timer = unit("vertex-nautilus-worker-follow.timer");
    expect(timer).toContain("\nOnUnitInactiveSec=10min\n");
    expect(timer).toContain("\nWantedBy=timers.target\n");
    const systemctl = readFileSync(script, "utf8").match(/systemctl [^\n]*/gu);
    for (const call of systemctl ?? [])
      expect(call).toMatch(
        /^systemctl --user [a-z-]+ (?:--no-block )?"\$UNIT"/u
      );
    expect(
      readdirSync(here("./")).filter((name) => name.endsWith(".timer"))
    ).toEqual(["vertex-nautilus-worker-follow.timer"]);
  });
});
