import type {
  OrderCostsRepository,
  OrderFillInput,
  OrderFillMarkHorizon,
} from "@darkfactory/db/server";

import type {
  PortfolioMonitorExecution,
  PortfolioMonitorOutput,
} from "../contracts/portfolio-monitor.ts";
import { parseIbkrClock } from "../ibkr-executions.ts";
import { assessMargin } from "../margin-alert.ts";
import {
  type PositionOptionContract,
  parsePositionOptionContract,
} from "../position-option-contract.ts";
import { lastUsSession } from "./options-chain-ibkr.ts";

// What: stores the IBKR fills of Vertex option orders, and the IBKR position mark of the filled
// contract 30 minutes and 1 day later (docs/order-costs.md). IBKR sends the fills of the current
// day only. Runs after each marginAlert.check, which reads the portfolio snapshot every 5 minutes.
// Read-only for the account; it never reads or writes account numbers or account values.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const ORDER_REF_PREFIX = "vertex-";

/** A mark counts for a horizon from `from` until `until` after the fill. */
const MARK_WINDOWS: Readonly<
  Record<OrderFillMarkHorizon, Readonly<{ from: number; until: number }>>
> = {
  // Until 5 days: weekends and holidays lie between the fill and the next session.
  "1d": { from: 24 * HOUR_MS, until: 120 * HOUR_MS },
  "30m": { from: 30 * MINUTE_MS, until: 60 * MINUTE_MS },
};
const HORIZONS = ["30m", "1d"] as const;

const SIDES: ReadonlyMap<string, "BUY" | "SELL"> = new Map([
  ["BOT", "BUY"],
  ["BUY", "BUY"],
  ["SLD", "SELL"],
  ["SELL", "SELL"],
]);

// IBKR writes UTC as "20261222-15:20:00", with a dash and without a zone.
const IBKR_UTC = /^\d{8}-\d{2}:\d{2}:\d{2}$/u;

/** IBKR sends the fills of the current day. Another time was read in the wrong time zone. */
const executedAt = (time: string, now: Date): Date | null => {
  const text = time.trim();
  const epochMs = parseIbkrClock(
    IBKR_UTC.test(text) ? `${text} UTC` : text
  )?.epochMs;
  if (epochMs === undefined) return null;
  const age = now.getTime() - epochMs;
  return age >= -MINUTE_MS && age <= 7 * 24 * HOUR_MS
    ? new Date(epochMs)
    : null;
};

/** The row to store, or null for a row that is not a readable option fill of a Vertex order. */
const fillOf = (
  execution: PortfolioMonitorExecution,
  now: Date
): OrderFillInput | null => {
  const { orderRef, price, shares } = execution;
  // A combo also has one BAG row; its leg rows (OPT) hold the same fill.
  const contract = parsePositionOptionContract({
    description: execution.localSymbol,
    secType: execution.secType,
    symbol: execution.symbol,
  });
  const side = SIDES.get(execution.side.trim().toUpperCase());
  if (
    !orderRef.startsWith(ORDER_REF_PREFIX) ||
    execution.execId === "" ||
    contract === null ||
    side === undefined ||
    price === null ||
    price < 0 ||
    shares === null ||
    shares <= 0
  )
    return null;
  return {
    ...contract,
    execId: execution.execId,
    executedAt: executedAt(execution.time, now),
    orderRef,
    price,
    quantity: shares,
    recordedAt: now,
    side,
  };
};

const contractKey = (contract: PositionOptionContract): string =>
  [contract.symbol, contract.expiry, contract.right, contract.strike].join("|");

/** The IBKR mark per share of each held option. */
const heldMarks = (snapshot: PortfolioMonitorOutput): Map<string, number> => {
  const marks = new Map<string, number>();
  for (const position of snapshot.positions) {
    const contract = parsePositionOptionContract(position);
    if (contract !== null && position.last !== null && position.last >= 0)
      marks.set(contractKey(contract), position.last);
  }
  return marks;
};

export const recordOrderFills = async (
  repository: OrderCostsRepository,
  snapshot: PortfolioMonitorOutput,
  now: Date
): Promise<void> => {
  // A paper account must not mix into the costs of live orders.
  if (!snapshot.status.connected || snapshot.account.mode !== "live") return;
  await repository.recordFills(
    snapshot.executions.flatMap((execution) => {
      const fill = fillOf(execution, now);
      return fill === null ? [] : [fill];
    })
  );
  // The connection can be live while IBKR stopped sending account values. The first mark stays, so an
  // old price must not become one.
  if (
    !lastUsSession(now).running ||
    assessMargin(snapshot, now).dataState !== "fresh"
  )
    return;
  const marks = heldMarks(snapshot);
  if (marks.size === 0) return;
  const waiting = await repository.fillsAwaitingMark(
    new Date(now.getTime() - MARK_WINDOWS["1d"].until)
  );
  for (const fill of waiting) {
    const mark = marks.get(contractKey(fill));
    if (mark === undefined || fill.executedAt === null) continue;
    const age = now.getTime() - fill.executedAt.getTime();
    for (const horizon of HORIZONS) {
      const stored = horizon === "30m" ? fill.mark30m : fill.mark1d;
      const { from, until } = MARK_WINDOWS[horizon];
      if (stored === null && age >= from && age <= until)
        await repository.recordMark({
          execId: fill.execId,
          horizon,
          mark,
          markedAt: now,
        });
    }
  }
};
