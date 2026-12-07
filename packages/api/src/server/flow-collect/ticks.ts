// What: IBKR historical pacing gate and sampled ticks collector for flow.collect.
// Used by: packages/api/src/server/flow-collect.ts, packages/api/src/server/flow-collect/tape.ts.
import { FLOW_SYMBOLS, type FlowSymbol } from "../../contracts/flow.ts";
import type { MarketTicksOutput } from "../../contracts/market-data.ts";
import { deepTradesOf } from "../../flow/flow-deep-trades.ts";
import {
  buildMinuteFeatures,
  FLOW_INSTRUMENTS,
  type FlowInstrument,
} from "../../flow/flow-features.ts";
import { type SignedTrade, signTrades } from "../../flow/flow-trade-signing.ts";
import type { MarketHistoryPacing } from "../market-data.ts";
import {
  type Attempt,
  FLOW_IBKR_MAX_RECENT,
  FLOW_IBKR_MAX_RECENT_STARVED,
  FLOW_TICKS_STAGGER_SECONDS,
  FLOW_TICKS_STARVED_SECONDS,
  failed,
  notDue,
  type RunState,
  sampleKey,
  secondsSince,
  store,
  storeEvents,
} from "./shared.ts";
/**
 * Tick turns: one turn per symbol that fetches trades and quotes (two IBKR requests each), in
 * FLOW_SYMBOLS order. The stagger lets one turn go per FLOW_TICKS_STAGGER_SECONDS. A symbol with
 * the streamed tape has no turn.
 */
export const flowTickTurns = (
  instruments: Readonly<Record<FlowSymbol, FlowInstrument>>
): readonly (readonly FlowSymbol[])[] =>
  FLOW_SYMBOLS.filter(
    (symbol) => instruments[symbol].ticks === "trades_and_quotes"
  ).map((symbol) => [symbol]);

export const historyPacing = async (
  state: RunState
): Promise<MarketHistoryPacing | null> => {
  if (state.pacing === undefined) {
    try {
      state.pacing = await state.deps.pacing();
    } catch {
      state.pacing = null;
    }
  }
  return state.pacing;
};

/** Why a tick fetch must wait (budget, stagger), or null when it may go (its requests then count). */
const ticksBlocked = async (
  state: RunState,
  symbol: FlowSymbol
): Promise<string | null> => {
  // Sampled symbols only: a tape read sends no IBKR request and must not hold a sample back.
  const lastTicks = Math.min(
    ...FLOW_SYMBOLS.filter(
      (other) => FLOW_INSTRUMENTS[other].ticks === "trades_and_quotes"
    ).map((other) =>
      secondsSince(state, state.last.get(sampleKey(other, "ticks")))
    )
  );
  if (!state.seed && lastTicks < FLOW_TICKS_STAGGER_SECONDS)
    return `staggered: another tick sample ${Math.round(lastTicks)} s ago`;
  const pacing = await historyPacing(state);
  if (pacing === null)
    return "IBKR history health check failed (no pacing data); tick sample skipped, retry next run";
  if (pacing.backoffSeconds > 0)
    return `IBKR pacing back-off, ${pacing.backoffSeconds} s left`;
  // The operator seed always yields; a sampled symbol yields only while its last attempt is recent.
  const starved =
    !state.seed &&
    secondsSince(state, state.last.get(sampleKey(symbol, "ticks"))) >
      FLOW_TICKS_STARVED_SECONDS;
  if (starved && pacing.recentRequests > FLOW_IBKR_MAX_RECENT_STARVED)
    return `IBKR window full (${pacing.recentRequests}/6 in 120 s); no room for 2 requests`;
  if (!starved && pacing.recentRequests > FLOW_IBKR_MAX_RECENT)
    return `IBKR window busy (${pacing.recentRequests}/6 in 120 s); /charts has priority`;
  // Count the two historical requests (TRADES, BID_ASK) against the window for the next symbol.
  state.pacing = { ...pacing, recentRequests: pacing.recentRequests + 2 };
  return null;
};

export const collectTicks = async (
  state: RunState,
  instrument: FlowInstrument
): Promise<Attempt> => {
  const blocked = await ticksBlocked(state, instrument.symbol);
  if (blocked !== null) return notDue(blocked);
  state.last.set(sampleKey(instrument.symbol, "ticks"), state.deps.now);
  let output: MarketTicksOutput;
  try {
    output = await state.deps.ticks(instrument);
  } catch (error) {
    return failed(error);
  }
  // vertex-history answers a paced-out request with its previous payload (up to 15 min old).
  if (output.cache.stale)
    return {
      events: 0,
      items: 0,
      message: `stale copy (${output.cache.ageSeconds} s old, request paced out); not stored`,
      record: true,
      status: "unavailable",
    };
  const signed = signTrades(output.trades, output.quotes);
  const minTick = output.minTick ?? instrument.minTick;
  const features = buildMinuteFeatures(instrument, signed, minTick);
  const last = features.minutes.at(-1);
  if (last) state.prices.set(instrument.symbol, last.close);
  const items = await store(state, features.minutes, (rows) =>
    state.deps.repository.upsertMinutes(rows)
  );
  const first = signed[0];
  let events: number;
  let deepNote = "";
  if (instrument.kind === "future") {
    const deep =
      first === undefined
        ? { invalid: 0, rows: [], unsigned: 0 }
        : deepTradesOf(
            instrument,
            features.deepPrints,
            { first: first.t, last: (signed.at(-1) as SignedTrade).t },
            state.deps.now
          );
    const stored = state.dryRun
      ? { events: features.events.length, trades: deep.rows.length }
      : await state.deps.repository.insertTickSample({
          events: features.events,
          trades: deep.rows,
        });
    events = stored.events;
    deepNote = `; ${deep.rows.length} deep trades, ${stored.trades} new, ${deep.unsigned} deep prints without a side, ${deep.invalid} with an invalid price`;
  } else events = await storeEvents(state, features.events);
  const span =
    first === undefined
      ? "no prints"
      : `${signed.length} prints, ${new Date(first.t * 1000).toISOString()} to ${output.asOf}`;
  return {
    events,
    items,
    message: `${span}${deepNote}${output.cache.hit ? " (cache)" : ""}`,
    record: true,
    status: signed.length > 0 ? "ok" : "empty",
  };
};
