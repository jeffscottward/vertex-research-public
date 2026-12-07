// Safe restart of one Vertex exec engine (docs/exec-safe-restart.md).
// Usage: bun run vertex:exec:safe-restart -- --engine <nautilus|order-bridge> [--check]
//          [--wait <minutes>] [--poll <seconds>] [--calendar <file>]
// The engine restarts only when (1) the New York time is outside 07:00-16:00 on an NYSE trading
// day, and (2) every read-only check reports no order in flight. Otherwise it checks again every
// --poll seconds until --wait minutes have passed, then stops with exit 3 and the reasons.
// --check runs the checks once and never restarts. Read-only: no order is placed, changed or
// cancelled, nothing is armed and no risk setting changes.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { ENGINES, type EngineSpec } from "./engines.ts";
import type { CheckResult, ProbeOutput } from "./inflight.ts";
import { parseNyseCalendar, restartWindow } from "./market-window.ts";

export const EXIT_OK = 0;
export const EXIT_USAGE = 2;
export const EXIT_BLOCKED = 3;
export const EXIT_RESTART_FAILED = 4;

const DEFAULT_SSH = "ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps";
export const DEFAULT_CALENDAR = fileURLToPath(
  new URL("../../infra/quant-vps/web/nyse-calendar.txt", import.meta.url)
);
const PROBE_TIMEOUT_MS = 60_000;
const RESTART_TIMEOUT_MS = 300_000;

const USAGE = `usage: vertex-exec-restart --engine <${Object.keys(ENGINES).join("|")}> [--check] [--wait <minutes, default 30>] [--poll <seconds, 10-3600, default 60>] [--calendar <file>]`;

export type SafeRestartIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  now: () => number;
  readText: (path: string) => Promise<string>;
  remote: (command: string, timeoutMs: number) => Promise<ProbeOutput>;
  sleep: (ms: number) => Promise<void>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
  stdout: Readonly<{ write: (text: string) => unknown }>;
}>;

type Options = Readonly<{
  calendarPath: string;
  check: boolean;
  engine: EngineSpec;
  pollMs: number;
  waitMs: number;
}>;

const number = (
  text: string | undefined,
  min: number,
  max: number
): number | null => {
  if (text === undefined || !/^\d+$/u.test(text)) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
};

export const parseOptions = (argv: readonly string[]): Options | string => {
  const values = new Map<string, string>();
  let check = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] as string;
    if (flag === "--check") {
      check = true;
      continue;
    }
    const value = argv[index + 1];
    if (
      !["--engine", "--wait", "--poll", "--calendar"].includes(flag) ||
      value === undefined
    ) {
      return `unknown or incomplete argument: ${flag}`;
    }
    values.set(flag, value);
    index += 1;
  }
  const name = values.get("--engine") ?? "";
  // Own keys only: "constructor" or "__proto__" are not engines.
  const engine = Object.hasOwn(ENGINES, name) ? ENGINES[name] : undefined;
  if (engine === undefined) return "--engine must name a known engine";
  const wait = number(values.get("--wait") ?? "30", 0, 1440);
  if (wait === null) return "--wait must be 0-1440 minutes";
  const poll = number(values.get("--poll") ?? "60", 10, 3600);
  if (poll === null) return "--poll must be 10-3600 seconds";
  return {
    calendarPath: values.get("--calendar") ?? DEFAULT_CALENDAR,
    check,
    engine,
    pollMs: poll * 1000,
    waitMs: wait * 60_000,
  };
};

type Decision = Readonly<{
  clear: boolean;
  lines: readonly string[];
  reasons: readonly string[];
}>;

const report = (checks: readonly CheckResult[]): readonly string[] =>
  checks.flatMap((check) => [
    `  ${check.blocking.length === 0 ? "ok     " : "BLOCKED"} ${check.name}`,
    ...check.notes.map((note) => `          note: ${note}`),
    ...check.blocking.map((reason) => `          - ${reason}`),
  ]);

