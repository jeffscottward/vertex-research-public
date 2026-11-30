// Read-only "no order in flight" checks for a Vertex exec engine restart (docs/exec-safe-restart.md).
// Each check reads the output of one read-only probe on QuantVPS and returns the reasons that block
// a restart. Output that cannot be read blocks too: an unknown state is never "no order".

import { z } from "zod";

export type ProbeOutput = Readonly<{
  code: number | null;
  stderr: string;
  stdout: string;
}>;

export type CheckResult = Readonly<{
  blocking: readonly string[];
  name: string;
  notes: readonly string[];
}>;

/** The broker snapshot must be at most this old (vertex-portfolio reads open orders every 15 s). */
const BROKER_MAX_AGE_SECONDS = 90;

/** The snapshot must be this fresh on this host's clock; also bounds rig/QuantVPS clock skew. */
const MAX_CLOCK_SKEW_SECONDS = 30;

/** IBKR order statuses after which the order no longer works. Inactive can be a hold: not final. */
const FINAL_ORDER_STATUSES: ReadonlySet<string> = new Set([
  "ApiCancelled",
  "Cancelled",
  "Filled",
]);

const shortText = (text: string): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}...` : flat;
};

const probeFailure = (name: string, output: ProbeOutput): string | null => {
  if (output.code === 0) return null;
  const said =
    shortText(output.stderr) || shortText(output.stdout) || "no output";
  return `${name}: probe failed (exit ${output.code ?? "timeout or signal"}): ${said}`;
};

const parseJson = <T>(
  name: string,
  output: ProbeOutput,
  schema: z.ZodType<T>
):
  | Readonly<{ error: string; ok: false }>
  | Readonly<{ ok: true; value: T }> => {
  const failed = probeFailure(name, output);
  if (failed !== null) return { error: failed, ok: false };
  let raw: unknown;
  try {
    raw = JSON.parse(output.stdout);
  } catch {
    return {
      error: `${name}: output is not JSON: ${shortText(output.stdout)}`,
      ok: false,
    };
  }
  const parsed = schema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : {
        error: `${name}: unexpected output shape: ${shortText(output.stdout)}`,
        ok: false,
      };
};

const blocked = (name: string, error: string): CheckResult => ({
  blocking: [`${error} (state unknown, counted as an order in flight)`],
  name,
  notes: [],
});

const ArmStatusSchema = z.object({
  armed: z.boolean(),
  detail: z.string().max(40).optional(),
  expires_at: z.string().max(40).nullable().optional(),
  kill_switch_active: z.boolean(),
  schema: z.literal("vertex-exec-arm-read-v1"),
});

const armNote = (arm: z.infer<typeof ArmStatusSchema>): string => {
  const kill = `kill switch ${arm.kill_switch_active ? "on" : "off"}`;
  if (arm.armed)
    return typeof arm.expires_at === "string"
      ? `node ARMED until ${arm.expires_at}, ${kill}`
      : `node ARMED, ${kill}`;
  return arm.detail === undefined
    ? `node disarmed, ${kill}`
    : `node disarmed (${arm.detail}), ${kill}`;
};

/** Engine state: the Nautilus arm gate answers. Arming itself never blocks and is never changed. */
export const checkEngineState = (output: ProbeOutput): CheckResult => {
  const name = "engine state (arm record read)";
  const result = parseJson(name, output, ArmStatusSchema);
  if (!result.ok) return blocked(name, result.error);
  return { blocking: [], name, notes: [armNote(result.value)] };
};

const IdText = z.union([z.string(), z.number()]).transform(String);

const ReservationsSchema = z.object({
  reservations: z.array(
    z.object({
      action: z.string(),
      client_id: IdText,
      key: z.string(),
      placed_at: z.number().nullable().optional(),
      quantity: z.string(),
    })
  ),
});

const placedAt = (seconds: number | null | undefined): string =>
  typeof seconds === "number" && Number.isFinite(seconds)
    ? new Date(seconds * 1000).toISOString()
    : "unknown time";

/** Engine order ledger: closes the arm gate placed that are not yet known to be final. */
export const checkCloseReservations = (output: ProbeOutput): CheckResult => {
  const name = "engine ledger: working closes (arm_gate reservations)";
  const result = parseJson(name, output, ReservationsSchema);
  if (!result.ok) return blocked(name, result.error);
  return {
    blocking: result.value.reservations.map(
      (item) =>
        `working close ${item.key}: ${item.action} ${item.quantity} (client ${item.client_id}, placed ${placedAt(item.placed_at)})`
    ),
    name,
    notes: [],
  };
};

const OpenRiskSchema = z.object({
  working_opening_orders: z.array(
    z.object({
      client_id: IdText,
      key: z.string(),
      placed_at: z.number().nullable().optional(),
      resolved: z.boolean(),
      symbol: z.string().optional(),
    })
  ),
});

/** Engine order ledger: opening orders the arm gate placed that are still working. */
export const checkOpenRisk = (output: ProbeOutput): CheckResult => {
  const name = "engine ledger: working opening orders (arm_gate open-risk)";
  const result = parseJson(name, output, OpenRiskSchema);
  if (!result.ok) return blocked(name, result.error);
  return {
    blocking: result.value.working_opening_orders
      .filter((entry) => !entry.resolved)
      .map(
        (entry) =>
          `working opening order ${entry.key} ${entry.symbol ?? "?"} (client ${entry.client_id}, placed ${placedAt(entry.placed_at)})`
      ),
    name,
    notes: [],
  };
};

const BrokerOrderSchema = z.object({
  action: z.string(),
  clientId: z.number().nullable(),
  orderType: z.string(),
  outsideRth: z.boolean(),
  permId: z.number().nullable(),
  qty: z.number().nullable(),
  secType: z.string(),
  status: z.string(),
  symbol: z.string(),
  tif: z.string(),
});

const BrokerSnapshotSchema = z.object({
  connected: z.boolean(),
  generatedAt: z.number(),
  orders: z.array(BrokerOrderSchema),
  ordersAsOf: z.number().nullable(),
  schema: z.literal("vertex-portfolio-snapshot-v1"),
  state: z.string(),
});

/**
 * Broker open orders (vertex-portfolio `reqAllOpenOrders`, every client, every session: regular,
 * pre-market, after-hours, DAY and GTC). An order blocks when it is not final and its client is one
 * of the engine's IBKR clients. `clientIds` null means the engine's clients are unknown: then every
 * working order blocks.
 */
export const checkBrokerOrders = (
  output: ProbeOutput,
  nowMs: number,
  clientIds: ReadonlySet<number> | null
): CheckResult => {
  const name = "broker open orders (vertex-portfolio)";
  const result = parseJson(name, output, BrokerSnapshotSchema);
  if (!result.ok) return blocked(name, result.error);
  const snapshot = result.value;
  if (snapshot.state !== "live" || !snapshot.connected) {
    return blocked(
      name,
      `${name}: IBKR session not live (state ${snapshot.state})`
    );
  }
  if (snapshot.ordersAsOf === null) {
    return blocked(name, `${name}: no open-order read yet`);
  }
  // Both times are QuantVPS clock times, so the age does not depend on the rig clock. The order
  // journal's 120 s window (engines.ts) is on the QuantVPS clock too.
  const age = snapshot.generatedAt - snapshot.ordersAsOf;
  if (age > BROKER_MAX_AGE_SECONDS || age < 0) {
    return blocked(
      name,
      `${name}: open orders read ${Math.round(age)} s before the snapshot (limit 0-${BROKER_MAX_AGE_SECONDS} s)`
    );
  }
  const skew = nowMs / 1000 - snapshot.generatedAt;
  if (Math.abs(skew) > MAX_CLOCK_SKEW_SECONDS) {
    return blocked(
      name,
      `${name}: snapshot time differs from this host's clock by ${Math.round(skew)} s (limit ${MAX_CLOCK_SKEW_SECONDS} s; check both clocks)`
    );
  }
  const working = snapshot.orders.filter(
    (order) => !FINAL_ORDER_STATUSES.has(order.status)
  );
  const mine = working.filter(
    (order) =>
      clientIds === null ||
      order.clientId === null ||
      clientIds.has(order.clientId)
  );
  const others = working.length - mine.length;
  return {
    blocking: mine.map(
      (order) =>
        `broker order ${order.symbol} ${order.secType} ${order.action} ${order.qty ?? "?"} ${order.orderType} ${order.status}, tif ${order.tif || "?"}${order.outsideRth ? ", outside regular hours" : ""} (client ${order.clientId ?? "unknown"}, permId ${order.permId ?? "?"})`
    ),
    name,
    notes: [
      ...(clientIds === null
        ? ["engine IBKR client ids unknown: every working order counts"]
        : []),
      ...(others > 0
        ? [
            `${others} working order(s) of other IBKR clients (not this engine) ignored`,
          ]
        : []),
    ],
  };
};

