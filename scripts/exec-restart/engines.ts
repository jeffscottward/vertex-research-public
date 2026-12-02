// The Vertex exec engines that scripts/vertex-exec-restart.ts may restart, with their read-only
// in-flight probes and their one restart command (docs/exec-safe-restart.md). Every probe is a
// shell command run on QuantVPS over ssh. Probes only read: none places, changes or cancels an
// order, arms or disarms, or changes a risk setting.

import {
  type CheckResult,
  checkBridgeConnections,
  checkBrokerOrders,
  checkCloseReservations,
  checkEngineState,
  checkOpenRisk,
  checkOrderIntents,
  type ProbeOutput,
  parseClientIds,
} from "./inflight.ts";

export type Remote = (command: string) => Promise<ProbeOutput>;

export type EngineSpec = Readonly<{
  description: string;
  /** Runs every read-only check of this engine. */
  inspect: (
    remote: Remote,
    nowMs: () => number
  ) => Promise<readonly CheckResult[]>;
  name: string;
  /** The one command that restarts the engine (and nothing else). */
  restart: string;
}>;

const NAUTILUS_PROJECT = "ibkr-nautilus-exec-node";
const NAUTILUS_CONTAINER = `${NAUTILUS_PROJECT}-nautilus-trader-1`;
/** Nautilus owns IBKR client ids 61-62 (runtime/docker-compose.yml). */
const NAUTILUS_FIXED_CLIENT_IDS: readonly number[] = [61, 62];
/** The order bridge places through IBKR client id 211 (docs/vertex-orders.md). */
const ORDER_BRIDGE_CLIENT_IDS: ReadonlySet<number> = new Set([211]);

const inNautilus = (args: string): string =>
  `docker exec ${NAUTILUS_CONTAINER} ${args}`;

// The arm read of a node image from before the signed arm record (no `arm_gate arm-read`). It runs
// only when `arm-read` fails; on a current image it fails too (`_read_record` is gone), so the check
// is blocked. Remove LEGACY_ARM_READ once the signed arm record runs on the trading host.
const LEGACY_ARM_READ =
  'python -c \'import json;from nautilus.arm_gate import gate_from_env;g=gate_from_env();r,d=g._read_record();k=g._kill_switch_active();print(json.dumps({"schema":"vertex-exec-arm-read-v1","armed":r is not None and not k,"kill_switch_active":k}))\'';

export const PROBES = {
  bridgeConnections: "ss -Htn state established '( sport = :3470 )'",
  // vertex-portfolio reads the token from its own env file; the token never leaves QuantVPS.
  brokerSnapshot:
    'python3 -c \'import re,urllib.request;t=re.search(r"^VERTEX_STATUS_TOKEN=(.*)$",open("/opt/vertex-status/token.env").read(),re.M).group(1).strip();print(urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8792/vertex-portfolio/v1/snapshot",headers={"Authorization":"Bearer "+t}),timeout=10).read().decode())\'',
  nautilusClientIds: inNautilus(
    "sh -c 'echo \"$IBKR_CLIENT_ID $SYNTHETIC_STOP_CLIENT_ID\"'"
  ),
  nautilusOpenRisk: inNautilus("python -m nautilus.arm_gate open-risk --json"),
  nautilusReservations: inNautilus(
    "python -m nautilus.arm_gate reservations --json"
  ),
  // A pure read of the signed arm record, the void marks and the kill switch (`arm_gate arm-read`
  // calls the gate's status() and writes nothing), with the legacy read as fallback.
  nautilusState: `${inNautilus("python -m nautilus.arm_gate arm-read --json")} 2>/dev/null || ${inNautilus(LEGACY_ARM_READ)}`,
  // One line "<orderRef> <pending|unknown|recent>" per Vertex order ref of the last 7 days whose last
  // row (packages/db/src/server/order-intents.ts; on a time tie the intent row counts as last) is an
  // intent without outcome, an unknown or unrecognised outcome, or any row of the last 120 s: a
  // fresh "placed" order may not be in the broker snapshot yet (it may be up to 90 s old).
  orderIntents:
    "docker exec -i vertex-postgres psql -U postgres -d vertex_research_development -X -A -t -v ON_ERROR_STOP=1 -c \"SELECT entity_id || ' ' || CASE WHEN action = 'vertex.order.intent' THEN 'pending' WHEN outcome IS NULL OR outcome NOT IN ('placed', 'open', 'position-changed', 'not-found', 'refused', 'not-taken') THEN 'unknown' ELSE 'recent' END FROM (SELECT DISTINCT ON (entity_id) entity_id, action, created_at, metadata->>'outcome' AS outcome FROM audit_records WHERE entity_type = 'vertex_order' AND action IN ('vertex.order.intent', 'vertex.order.result', 'vertex.order.reconciled') AND created_at >= now() - interval '7 days' ORDER BY entity_id, created_at DESC, (action = 'vertex.order.intent') DESC) last WHERE action = 'vertex.order.intent' OR outcome IS NULL OR outcome NOT IN ('placed', 'open', 'position-changed', 'not-found', 'refused', 'not-taken') OR created_at > now() - interval '120 seconds' ORDER BY entity_id\"",
} as const;

const nautilus: EngineSpec = {
  description: `Nautilus node (container ${NAUTILUS_CONTAINER}, IBKR clients 61-62 and the synthetic stop client)`,
  inspect: async (remote, nowMs) => {
    const [ids, state, reservations, openRisk] = await Promise.all([
      remote(PROBES.nautilusClientIds),
      remote(PROBES.nautilusState),
      remote(PROBES.nautilusReservations),
      remote(PROBES.nautilusOpenRisk),
    ]);
    // Read the broker last, so its snapshot is the newest data the decision uses.
    const broker = await remote(PROBES.brokerSnapshot);
    return [
      checkEngineState(state),
      checkCloseReservations(reservations),
      checkOpenRisk(openRisk),
      checkBrokerOrders(
        broker,
        nowMs(),
        parseClientIds(ids, NAUTILUS_FIXED_CLIENT_IDS)
      ),
    ];
  },
  name: "nautilus",
  // Recreates only nautilus-trader from its current image; --no-deps never touches ib-gateway.
  restart: `cd /opt/vertex-exec-node && docker compose -p ${NAUTILUS_PROJECT} up -d --no-build --no-deps --force-recreate nautilus-trader`,
};

const orderBridge: EngineSpec = {
  description:
    "Vertex order bridge (vertex-order-bridge.service, IBKR client 211)",
  inspect: async (remote, nowMs) => {
    const [connections, intents] = await Promise.all([
      remote(PROBES.bridgeConnections),
      remote(PROBES.orderIntents),
    ]);
    const broker = await remote(PROBES.brokerSnapshot);
    return [
      checkBridgeConnections(connections),
      checkOrderIntents(intents),
      checkBrokerOrders(broker, nowMs(), ORDER_BRIDGE_CLIENT_IDS),
    ];
  },
  name: "order-bridge",
  restart: "systemctl restart vertex-order-bridge.service",
};

export const ENGINES: Readonly<Record<string, EngineSpec>> = {
  nautilus,
  "order-bridge": orderBridge,
};
