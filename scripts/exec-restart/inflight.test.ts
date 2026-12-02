import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  checkBridgeConnections,
  checkBrokerOrders,
  checkCloseReservations,
  checkEngineState,
  checkOpenRisk,
  checkOrderIntents,
  type ProbeOutput,
  parseClientIds,
} from "./inflight.ts";

const ok = (stdout: string): ProbeOutput => ({ code: 0, stderr: "", stdout });
const json = (value: unknown): ProbeOutput => ok(JSON.stringify(value));
const UNKNOWN = /state unknown, counted as an order in flight\)$/u;

// The cross-language contract fixture of vertex-portfolio (two working AAPL orders of client 1).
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
) as Readonly<Record<string, unknown>> & {
  orders: Readonly<Record<string, unknown>>[];
};
const NOW_MS = (SAMPLE["ordersAsOf"] as number) * 1000 + 5000;

describe("probe output that cannot be read blocks", () => {
  it.each([
    [
      { code: 1, stderr: "Error: No such container", stdout: "" },
      /probe failed \(exit 1\): Error: No such container/u,
    ],
    [
      { code: null, stderr: "", stdout: "" },
      /probe failed \(exit timeout or signal\): no output/u,
    ],
    [
      { code: 2, stderr: "", stdout: '{"error":"x"}' },
      /probe failed \(exit 2\): \{"error":"x"\}/u,
    ],
    [ok("not json"), /output is not JSON: not json/u],
    [json({ schema: "other" }), /unexpected output shape/u],
  ])("engine state %#", (output, message) => {
    const result = checkEngineState(output);
    expect(result.blocking).toHaveLength(1);
    expect(result.blocking[0]).toMatch(message);
    expect(result.blocking[0]).toMatch(UNKNOWN);
  });

  it("cuts long output", () => {
    const [reason] = checkEngineState(ok("x".repeat(500))).blocking;
    expect(reason).toContain(`${"x".repeat(200)}...`);
  });

  it.each([
    checkCloseReservations,
    checkOpenRisk,
    checkBridgeConnections,
    checkOrderIntents,
    (output: ProbeOutput) => checkBrokerOrders(output, NOW_MS, null),
  ])("check %#", (check) => {
    expect(
      check({ code: 255, stderr: "ssh: connect failed", stdout: "" })
        .blocking[0]
    ).toMatch(UNKNOWN);
  });
});

describe("engine state", () => {
  it("reports the arm state as a note and never blocks on it", () => {
    const status = {
      armed: false,
      kill_switch_active: false,
      schema: "vertex-exec-arm-read-v1",
    };
    expect(checkEngineState(json(status))).toMatchObject({
      blocking: [],
      notes: ["node disarmed, kill switch off"],
    });
    expect(
      checkEngineState(
        json({ ...status, armed: true, kill_switch_active: true })
      ).notes
    ).toEqual(["node ARMED, kill switch on"]);
  });

  it("accepts detail and expires_at and notes ARMED until", () => {
    const status = {
      armed: true,
      detail: "armed",
      expires_at: "2026-12-07T09:00:00Z",
      kill_switch_active: false,
      schema: "vertex-exec-arm-read-v1",
    };
    expect(checkEngineState(json(status))).toMatchObject({
      blocking: [],
      notes: ["node ARMED until 2026-12-07T09:00:00Z, kill switch off"],
    });
    expect(
      checkEngineState(
        json({
          ...status,
          armed: false,
          detail: "arm_record_expired",
          expires_at: null,
          kill_switch_active: true,
        })
      ).notes
    ).toEqual(["node disarmed (arm_record_expired), kill switch on"]);
    expect(
      checkEngineState(json({ ...status, expires_at: null })).notes
    ).toEqual(["node ARMED, kill switch off"]);
  });

  it("is blocked when arm-read prints the exit-3 error and the legacy read fails", () => {
    const result = checkEngineState({
      code: 1,
      stderr:
        "AttributeError: 'ArmGate' object has no attribute '_read_record'",
      stdout: '{"error":"arm_read_failed"}\n',
    });
    expect(result.blocking).toHaveLength(1);
    expect(result.blocking[0]).toMatch(UNKNOWN);
    expect(result.notes).toEqual([]);
  });
});

describe("engine order ledger", () => {
  it("blocks on every working close", () => {
    expect(checkCloseReservations(json({ reservations: [] })).blocking).toEqual(
      []
    );
    const result = checkCloseReservations(
      json({
        reservations: [
          {
            action: "SELL",
            client_id: 61,
            key: "61:7",
            placed_at: 1_800_000_000,
            quantity: "2",
          },
          { action: "BUY", client_id: "42", key: "42:9", quantity: "1" },
        ],
      })
    );
    expect(result.blocking).toEqual([
      "working close 61:7: SELL 2 (client 61, placed 2027-01-15T08:00:00.000Z)",
      "working close 42:9: BUY 1 (client 42, placed unknown time)",
    ]);
  });

  it("blocks on working opening orders that are not resolved", () => {
    const result = checkOpenRisk(
      json({
        working_opening_orders: [
          {
            client_id: 61,
            key: "61:1",
            placed_at: 1_800_000_000,
            resolved: false,
            symbol: "SPY",
          },
          { client_id: 61, key: "61:2", resolved: true, symbol: "QQQ" },
          { client_id: 62, key: "62:3", placed_at: null, resolved: false },
        ],
      })
    );
    expect(result.blocking).toEqual([
      "working opening order 61:1 SPY (client 61, placed 2027-01-15T08:00:00.000Z)",
      "working opening order 62:3 ? (client 62, placed unknown time)",
    ]);
  });
});

