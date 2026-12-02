import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ENGINES, PROBES } from "./engines.ts";
import type { ProbeOutput } from "./inflight.ts";
import {
  DEFAULT_CALENDAR,
  EXIT_BLOCKED,
  EXIT_OK,
  EXIT_RESTART_FAILED,
  EXIT_USAGE,
  parseOptions,
  runSafeRestart,
  type SafeRestartIo,
  sshArgv,
  sshRemote,
  systemSafeRestartIo,
} from "./run.ts";

const CALENDAR = readFileSync(DEFAULT_CALENDAR, "utf8");
const SAMPLE = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../infra/quant-vps/portfolio/fixtures/sample-snapshot.json",
        import.meta.url
      )
    ),
    "utf8"
  )
) as Readonly<Record<string, unknown>>;

// Tuesday 2026-12-01: 21:30 EST is off hours, 10:00 EST is market hours.
const OFF_HOURS = Date.parse("2026-12-02T02:30:00Z");
const MARKET_HOURS = Date.parse("2026-12-01T15:00:00Z");

const ok = (stdout: string): ProbeOutput => ({ code: 0, stderr: "", stdout });
const snapshot = (
  nowMs: number,
  orders: readonly unknown[] = []
): ProbeOutput =>
  ok(
    JSON.stringify({
      ...SAMPLE,
      generatedAt: nowMs / 1000,
      orders,
      ordersAsOf: nowMs / 1000,
    })
  );

/** Fixture answers of an idle QuantVPS: nothing in flight anywhere. */
const idle = (nowMs: number): Record<string, ProbeOutput> => ({
  [PROBES.brokerSnapshot]: snapshot(nowMs),
  [PROBES.bridgeConnections]: ok(""),
  [PROBES.nautilusClientIds]: ok("61 42\n"),
  [PROBES.nautilusOpenRisk]: ok(JSON.stringify({ working_opening_orders: [] })),
  [PROBES.nautilusReservations]: ok(JSON.stringify({ reservations: [] })),
  [PROBES.nautilusState]: ok(
    JSON.stringify({
      armed: false,
      kill_switch_active: false,
      schema: "vertex-exec-arm-read-v1",
    })
  ),
  [PROBES.orderIntents]: ok(""),
});

type Harness = Readonly<{
  calls: string[];
  io: SafeRestartIo;
  out: () => string;
  sleeps: number[];
}>;

const harness = (
  argv: readonly string[],
  options: Readonly<{
    answers?: (call: number, clock: number) => Record<string, ProbeOutput>;
    readText?: (path: string) => Promise<string>;
    restart?: ProbeOutput;
    start?: number;
    tick?: number;
  }> = {}
): Harness => {
  let clock = options.start ?? OFF_HOURS;
  const calls: string[] = [];
  const sleeps: number[] = [];
  let text = "";
  let round = 0;
  const restarts = new Set(
    Object.values(ENGINES).map((engine) => engine.restart)
  );
  const io: SafeRestartIo = {
    argv,
    env: {},
    now: () => {
      clock += options.tick ?? 0;
      return clock;
    },
    readText: options.readText ?? (() => Promise.resolve(CALENDAR)),
    remote: (command) => {
      calls.push(command);
      if (restarts.has(command))
        return Promise.resolve(options.restart ?? ok("done\n"));
      if (command === PROBES.brokerSnapshot) round += 1;
      const answer = (options.answers ?? ((_, now) => idle(now)))(round, clock)[
        command
      ];
      if (answer === undefined)
        throw new Error(`unexpected command ${command}`);
      return Promise.resolve(answer);
    },
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    stderr: { write: (chunk) => (text += chunk) },
    stdout: { write: (chunk) => (text += chunk) },
  };
  return { calls, io, out: () => text, sleeps };
};

const restartCalls = (calls: readonly string[]): readonly string[] =>
  calls.filter((command) => !Object.values(PROBES).includes(command as never));

describe("parseOptions", () => {
  it("reads the flags with their defaults", () => {
    expect(parseOptions(["--engine", "nautilus"])).toMatchObject({
      calendarPath: DEFAULT_CALENDAR,
      check: false,
      pollMs: 60_000,
      waitMs: 1_800_000,
    });
    expect(
      parseOptions([
        "--check",
        "--engine",
        "order-bridge",
        "--wait",
        "0",
        "--poll",
        "10",
        "--calendar",
        "/c",
      ])
    ).toMatchObject({
      calendarPath: "/c",
      check: true,
      pollMs: 10_000,
      waitMs: 0,
    });
  });

  it.each([
    [[], "--engine must name a known engine"],
    [["--engine", "ib-gateway"], "--engine must name a known engine"],
    [["--engine", "constructor"], "--engine must name a known engine"],
    [["--engine"], "unknown or incomplete argument: --engine"],
    [["--force"], "unknown or incomplete argument: --force"],
    [["--engine", "nautilus", "--wait", "-1"], "--wait must be 0-1440 minutes"],
    [
      ["--engine", "nautilus", "--wait", "1441"],
      "--wait must be 0-1440 minutes",
    ],
    [["--engine", "nautilus", "--poll", "5"], "--poll must be 10-3600 seconds"],
  ])("refuses %j", (argv, message) => {
    expect(parseOptions(argv)).toBe(message);
  });
});