/** Open TCP connections to the order bridge: a placement request may be on its way to IBKR. */
export const checkBridgeConnections = (output: ProbeOutput): CheckResult => {
  const name = "order bridge requests (127.0.0.1:3470)";
  const failed = probeFailure(name, output);
  if (failed !== null) return blocked(name, failed);
  const count = output.stdout
    .split("\n")
    .filter((line) => line.trim() !== "").length;
  return {
    blocking:
      count === 0
        ? []
        : [
            `${count} open connection(s) to the order bridge: an order request may be in flight`,
          ],
    name,
    notes: [],
  };
};

const INTENT_LINE = /^([A-Za-z0-9._:-]{1,80}) (pending|unknown|recent)$/u;
const INTENT_STATE: Readonly<Record<string, string>> = {
  pending: "has no outcome yet (submitting)",
  recent:
    "was written in the last 120 s (the order may not be in the broker snapshot yet)",
  unknown: "has an unknown outcome (the order may have reached IBKR)",
};

/** Vertex order journal: order intents in flight, with an unknown outcome, or written just now. */
export const checkOrderIntents = (output: ProbeOutput): CheckResult => {
  const name = "order journal (Vertex order intents)";
  const failed = probeFailure(name, output);
  if (failed !== null) return blocked(name, failed);
  const lines = output.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const blocking: string[] = [];
  for (const line of lines) {
    const match = INTENT_LINE.exec(line);
    if (match === null)
      return blocked(name, `${name}: unexpected output: ${shortText(line)}`);
    blocking.push(
      `order intent ${match[1]} ${INTENT_STATE[match[2] as string]}`
    );
  }
  return {
    blocking,
    name,
    notes: [],
  };
};

/**
 * The engine's IBKR client ids from the probe line (blank fields are unset). Returns null when no
 * id can be read, so every working order counts.
 */
export const parseClientIds = (
  output: ProbeOutput,
  fixed: readonly number[]
): ReadonlySet<number> | null => {
  if (output.code !== 0) return null;
  const fields = output.stdout
    .trim()
    .split(/\s+/u)
    .filter((field) => field !== "");
  if (fields.length === 0 || fields.some((field) => !/^\d{1,9}$/u.test(field)))
    return null;
  return new Set([...fixed, ...fields.map(Number)]);
};