const decide = async (
  io: SafeRestartIo,
  options: Options
): Promise<Decision> => {
  const calendar = await io.readText(options.calendarPath).then(
    (text) => parseNyseCalendar(text),
    (error: unknown) => ({
      error: `cannot read ${options.calendarPath}: ${error instanceof Error ? error.message : String(error)}`,
      ok: false as const,
    })
  );
  const before = restartWindow(new Date(io.now()), calendar);
  if (!before.allowed) {
    return {
      clear: false,
      lines: [`  BLOCKED time: ${before.reason}`],
      reasons: [before.reason],
    };
  }
  const checks = await options.engine.inspect(
    (command) => io.remote(command, PROBE_TIMEOUT_MS),
    io.now
  );
  // The probes take time: check the window again with the time after them.
  const after = restartWindow(new Date(io.now()), calendar);
  const reasons = [
    ...(after.allowed ? [] : [after.reason]),
    ...checks.flatMap((check) => check.blocking),
  ];
  return {
    clear: reasons.length === 0,
    lines: [
      `  ${after.allowed ? "ok     " : "BLOCKED"} time: ${after.reason}`,
      ...report(checks),
    ],
    reasons,
  };
};

export const runSafeRestart = async (io: SafeRestartIo): Promise<number> => {
  const options = parseOptions(io.argv);
  if (typeof options === "string") {
    io.stderr.write(`${options}\n${USAGE}\n`);
    return EXIT_USAGE;
  }
  const { engine } = options;
  const started = io.now();
  for (;;) {
    const decision = await decide(io, options);
    io.stdout.write(
      `${new Date(io.now()).toISOString()} ${engine.name}: ${engine.description}\n${decision.lines.join("\n")}\n`
    );
    if (decision.clear) break;
    if (options.check || io.now() - started + options.pollMs > options.waitMs) {
      io.stdout.write(
        `NOT RESTARTED: ${engine.name}: ${decision.reasons.length} reason(s):\n${decision.reasons.map((reason) => `- ${reason}`).join("\n")}\n`
      );
      return EXIT_BLOCKED;
    }
    io.stdout.write(
      `waiting ${options.pollMs / 1000} s, then checking again\n`
    );
    await io.sleep(options.pollMs);
  }
  if (options.check) {
    io.stdout.write(
      `CLEAR: ${engine.name} may restart now (--check: nothing restarted)\n`
    );
    return EXIT_OK;
  }
  io.stdout.write(`restarting ${engine.name}: ${engine.restart}\n`);
  const result = await io.remote(engine.restart, RESTART_TIMEOUT_MS);
  if (result.code !== 0) {
    io.stderr.write(
      `RESTART FAILED: ${engine.name} (exit ${result.code ?? "timeout or signal"})\n${result.stderr}${result.stdout}`
    );
    return EXIT_RESTART_FAILED;
  }
  io.stdout.write(`RESTARTED: ${engine.name}\n`);
  return EXIT_OK;
};

/** The argv that runs `command` on QuantVPS: `<VERTEX_EXEC_SSH or DEFAULT_SSH> <command>`. */
export const sshArgv = (
  env: Readonly<Record<string, string | undefined>>,
  command: string
): readonly string[] => [
  ...(env["VERTEX_EXEC_SSH"] ?? DEFAULT_SSH).trim().split(/\s+/u),
  command,
];

export const sshRemote =
  (env: Readonly<Record<string, string | undefined>>) =>
  (command: string, timeoutMs: number): Promise<ProbeOutput> => {
    const [program, ...args] = sshArgv(env, command);
    const { promise, resolve } = Promise.withResolvers<ProbeOutput>();
    const child = spawn(program as string, args, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) =>
      resolve({ code: null, stderr: error.message, stdout })
    );
    child.on("close", (code) => resolve({ code, stderr, stdout }));
    return promise;
  };

export const systemSafeRestartIo = (
  host: Readonly<{
    argv: readonly string[];
    env: Readonly<Record<string, string | undefined>>;
    stderr: Readonly<{ write: (text: string) => unknown }>;
    stdout: Readonly<{ write: (text: string) => unknown }>;
  }>
): SafeRestartIo => ({
  argv: host.argv.slice(2),
  env: host.env,
  now: Date.now,
  readText: (path) => readFile(path, "utf8"),
  remote: sshRemote(host.env),
  sleep: (ms) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
  },
  stderr: host.stderr,
  stdout: host.stdout,
});