describe("runSafeRestart", () => {
  it("prints usage and exits 2 on bad arguments", async () => {
    const h = harness(["--engine", "everything"]);
    expect(await runSafeRestart(h.io)).toBe(EXIT_USAGE);
    expect(h.out()).toContain(
      "usage: vertex-exec-restart --engine <nautilus|order-bridge>"
    );
    expect(h.calls).toEqual([]);
  });

  it.each(["nautilus", "order-bridge"])(
    "restarts an idle %s off hours",
    async (engine) => {
      const h = harness(["--engine", engine]);
      expect(await runSafeRestart(h.io)).toBe(EXIT_OK);
      expect(restartCalls(h.calls)).toEqual([ENGINES[engine]?.restart]);
      expect(h.out()).toContain(`RESTARTED: ${engine}`);
      expect(h.out()).not.toContain("BLOCKED");
    }
  );

  it("blocks in market hours without asking QuantVPS anything", async () => {
    const h = harness(["--engine", "nautilus", "--wait", "0"], {
      start: MARKET_HOURS,
    });
    expect(await runSafeRestart(h.io)).toBe(EXIT_BLOCKED);
    expect(h.calls).toEqual([]);
    expect(h.out()).toMatch(
      /NOT RESTARTED: nautilus: 1 reason\(s\):\n- NYSE trading day, 07:00-16:00/u
    );
  });

  it("blocks when the market window opens while the probes run", async () => {
    const h = harness(["--engine", "nautilus", "--wait", "0"], {
      start: Date.parse("2026-12-01T11:59:59Z"),
      tick: 400,
    });
    expect(await runSafeRestart(h.io)).toBe(EXIT_BLOCKED);
    expect(restartCalls(h.calls)).toEqual([]);
    expect(h.out()).toContain("BLOCKED time: NYSE trading day");
  });

  it("blocks on an order in flight and never restarts", async () => {
    const h = harness(["--engine", "nautilus", "--wait", "0"], {
      answers: (_, now) => ({
        ...idle(now),
        [PROBES.brokerSnapshot]: snapshot(now, [
          {
            ...((SAMPLE["orders"] as unknown[])[0] as object),
            clientId: 61,
            status: "Submitted",
            tif: "GTC",
          },
        ]),
        [PROBES.nautilusReservations]: ok(
          JSON.stringify({
            reservations: [
              { action: "SELL", client_id: 61, key: "61:7", quantity: "1" },
            ],
          })
        ),
      }),
    });
    expect(await runSafeRestart(h.io)).toBe(EXIT_BLOCKED);
    expect(restartCalls(h.calls)).toEqual([]);
    expect(h.out()).toContain("NOT RESTARTED: nautilus: 2 reason(s):");
    expect(h.out()).toContain("- working close 61:7: SELL 1");
    expect(h.out()).toContain(
      "- broker order AAPL STK BUY 10 LMT Submitted, tif GTC (client 61"
    );
    expect(h.out()).toContain("note: node disarmed, kill switch off");
  });

  it("blocks on a submitting order request to the bridge", async () => {
    const h = harness(["--engine", "order-bridge", "--wait", "0"], {
      answers: (_, now) => ({
        ...idle(now),
        [PROBES.bridgeConnections]: ok("0 0 a b\n"),
      }),
    });
    expect(await runSafeRestart(h.io)).toBe(EXIT_BLOCKED);
    expect(restartCalls(h.calls)).toEqual([]);
  });

  it("waits and checks again until the order is gone, then restarts", async () => {
    const h = harness(
      ["--engine", "order-bridge", "--wait", "5", "--poll", "60"],
      {
        answers: (round, now) => ({
          ...idle(now),
          [PROBES.orderIntents]: ok(round < 2 ? "vertex-abc pending\n" : ""),
        }),
      }
    );
    expect(await runSafeRestart(h.io)).toBe(EXIT_OK);
    expect(h.sleeps).toEqual([60_000, 60_000]);
    expect(h.out()).toContain("waiting 60 s, then checking again");
    expect(restartCalls(h.calls)).toEqual([ENGINES["order-bridge"]?.restart]);
  });

  it("gives up after --wait minutes with the reasons", async () => {
    const h = harness(
      ["--engine", "order-bridge", "--wait", "2", "--poll", "60"],
      {
        answers: (_, now) => ({
          ...idle(now),
          [PROBES.orderIntents]: ok("vertex-abc unknown\n"),
        }),
      }
    );
    expect(await runSafeRestart(h.io)).toBe(EXIT_BLOCKED);
    expect(h.sleeps).toEqual([60_000, 60_000]);
    expect(h.out()).toContain(
      "- order intent vertex-abc has an unknown outcome"
    );
  });

  it("--check reports and never restarts", async () => {
    const clear = harness(["--engine", "nautilus", "--check"]);
    expect(await runSafeRestart(clear.io)).toBe(EXIT_OK);
    expect(clear.out()).toContain(
      "CLEAR: nautilus may restart now (--check: nothing restarted)"
    );
    expect(restartCalls(clear.calls)).toEqual([]);
    const busy = harness(["--engine", "nautilus", "--check"], {
      start: MARKET_HOURS,
    });
    expect(await runSafeRestart(busy.io)).toBe(EXIT_BLOCKED);
    expect(busy.sleeps).toEqual([]);
  });

  it("fails closed when the calendar cannot be read in the 07:00-16:00 block", async () => {
    const h = harness(["--engine", "nautilus", "--wait", "0"], {
      readText: () => Promise.reject(new Error("ENOENT")),
      start: Date.parse("2026-11-26T15:00:00Z"),
    });
    expect(await runSafeRestart(h.io)).toBe(EXIT_BLOCKED);
    expect(h.out()).toContain(`cannot read ${DEFAULT_CALENDAR}: ENOENT`);
    const odd = harness(["--engine", "nautilus", "--wait", "0"], {
      readText: () => Promise.reject("gone"),
      start: Date.parse("2026-11-26T15:00:00Z"),
    });
    expect(await runSafeRestart(odd.io)).toBe(EXIT_BLOCKED);
    expect(odd.out()).toContain("gone");
  });

  it("exits 4 when the restart command fails", async () => {
    const failed = harness(["--engine", "nautilus"], {
      restart: { code: 1, stderr: "compose error\n", stdout: "" },
    });
    expect(await runSafeRestart(failed.io)).toBe(EXIT_RESTART_FAILED);
    expect(failed.out()).toContain(
      "RESTART FAILED: nautilus (exit 1)\ncompose error"
    );
    const lost = harness(["--engine", "nautilus"], {
      restart: { code: null, stderr: "", stdout: "" },
    });
    expect(await runSafeRestart(lost.io)).toBe(EXIT_RESTART_FAILED);
    expect(lost.out()).toContain("(exit timeout or signal)");
  });
});