describe("broker open orders", () => {
  it("blocks on working orders of the engine's clients, GTC and outside regular hours included", () => {
    const orders = [
      ...SAMPLE.orders,
      {
        ...SAMPLE.orders[0],
        clientId: 61,
        outsideRth: true,
        permId: 900,
        qty: null,
        status: "PreSubmitted",
        tif: "GTC",
      },
      {
        ...SAMPLE.orders[0],
        clientId: 61,
        permId: null,
        status: "Filled",
        tif: "",
      },
      {
        ...SAMPLE.orders[0],
        clientId: 61,
        permId: null,
        status: "Inactive",
        tif: "",
      },
      { ...SAMPLE.orders[0], clientId: null, status: "ApiPending" },
    ];
    const result = checkBrokerOrders(
      json({ ...SAMPLE, orders }),
      NOW_MS,
      new Set([61])
    );
    expect(result.blocking).toEqual([
      "broker order AAPL STK BUY ? LMT PreSubmitted, tif GTC, outside regular hours (client 61, permId 900)",
      "broker order AAPL STK BUY 10 LMT Inactive, tif ? (client 61, permId ?)",
      "broker order AAPL STK BUY 10 LMT ApiPending, tif DAY (client unknown, permId 501)",
    ]);
    expect(result.notes).toEqual([
      "2 working order(s) of other IBKR clients (not this engine) ignored",
    ]);
  });

  it("is clear when no working order belongs to the engine", () => {
    expect(
      checkBrokerOrders(json(SAMPLE), NOW_MS, new Set([211]))
    ).toMatchObject({
      blocking: [],
      notes: [
        "2 working order(s) of other IBKR clients (not this engine) ignored",
      ],
    });
    expect(
      checkBrokerOrders(json({ ...SAMPLE, orders: [] }), NOW_MS, new Set([211]))
    ).toMatchObject({
      blocking: [],
      notes: [],
    });
  });

  it("counts every working order when the engine's clients are unknown", () => {
    const result = checkBrokerOrders(json(SAMPLE), NOW_MS, null);
    expect(result.blocking).toHaveLength(2);
    expect(result.notes).toEqual([
      "engine IBKR client ids unknown: every working order counts",
    ]);
  });

  it.each([
    [
      { ...SAMPLE, state: "disconnected" },
      NOW_MS,
      /IBKR session not live \(state disconnected\)/u,
    ],
    [
      { ...SAMPLE, connected: false },
      NOW_MS,
      /IBKR session not live \(state live\)/u,
    ],
    [{ ...SAMPLE, ordersAsOf: null }, NOW_MS, /no open-order read yet/u],
    [
      { ...SAMPLE, generatedAt: 1_800_000_091 },
      NOW_MS + 91_000,
      /open orders read 91 s before the snapshot \(limit 0-90 s\)/u,
    ],
    [
      { ...SAMPLE, generatedAt: 1_799_999_999 },
      NOW_MS,
      /open orders read -1 s before the snapshot/u,
    ],
    [
      SAMPLE,
      NOW_MS + 30_000,
      /differs from this host's clock by 35 s \(limit 30 s/u,
    ],
    [SAMPLE, NOW_MS - 40_000, /differs from this host's clock by -35 s/u],
  ])("blocks on a snapshot it cannot trust %#", (snapshot, now, message) => {
    const [reason] = checkBrokerOrders(
      json(snapshot),
      now,
      new Set([61])
    ).blocking;
    expect(reason).toMatch(message);
    expect(reason).toMatch(UNKNOWN);
  });
});

describe("order bridge requests", () => {
  it("blocks while a connection to the bridge is open", () => {
    expect(checkBridgeConnections(ok("\n")).blocking).toEqual([]);
    expect(
      checkBridgeConnections(
        ok(
          "0 0 127.0.0.1:3470 127.0.0.1:5000\n0 0 127.0.0.1:3470 127.0.0.1:5001\n"
        )
      ).blocking
    ).toEqual([
      "2 open connection(s) to the order bridge: an order request may be in flight",
    ]);
  });
});

describe("order journal", () => {
  it("blocks on intents in flight, with an unknown outcome, or written just now", () => {
    expect(checkOrderIntents(ok("")).blocking).toEqual([]);
    expect(
      checkOrderIntents(
        ok("vertex-a1 pending\n vertex-b2 unknown \nvertex-c3 recent\n")
      ).blocking
    ).toEqual([
      "order intent vertex-a1 has no outcome yet (submitting)",
      "order intent vertex-b2 has an unknown outcome (the order may have reached IBKR)",
      "order intent vertex-c3 was written in the last 120 s (the order may not be in the broker snapshot yet)",
    ]);
  });

  it("blocks on output that is not a list of order refs", () => {
    expect(
      checkOrderIntents(ok("ERROR: relation does not exist")).blocking[0]
    ).toMatch(UNKNOWN);
    expect(checkOrderIntents(ok("vertex-a1")).blocking[0]).toMatch(UNKNOWN);
  });
});

describe("parseClientIds", () => {
  it("adds the read ids to the fixed ones", () => {
    expect([...(parseClientIds(ok("61 42\n"), [61, 62]) ?? [])].sort()).toEqual(
      [42, 61, 62]
    );
    expect([...(parseClientIds(ok(" 42\n"), [61]) ?? [])].sort()).toEqual([
      42, 61,
    ]);
  });

  it("returns null when no id can be read", () => {
    expect(
      parseClientIds({ code: 1, stderr: "", stdout: "61 42" }, [61])
    ).toBeNull();
    expect(parseClientIds(ok("  \n"), [61])).toBeNull();
    expect(parseClientIds(ok("61 abc"), [61])).toBeNull();
  });
});
