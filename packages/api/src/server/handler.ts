import { AGENT_API_KEY_HEADER } from "@darkfactory/auth/types";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";

import { agentViewerReadOnlyInterceptor } from "./agent-viewer.ts";
import type { ApiContext } from "./context.ts";
import { guestAccessInterceptor } from "./guest-access.ts";
import { procedureTelemetryInterceptor } from "./observability.ts";
import { appRouter } from "./router.ts";

export const ORPC_RPC_PREFIX = "/api/orpc";
export const ORPC_OPENAPI_PREFIX = "/api/openapi";

// Agent API keys may call ONLY these router roots. Every other procedure
// (including agentApiKeys.* key management) rejects a request carrying
// x-api-key before its own middleware runs, even if a session cookie is also
// present. Session-only requests are unaffected.
export const AGENT_API_KEY_PROCEDURE_ROOTS: readonly string[] = Object.freeze([
  "agentOps",
  "papers",
  "strategyLibrary",
  "marketData",
  "backtestRuns",
  "todos",
  "priceAlerts",
  "agentModelRuns",
  "openbb",
  "lseData",
]);

// Single procedures outside those roots that keys may call. The Autopilot scheduler ticks running
// campaigns with an operator write key; every other autopilot.* procedure stays session-only. The
// sector rotation scheduler collects and records chat delivery results with a write key, and research agents read the snapshot with a
// read key; sectorRotation.map stays session-only. The click-log CLI (scripts/vertex-click-log.ts)
// reads clicks with an operator key; clickLog.record stays session-only, so a key never writes
// clicks for a user. The pick-list importer (scripts/vertex-pick-lists.ts) stores snapshots and
// refreshes an owned list bucket (pickLists.syncBucket; owner decision 2026-12-17, owner Discord
// message (private)) with an operator write key, and research agents read lists, screens and the
// buy proposal with a read key; read keys cannot call import or syncBucket, and syncBucket updates
// only a basket owned by that pick list (CONFLICT on any other symbol). The flow timer (infra/flow/quant-vps) samples with a write
// key (flow.collect) and research agents read flow.snapshot and flow.control with a read key.
// openbb.* is a root: the OpenBB tick (scripts/openbb/tick.ts) writes ingest and recordRun with a
// write key, and research agents read the other openbb.* procedures with a read key.
// The breadth-90 rig tick pushes sessions with a write key (breadth90.collect) and research agents
// read the signal with a read key (breadth90.get).
// Research agents read the /markets seasonal and volatility readouts with a read key
// (marketReadouts.get).
// The market-notes rig intake stores a note, records claim checks and reviews a note with a write
// key (marketNotes.add, recordChecks, review), and research agents read notes with a read key
// (marketNotes.list, marketNotes.get).
// The go-live draft generator on the rig stores its candidates with a write key
// (goLiveDrafts.collect) and agents read the queue with a read key (goLiveDrafts.queue), which
// never shows the account value or a sized order to a key; goLiveDrafts.approve and
// goLiveDrafts.reject stay session-only, so a key never decides a draft.
// The engine comparison driver (scripts/engine-comparison-driver) asks for its fixed instant
// backtests with an operator write key (instantBacktest.run, research only, no order path);
// instantBacktest.series and instantBacktest.universes stay session-only. Since 2026-11-22 (owner
// decision, card vertex-bearish-put-spread-backtest) it also asks for two Academy option backtests
// (academy.backtest, research only, no order path); the other academy.* procedures stay session-only.
// The research screen timer on QuantVPS works one share of a run per call with a write key
// (researchScreen.tick, research only, no order path); researchScreen.status stays session-only.
// The whole-market valuation scan collector stores its daily run with a write key
// (valuationScan.collect) and research agents read the scan with a read key (valuationScan.list).
// Research agents read the congress trade feed with a read key (congressTrades.feed, MCP tool
// openbb_congress_trades); it only reads Postgres. They read the smart money ranking the same way
// (smartMoney.ranking, MCP tool openbb_smart_money_ranking).
// The option-chain collector reads live chains (optionsChain.expiries, optionsChain.chain) and
// stores snapshots with a write key (optionsChain.ingestSnapshot), and research agents read
// stored snapshots with a read key (optionsChain.snapshot).
// Research agents read the unified market regime view with a read key (marketRegime.get, research
// only: Postgres and loopback reads, no order path).
// The scheduled JEV verdict refresh timer (infra/jev-verdict, scripts/jev/refresh-active.ts)
// refreshes active Go-Live symbols with an operator write key (jevVerdict.refresh; not in
// AGENT_API_KEY_READ_PROCEDURES). Only public daily price features leave the server, and the
// server enforces per-symbol and hourly call limits. jevVerdict.get stays session-only.
// systemStatus.overview is not a key path: no script or MCP tool reads it, and its payload holds
// the rig unit names, the IBKR gateway state and the account mode. It answers operator sessions
// and read-only agent viewer sessions only.
export const AGENT_API_KEY_PROCEDURE_PATHS: readonly string[] = Object.freeze([
  "autopilot.campaigns.tick",
  "collectorJobs.enqueue",
  "collectorJobs.latest",
  "sectorBreadth.calendar",
  "sectorBreadth.collect",
  "sectorRotation.collect",
  "sectorRotation.recordChatDelivery",
  "sectorRotation.snapshot",
  "clickLog.query",
  "pickLists.import",
  "pickLists.list",
  "pickLists.proposal",
  "pickLists.screen",
  "pickLists.syncBucket",
  "flow.collect",
  "flow.snapshot",
  "flow.control",
  "flow.events",
  "flow.optionPrints",
  "connectivity.health",
  "connectivity.checkAlerts",
  "connectivity.recordAlertChat",
  "marginAlert.check",
  "marginAlert.recordChat",
  "breadth90.collect",
  "breadth90.get",
  "marketReadouts.get",
  "goLiveDrafts.collect",
  "goLiveDrafts.queue",
  "jevVerdict.refresh",
  "instantBacktest.run",
  "academy.backtest",
  "marketNotes.add",
  "marketNotes.get",
  "marketNotes.list",
  "marketNotes.recordChecks",
  "marketNotes.review",
  "researchScreen.tick",
  "valuationScan.collect",
  "valuationScan.list",
  "congressTrades.feed",
  "smartMoney.ranking",
  "marketRegime.get",
  "optionsChain.expiries",
  "optionsChain.chain",
  "optionsChain.ingestSnapshot",
  "optionsChain.snapshot",
  "agentProduction.alerts.listRules",
  "agentProduction.alerts.listEvents",
  "agentProduction.alerts.evaluateNow",
  "agentProduction.rollouts.list",
  "agentProduction.rollouts.assign",
  "agentProduction.rollouts.compare",
  "agentProduction.steering.list",
  "agentProduction.steering.send",
  "agentProduction.steering.acknowledge",
  "agentProduction.steering.supersede",
  "agentProduction.memory.list",
  "agentProduction.memory.upsert",
  "dailyRedeployment.latest",
  "dailyRedeployment.ingest",
]);