describe("engine registry", () => {
  it("never touches the IB gateway and uses only read-only probes", () => {
    expect(ENGINES["nautilus"]?.restart).toContain("--no-deps");
    expect(ENGINES["nautilus"]?.restart).toMatch(/ nautilus-trader$/u);
    for (const probe of Object.values(PROBES)) {
      expect(probe).not.toMatch(
        /release|placeOrder|cancel|arm_cli|status\(|unlink|restart|INSERT|UPDATE|DELETE/iu
      );
    }
  });

  it("reads the arm state through arm-read with the legacy read as fallback", () => {
    expect(PROBES.nautilusState).toContain(
      "python -m nautilus.arm_gate arm-read --json"
    );
    expect(PROBES.nautilusState).toMatch(
      /arm-read --json 2>\/dev\/null \|\| docker exec \S+ python -c .*_read_record\(\)/u
    );
  });
});

describe("sshRemote", () => {
  it("uses ssh to quantvps by default", () => {
    expect(sshArgv({}, "true")).toEqual([
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "quantvps",
      "true",
    ]);
    expect(sshArgv({ VERTEX_EXEC_SSH: " sh  -c " }, "x")).toEqual([
      "sh",
      "-c",
      "x",
    ]);
  });

  it("runs the command through VERTEX_EXEC_SSH and returns its output", async () => {
    const remote = sshRemote({ VERTEX_EXEC_SSH: "sh -c" });
    expect(await remote("echo out; echo err >&2", 5000)).toEqual({
      code: 0,
      stderr: "err\n",
      stdout: "out\n",
    });
    expect((await remote("exit 3", 5000)).code).toBe(3);
  });

  it("reports a program that cannot start", async () => {
    const result = await sshRemote({ VERTEX_EXEC_SSH: "/nonexistent/ssh" })(
      "true",
      5000
    );
    expect(result.code).toBeNull();
    expect(result.stderr).toContain("ENOENT");
  });

  it("stops a command at the timeout", async () => {
    const result = await sshRemote({ VERTEX_EXEC_SSH: "sleep" })("5", 50);
    expect(result.code).not.toBe(0);
  });
});

describe("systemSafeRestartIo", () => {
  it("wires the process", async () => {
    const host = {
      argv: ["bun", "script", "--check"],
      env: { VERTEX_EXEC_SSH: "sh -c" },
      stderr: process.stderr,
      stdout: process.stdout,
    };
    const io = systemSafeRestartIo(host);
    expect(io.argv).toEqual(["--check"]);
    expect(io.env).toBe(host.env);
    expect(typeof io.now()).toBe("number");
    expect(await io.readText(DEFAULT_CALENDAR)).toBe(CALENDAR);
    await io.sleep(1);
    expect((await io.remote("exit 7", 5000)).code).toBe(7);
  });
});
