// What: streamed and snapshot order-book depth collectors for flow.collect.
// Used by: packages/api/src/server/flow-collect.ts.
import type { FlowBookSnapshotRecord } from "@darkfactory/db/server";

import type { MarketDepthOutput } from "../../contracts/market-data.ts";
import { buildBook, type FlowInstrument } from "../../flow/flow-features.ts";
import {
  bookSnapshotsFailureNote,
  sanitizeDepthSide,
} from "../../flow/flow-liquidity-heatmap-rules.ts";
import type { MarketDepthHistory } from "../market-data.ts";
import {
  type Attempt,
  FLOW_TAPE_LOOKBACK_SECONDS,
  FLOW_TAPE_REREAD_SECONDS,
  type FlowCollectDeps,
  failed,
  type RunState,
  snapshotContractName,
  store,
  unavailableAttempt,
} from "./shared.ts";

const storeBookSnapshots = async (
  state: RunState,
  rows: readonly FlowBookSnapshotRecord[]
): Promise<Readonly<{ note: string; written: number }>> => {
  try {
    const written = await store(state, rows, (batch) =>
      state.deps.repository.upsertBookSnapshots(batch)
    );
    return { note: "", written };
  } catch (error) {
    return { note: bookSnapshotsFailureNote(error), written: 0 };
  }
};

const toStreamedSnapshotRow = (
  symbol: "ES" | "NQ",
  contract: string,
  minTick: number,
  snap: MarketDepthHistory["snapshots"][number]
): FlowBookSnapshotRecord | null => {
  const bids = sanitizeDepthSide(
    snap.bids.map(([price, size]) => ({ price, size })),
    1
  );
  const asks = sanitizeDepthSide(
    snap.asks.map(([price, size]) => ({ price, size })),
    1
  );
  if (bids.prices.length === 0 && asks.prices.length === 0) return null;
  return {
    askPrices: asks.prices,
    askSizes: asks.sizes,
    bestAsk: asks.best,
    bestBid: bids.best,
    bidPrices: bids.prices,
    bidSizes: bids.sizes,
    capture: "streamed",
    capturedAt: new Date(snap.t * 1000),
    contract,
    minTick,
    symbol,
  };
};

const collectStreamedDepth = async (
  state: RunState,
  instrument: FlowInstrument & { symbol: "ES" | "NQ" },
  depthHistory: NonNullable<FlowCollectDeps["depthHistory"]>
): Promise<Attempt | null> => {
  const nowSec = Math.floor(state.deps.now.getTime() / 1000);
  const lastOk = state.lastOk.get(`${instrument.symbol}:depth`);
  const rawSince =
    lastOk === undefined
      ? nowSec - 2 * FLOW_TAPE_REREAD_SECONDS
      : Math.floor(lastOk.getTime() / 1000) - FLOW_TAPE_REREAD_SECONDS;
  const since = Math.max(nowSec - FLOW_TAPE_LOOKBACK_SECONDS, rawSince);
  let history: MarketDepthHistory;
  try {
    history = await depthHistory(instrument, since);
  } catch {
    return null;
  }
  if (history.stream.state === "halted") {
    return unavailableAttempt(
      `depth stream halted: ${history.stream.error ?? "cap reached"}`
    );
  }
  if (history.stream.state === "starting") {
    return {
      events: 0,
      items: 0,
      message: "depth stream starting; waiting for settled book",
      record: true,
      status: "empty",
    };
  }
  if (history.stream.state !== "live") {
    return null;
  }
  if (history.snapshots.length === 0) {
    return {
      events: 0,
      items: 0,
      message: "streamed depth live: no new snapshot in window",
      record: true,
      status: "empty",
    };
  }
  const contract = snapshotContractName(
    history.contract?.localSymbol,
    instrument.symbol
  );
  const minTick = history.minTick ?? instrument.minTick;
  const rows: FlowBookSnapshotRecord[] = [];
  for (const snap of history.snapshots) {
    const row = toStreamedSnapshotRow(
      instrument.symbol,
      contract,
      minTick,
      snap
    );
    if (row !== null) rows.push(row);
  }
  const newest = rows.at(-1);
  if (newest === undefined) {
    return {
      events: 0,
      items: 0,
      message: `streamed depth ${contract}: no valid positive depth levels`,
      record: true,
      status: "empty",
    };
  }
  const book = buildBook(
    instrument.symbol,
    newest.capturedAt,
    newest.bidPrices.map((price, index) => ({
      price,
      size: newest.bidSizes[index] as number,
    })),
    newest.askPrices.map((price, index) => ({
      price,
      size: newest.askSizes[index] as number,
    })),
    1
  );
  if (book.bestBid !== null && book.bestAsk !== null)
    state.prices.set(instrument.symbol, (book.bestBid + book.bestAsk) / 2);
  const items = await store(state, [book], (batch) =>
    state.deps.repository.insertBooks(batch)
  );
  const { note, written } = await storeBookSnapshots(state, rows);
  state.streamedSnapshots.set(instrument.symbol, rows);
  return {
    events: 0,
    items: items + written,
    message:
      `streamed depth ${contract}: ${rows.length} snapshots, ${book.levels} levels${note}`.slice(
        0,
        300
      ),
    record: true,
    status: "ok",
  };
};

export const collectDepth = async (
  state: RunState,
  instrument: FlowInstrument
): Promise<Attempt> => {
  const isFutureSymbol =
    instrument.symbol === "ES" || instrument.symbol === "NQ";
  if (isFutureSymbol && state.deps.depthHistory !== undefined) {
    const streamed = await collectStreamedDepth(
      state,
      instrument as FlowInstrument & { symbol: "ES" | "NQ" },
      state.deps.depthHistory
    );
    if (streamed !== null) return streamed;
  }
  let output: MarketDepthOutput;
  try {
    output = await state.deps.depth(instrument);
  } catch (error) {
    return failed(error);
  }
  const book = buildBook(
    instrument.symbol,
    state.deps.now,
    output.bids,
    output.asks,
    output.sizeMultiplier
  );
  if (book.bestBid !== null && book.bestAsk !== null)
    state.prices.set(instrument.symbol, (book.bestBid + book.bestAsk) / 2);
  const empty = book.levels === 0;
  const items = empty
    ? 0
    : await store(state, [book], (rows) =>
        state.deps.repository.insertBooks(rows)
      );
  let snapshotNote = "";
  if (!empty && isFutureSymbol) {
    const bids = sanitizeDepthSide(output.bids, output.sizeMultiplier);
    const asks = sanitizeDepthSide(output.asks, output.sizeMultiplier);
    if (bids.prices.length > 0 || asks.prices.length > 0) {
      snapshotNote = (
        await storeBookSnapshots(state, [
          {
            askPrices: asks.prices,
            askSizes: asks.sizes,
            bestAsk: asks.best,
            bestBid: bids.best,
            bidPrices: bids.prices,
            bidSizes: bids.sizes,
            capture: "sampled",
            capturedAt: new Date(
              Math.floor(state.deps.now.getTime() / 1000) * 1000
            ),
            contract: snapshotContractName(
              output.contract.localSymbol,
              instrument.symbol
            ),
            minTick: output.minTick ?? instrument.minTick,
            symbol: instrument.symbol,
          },
        ])
      ).note;
    }
  }
  const missing = output.venues?.missing ?? [];
  return {
    events: 0,
    items,
    message:
      `${book.levels} levels${missing.length > 0 ? `; no depth subscription for ${missing.join(", ")}` : ""}${snapshotNote}`.slice(
        0,
        300
      ),
    record: true,
    status: empty ? "empty" : "ok",
  };
};
