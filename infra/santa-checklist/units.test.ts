import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The rig units of the Santa checklist monitor are copies of the installed files in
// ~/.config/systemd/user and ~/.local/bin. The wrapper runs against a fake interpreter in a temp
// home, so no test fetches data or posts an alert.
const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
const values = (text: string, key: string): string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));
const script = fileURLToPath(
  new URL("./vertex-santa-checklist-run", import.meta.url)
);
const DEFAULT_RUNNER = "Github/trading/vertex-research-public-ticks-runner";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const fakeRunner = (home: string, runner: string): void => {
  const research = join(home, runner, "services", "research");
  mkdirSync(join(research, ".venv", "bin"), { recursive: true });
  const python = join(research, ".venv", "bin", "python");
  writeFileSync(
    python,
    '#!/usr/bin/env bash\necho "cwd=$PWD args=$* bytecode=$PYTHONDONTWRITEBYTECODE"\n'
  );
  chmodSync(python, 0o755);
};

const newHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), "santa-checklist-home-"));
  roots.push(home);
  return home;
};

const run = (home: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { HOME: home, PATH: "/usr/bin:/bin", ...env },
  });

describe("vertex-santa-checklist units", () => {
  it("the timer runs once per weekday at 16:40 New York without catch-up", () => {
    const timer = read("vertex-santa-checklist.timer");
    expect(values(timer, "OnCalendar")).toEqual([
      "Mon..Fri *-*-* 16:40:00 America/New_York",
    ]);
    expect(values(timer, "Persistent")).toEqual(["false"]);
  });

  it("the service runs the wrapper with an optional nonsecret environment file", () => {
    const service = read("vertex-santa-checklist.service");
    expect(values(service, "ExecStart")).toEqual([
      "%h/.local/bin/vertex-santa-checklist-run --send",
    ]);
    expect(values(service, "Restart")).toEqual(["on-failure"]);
    expect(values(service, "RestartSec")).toEqual(["15min"]);
    expect(values(service, "StartLimitBurst")).toEqual(["4"]);
    expect(values(service, "EnvironmentFile")).toEqual([
      "-%h/.config/vertex/santa-checklist.env",
    ]);
    expect(values(service, "Type")).toEqual(["oneshot"]);
    expect(values(service, "NoNewPrivileges")).toEqual(["yes"]);
    expect(values(service, "WorkingDirectory")).toEqual([]);
  });

  it("the wrapper runs the monitor module in services/research of the default runner", () => {
    const home = newHome();
    fakeRunner(home, DEFAULT_RUNNER);
    const result = run(home, ["--send"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(
      "vertex-santa-checklist-run: runner not a git checkout"
    );
    expect(result.stdout.trim()).toBe(
      `cwd=${join(home, DEFAULT_RUNNER, "services", "research")} args=-m strategies.santa_checklist.monitor --send bytecode=1`
    );
  });

  it("the wrapper honors SANTA_CHECKLIST_RUNNER_DIR", () => {
    const home = newHome();
    fakeRunner(home, "other-runner");
    const result = run(home, [], {
      SANTA_CHECKLIST_RUNNER_DIR: join(home, "other-runner"),
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(join(home, "other-runner"));
  });

  it("the wrapper exits 127 with a message when the interpreter is missing", () => {
    const home = newHome();
    mkdirSync(join(home, DEFAULT_RUNNER), { recursive: true });
    const result = run(home, []);
    expect(result.status).toBe(127);
    expect(result.stderr).toContain(
      "the research interpreter is not installed"
    );
  });
});
