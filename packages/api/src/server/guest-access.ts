import { AuthAuthorizationError } from "@darkfactory/auth/types";
import { ORPCError } from "@orpc/server";

import type { ApiContext } from "./context.ts";

// Isolated Guest role (owner decision 2026-12-20, owner Discord message (private)).
// Fail-closed allowlist: a session with `role === "guest"` may call ONLY general
// market data, public research/chart/screener/macro/flow reads, and strictly
// user-scoped isolated paper/session reads listed in GUEST_ALLOWED_PROCEDURES.
// Every other procedure — including all live portfolio, IBKR account, trade history,
// redeployment, order draft, execution, arming, recovery, admin, operator, agent,
// assistant, personal note, and mutation endpoints — is refused with 403 FORBIDDEN
// before its own middleware or handler runs.

export const GUEST_ACCESS_DENIED_MESSAGE =
  "Guest account access is limited to general market data and isolated paper views";

export const GUEST_ALLOWED_PROCEDURES: ReadonlySet<string> = new Set([
  // General market data, bars, ticks, depth, and options chains/analytics
  "marketData.bars",
  "marketData.depth",
  "marketData.ticks",
  "optionsChain.chain",
  "optionsChain.expectedMove",
  "optionsChain.expiries",
  "optionsChain.snapshot",
  "optionsChain.spread",
  "optionsAnalytics.greekHeatmap",
  "optionsAnalytics.snapshot",

  // Public market context, health, regime, volatility, breadth, macro, and sectors
  "breadth90.get",
  "crossAsset.get",
  "economicDashboard.get",
  "ibkrMonitor.volatility",
  "macroReentry.get",
  "macroSentiment.get",
  "marketContext.get",
  "marketHealth.snapshot",
  "marketReadouts.get",
  "marketRegime.get",
  "sectorBreadth.calendar",
  "sectorRotation.map",
  "sectorRotation.snapshot",

  // Public order flow and day-trading market readouts (read-only; never flow.collect)
  "dayTrading.snapshot",
  "flow.control",
  "flow.events",
  "flow.hedgingPressure",
  "flow.liquidityHeatmap",
  "flow.liveDom",
  "flow.liveDomStream",
  "flow.offExchangeLevels",
  "flow.optionBubbles",
  "flow.optionPrints",
  "flow.putCallRatio",
  "flow.snapshot",
  "flow.strikeHeatmap",
  "flow.tapeSpeed",
  "flow.tradeBubbles",

  // Public screeners, smart money, OpenBB, LSE Data, and Quant Lab (read-only)
  "congressTrades.feed",
  "lseData.candles",
  "lseData.estimate",
  "lseData.factors",
  "lseData.macro",
  "lseData.markets",
  "lseData.optionsChain",
  "lseData.optionsFlow",
  "lseData.overview",
  "lseData.pairs",
  "lseData.preview",
  "lseData.reference",
  "lseData.status",
  "openbb.aisVessels",
  "openbb.changes13f",
  "openbb.cot",
  "openbb.dividends",
  "openbb.events",
  "openbb.factors",
  "openbb.fundamentals",
  "openbb.insiderClusters",
  "openbb.ivHistory",
  "openbb.macro",
  "openbb.priceFreshness",
  "openbb.sec",
  "openbb.shorts",
  "openbb.status",
  "openbb.volContext",
  "quantLab.list",
  "quantLab.roadmapRiskReport",
  "researchLenses.deepValue",
  "researchLenses.deepValueScore",
  "researchLenses.rotationMatrix",
  "researchLenses.valuationScreen",
  "researchLenses.week52Screen",
  "smartMoney.ranking",
  "smartMoney.unusualActivity",

  // Strictly user-scoped isolated paper & session views (keyed by principal.userId)
  "account.profile.get",
  "dashboard.summary",
  "paperOrders.status",
  "preferences.get",
  "preferences.theme.get",
  "preferences.theme.update",
]);

export const isGuestAllowedProcedure = (path: readonly string[]): boolean =>
  GUEST_ALLOWED_PROCEDURES.has(path.join("."));

type GuestInterceptorOptions = Readonly<{
  context: ApiContext;
  path: readonly string[];
  next: () => Promise<unknown>;
}>;

// Transports/procedures that never authenticate via a browser session cookie:
// - `vertexWorker.*`: authenticates solely via worker bearer tokens.
// - `contact.submit`: public unauthenticated contact form with zero account data.
// - `agentApiKeyPresented === true`: authenticates solely via x-api-key (cookies ignored;
//   agentKeyOwner also rejects guest owners).
const skipsBrowserSessionCheck = (
  context: ApiContext,
  path: readonly string[]
): boolean =>
  context.agentApiKeyPresented === true ||
  path[0] === "vertexWorker" ||
  (path[0] === "contact" && path[1] === "submit");

// Runs for every procedure on both RPC and OpenAPI transports. Anonymous requests
// continue to the procedure's own auth middleware. Any session with `role === "guest"`
// is denied immediately on every procedure outside GUEST_ALLOWED_PROCEDURES. Unexpected
// session-store errors rethrow immediately (failing closed without invoking the handler).
export const guestAccessInterceptor = async (
  options: GuestInterceptorOptions
): Promise<unknown> => {
  if (
    isGuestAllowedProcedure(options.path) ||
    skipsBrowserSessionCheck(options.context, options.path)
  )
    return await options.next();
  let role: string | null = null;
  try {
    role = (await options.context.requireSession()).principal.role;
  } catch (error) {
    if (!(error instanceof AuthAuthorizationError)) throw error;
  }
  if (role === "guest")
    throw new ORPCError("FORBIDDEN", {
      message: GUEST_ACCESS_DENIED_MESSAGE,
      status: 403,
    });
  return await options.next();
};