export const isAgentApiKeyProcedurePath = (
  path: readonly string[]
): boolean => {
  const [root] = path;
  return (
    (path.length > 1 &&
      root !== undefined &&
      AGENT_API_KEY_PROCEDURE_ROOTS.includes(root)) ||
    AGENT_API_KEY_PROCEDURE_PATHS.includes(path.join("."))
  );
};

type ScopeInterceptorOptions = Readonly<{
  context: ApiContext;
  path: readonly string[];
  next: () => Promise<unknown>;
}>;

export const agentApiKeyScopeInterceptor = (
  options: ScopeInterceptorOptions
): Promise<unknown> => {
  if (
    options.context.agentApiKeyPresented === true &&
    !isAgentApiKeyProcedurePath(options.path)
  ) {
    return Promise.reject(
      new ORPCError("FORBIDDEN", {
        message: `API keys may call only ${AGENT_API_KEY_PROCEDURE_ROOTS.map((root) => `${root}.*`).join(", ")} procedures, and ${AGENT_API_KEY_PROCEDURE_PATHS.join(", ")}`,
      })
    );
  }
  return options.next();
};

const rpcHandler = new RPCHandler(appRouter, {
  clientInterceptors: [
    procedureTelemetryInterceptor,
    agentApiKeyScopeInterceptor,
    guestAccessInterceptor,
    agentViewerReadOnlyInterceptor,
  ],
});
const openApiHandler = new OpenAPIHandler(appRouter, {
  clientInterceptors: [
    procedureTelemetryInterceptor,
    agentApiKeyScopeInterceptor,
    guestAccessInterceptor,
    agentViewerReadOnlyInterceptor,
  ],
});

const notFound = (): Response => new Response("Not Found", { status: 404 });

const decodePathSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

// Applies to both transports, not just the currently mounted web RPC adapter.
// Never inspect or duplicate body bytes while enforcing private cache policy.
export const researchChatResponse = (
  request: Request,
  response: Response
): Response => {
  const path = new URL(request.url).pathname
    .split("/")
    .map(decodePathSegment)
    .join("/")
    .split("/");
  const isPrivateVertexPath =
    path[3] === "vertex" &&
    ["researchChat", "research-chat", "viewerGrants", "viewer-grants"].includes(
      path[4] ?? ""
    );
  const isPrivateDailyRedeploymentPath =
    path[3] === "dailyRedeployment" || path[3] === "daily-redeployment";
  if (
    path[1] !== "api" ||
    !["orpc", "openapi"].includes(path[2] ?? "") ||
    !(isPrivateVertexPath || isPrivateDailyRedeploymentPath)
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store, max-age=0");
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
  headers.set("Expires", "0");
  headers.set("Referrer-Policy", "no-referrer");
  headers.delete("ETag");
  headers.delete("Last-Modified");
  const vary = headers.get("Vary");
  if (vary !== "*") {
    const names = new Map(
      (vary ?? "")
        .split(",")
        .map((name) => [name.trim().toLowerCase(), name.trim()] as const)
        .filter(([key]) => key.length > 0)
    );
    names.set("cookie", "Cookie");
    names.set("authorization", "Authorization");
    headers.set("Vary", [...names.values()].join(", "));
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};

export const handleApiRequest = async (
  request: Request,
  context: ApiContext
): Promise<Response> => {
  const result = await rpcHandler.handle(request, {
    // The flag always reflects the actual request, whatever the caller-built context says.
    context: {
      ...context,
      agentApiKeyPresented: request.headers.has(AGENT_API_KEY_HEADER),
    },
    prefix: ORPC_RPC_PREFIX,
  });
  return researchChatResponse(
    request,
    result.matched ? result.response : notFound()
  );
};

export const handleOpenApiRequest = async (
  request: Request,
  context: ApiContext
): Promise<Response> => {
  const result = await openApiHandler.handle(request, {
    context: {
      ...context,
      agentApiKeyPresented: request.headers.has(AGENT_API_KEY_HEADER),
    },
    prefix: ORPC_OPENAPI_PREFIX,
  });
  return researchChatResponse(
    request,
    result.matched ? result.response : notFound()
  );
};
