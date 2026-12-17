// What: reads live/stored QuantData net drift (flow_net_drift) and GEX wall levels (flow_gex)
// from Postgres for the final order gate (evaluateFinalOrderGate). Non-index symbols outside
// FLOW_INDEX_OPTION_TICKERS (SPY, SPX, QQQ, NDX) have no dealer GEX/net-drift feed and return an
// explicit `{ kind: "not-applicable" }` sentinel. Collected index tickers always fail closed
// (explicit missing inputs) for off-hours, missing storage, missing rows, or storage errors.
// Pure assembly matches flow-control (options-side.ts): otm-clean.v1 total rows of the current
// New York session, dropping the newest unsettled minute while the net drift session is open.
import type {
  FlowNetDriftRecord,
  FlowRepository,
  FlowWindowRows,
} from "@darkfactory/db/server";

import {
  FLOW_FILTER_PROFILE,
  FLOW_INDEX_OPTION_TICKERS,
  type FlowIndexOptionTicker,
} from "../contracts/flow.ts";
import { flowSymbolForTicker } from "../flow/flow-features.ts";
import type {
  GexDriftInput,
  GexDriftPoint,
  GexWallLevelsInput,
} from "../gex-wall-drift-rules.ts";
import { newYorkClock } from "../signal-alerts.ts";
import type { FinalGateNetDriftInput } from "./final-order-gate.ts";
import { optionsSessionRange } from "./flow-control/shared.ts";
import { flowSessionOpen } from "./flow/flow-snapshot.ts";

const COLLECTED_TICKERS: ReadonlySet<string> = new Set(
  FLOW_INDEX_OPTION_TICKERS
);

const isCollectedTicker = (symbol: string): symbol is FlowIndexOptionTicker =>
  COLLECTED_TICKERS.has(symbol);

const missingInput = (detail: string): FinalGateNetDriftInput => ({
  drift: { code: "drift_missing", detail, kind: "missing" },
  levels: { code: "gex_missing", detail, kind: "missing" },
});

/**
 * Loads the current session's settled cumulative net drift series and newest GEX wall levels for
 * one order symbol. Symbols outside FLOW_INDEX_OPTION_TICKERS have no dealer GEX/net-drift feed
 * and return `{ kind: "not-applicable" }`. For collected index tickers, any gap (closed market
 * session, unconfigured repository, database failure, missing rows) returns an explicit missing
 * input so evaluateFinalOrderGate fails closed on opening orders.
 */
export const readFinalGateNetDrift = async (
  flow: FlowRepository | undefined,
  symbol: string,
  now: Date
): Promise<FinalGateNetDriftInput> => {
  const upper = symbol.trim().toUpperCase();
  if (!isCollectedTicker(upper)) {
    return { kind: "not-applicable" };
  }
  const flowSymbol = flowSymbolForTicker(upper);
  if (!flowSessionOpen("options", flowSymbol, now)) {
    return missingInput(
      `Net drift market session is closed for ${upper} (off-hours)`
    );
  }
  if (flow === undefined) {
    return missingInput(
      `Flow storage is not configured to read net drift and GEX for ${upper}`
    );
  }
  const sessionDate = newYorkClock(now).day;
  const { from, to } = optionsSessionRange(sessionDate);
  let netDriftRows: FlowNetDriftRecord[];
  let window: FlowWindowRows;
  try {
    [netDriftRows, window] = await Promise.all([
      flow.readNetDrift({ from, tickers: [upper], to }),
      flow.readWindow({ from: now, gexAt: now, symbol: flowSymbol, to: now }),
    ]);
  } catch {
    return missingInput(`Net drift and GEX storage read failed for ${upper}`);
  }
  const levels: GexWallLevelsInput =
    window.gex === null
      ? {
          code: "gex_missing",
          detail: `No GEX levels stored for ${upper}`,
          kind: "missing",
        }
      : {
          at: window.gex.at.toISOString(),
          callWall: window.gex.callWall,
          flip: window.gex.flip,
          kind: "levels",
          putWall: window.gex.putWall,
          source: "flow_gex",
          spot: window.gex.spot,
          ticker: window.gex.ticker,
        };
  const totals = netDriftRows
    .filter(
      (row) =>
        row.ticker === upper &&
        row.filterProfile === FLOW_FILTER_PROFILE &&
        row.part === "total" &&
        row.minute >= from &&
        row.minute < to
    )
    .sort((left, right) => left.minute.getTime() - right.minute.getTime());
  // Session is open (checked above): omit the newest still-forming minute bucket, matching
  // flow.control (options-side.ts).
  const settled = totals.slice(0, -1);
  let callSum = 0;
  let putSum = 0;
  const points: GexDriftPoint[] = settled.map((row) => {
    callSum += row.netCallPremium;
    putSum += row.netPutPremium;
    return {
      minute: row.minute.toISOString(),
      total: {
        netCallPremiumUsd: callSum,
        netPutPremiumUsd: putSum,
      },
      underlyingPrice: row.underlyingPrice,
    };
  });
  const drift: GexDriftInput =
    points.length === 0
      ? {
          code: "drift_missing",
          detail: `No settled net drift rows stored for ${upper}`,
          kind: "missing",
        }
      : {
          kind: "series",
          points,
          ticker: upper,
        };
  return { drift, levels };
};
