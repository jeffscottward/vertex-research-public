import { tapeFailureNote } from "./flow-tape-seconds.ts";
import type { SignedTrade } from "./flow-trade-signing.ts";

// Per-second signed tape bubble aggregates (docs/vertex-rebuild/designs/vertex-bookmap-tape-bubbles/design.md):
// one row per complete minute holding 60-element parallel arrays for buy/sell/unknown contracts,
// volume-weighted average trade price (0 when no trade occurred in that second), print counts, and
// a 60-character coverage mask. Pure; called from flow-collect/tape.ts as a guarded step. Research only.

/** One stored minute of signed tape bubbles; matches FlowTapeSecondBubblesRecord of the flow repo. */
export type FlowTapeSecondBubblesRow = Readonly<{
  buyContracts: number[];
  contract: string;
  covered: string;
  minute: Date;
  sellContracts: number[];
  symbol: "ES" | "NQ";
  totalTrades: number;
  trades: number[];
  unknownContracts: number[];
  vwapPrices: number[];
}>;

export type TapeSecondBubblesInput = Readonly<{
  contract: string;
  /** Inclusive pairs [from, to] of covered exchange seconds. */
  covered: readonly (readonly [number, number])[];
  /** Exclusive read end in exchange seconds, whole minutes. */
  end: number;
  signed: readonly SignedTrade[];
  /** Inclusive read start in exchange seconds, whole minutes. */
  since: number;
  symbol: "ES" | "NQ";
}>;

const MINUTE_SECONDS = 60;
const CONTRACT_MAX = 20;

type SecondBuffers = Readonly<{
  buy: number[];
  covered: boolean[];
  notional: number[];
  sell: number[];
  trades: number[];
  unknown: number[];
  volume: number[];
}>;

const isValidTradeInWindow = (
  trade: SignedTrade,
  since: number,
  limit: number
): boolean =>
  Number.isInteger(trade.t) &&
  trade.t >= since &&
  trade.t < limit &&
  Number.isFinite(trade.price) &&
  trade.price > 0 &&
  Number.isFinite(trade.size) &&
  trade.size > 0;

const accumulateSignedBubbles = (
  input: TapeSecondBubblesInput,
  seconds: number
): SecondBuffers => {
  const { since } = input;
  const limit = since + seconds;
  const buffers: SecondBuffers = {
    buy: new Array<number>(seconds).fill(0),
    covered: new Array<boolean>(seconds).fill(false),
    notional: new Array<number>(seconds).fill(0),
    sell: new Array<number>(seconds).fill(0),
    trades: new Array<number>(seconds).fill(0),
    unknown: new Array<number>(seconds).fill(0),
    volume: new Array<number>(seconds).fill(0),
  };

  for (const trade of input.signed) {
    if (!isValidTradeInWindow(trade, since, limit)) continue;
    const idx = trade.t - since;
    buffers.trades[idx] = (buffers.trades[idx] as number) + 1;
    if (trade.side === "buy")
      buffers.buy[idx] = (buffers.buy[idx] as number) + trade.size;
    else if (trade.side === "sell")
      buffers.sell[idx] = (buffers.sell[idx] as number) + trade.size;
    else buffers.unknown[idx] = (buffers.unknown[idx] as number) + trade.size;
    buffers.notional[idx] =
      (buffers.notional[idx] as number) + trade.price * trade.size;
    buffers.volume[idx] = (buffers.volume[idx] as number) + trade.size;
  }

  for (const [from, to] of input.covered) {
    for (let t = Math.max(from, since); t <= Math.min(to, limit - 1); t += 1) {
      buffers.covered[t - since] = true;
    }
  }
  return buffers;
};

const buildMinuteBubbleRow = (
  buffers: SecondBuffers,
  symbol: "ES" | "NQ",
  contract: string,
  since: number,
  from: number
): FlowTapeSecondBubblesRow | null => {
  const minuteTrades = buffers.trades.slice(from, from + MINUTE_SECONDS);
  const mask = buffers.covered
    .slice(from, from + MINUTE_SECONDS)
    .map((seen) => (seen ? "1" : "0"))
    .join("");
  const totalTrades = minuteTrades.reduce((sum, count) => sum + count, 0);
  if (totalTrades === 0 && !mask.includes("1")) return null;

  const buyContracts = new Array<number>(MINUTE_SECONDS);
  const sellContracts = new Array<number>(MINUTE_SECONDS);
  const unknownContracts = new Array<number>(MINUTE_SECONDS);
  const vwapPrices = new Array<number>(MINUTE_SECONDS);

  for (let s = 0; s < MINUTE_SECONDS; s += 1) {
    const idx = from + s;
    const b = Math.round(buffers.buy[idx] as number);
    const sl = Math.round(buffers.sell[idx] as number);
    const u = Math.round(buffers.unknown[idx] as number);
    const vol = buffers.volume[idx] as number;
    buyContracts[s] = b;
    sellContracts[s] = sl;
    unknownContracts[s] = u;
    vwapPrices[s] =
      vol > 0 && b + sl + u > 0
        ? Math.round(((buffers.notional[idx] as number) / vol) * 1_000_000) /
          1_000_000
        : 0;
  }

  return {
    buyContracts,
    contract,
    covered: mask,
    minute: new Date((since + from) * 1000),
    sellContracts,
    symbol,
    totalTrades,
    trades: minuteTrades,
    unknownContracts,
    vwapPrices,
  };
};

/**
 * Aggregates signed tick-by-tick prints into one row per complete minute of [since, end) that has
 * a covered second or a valid trade. Emits 60-element arrays matching flow_tape_second_bubbles_check.
 */
export const countTapeSecondBubbles = (
  input: TapeSecondBubblesInput
): FlowTapeSecondBubblesRow[] => {
  const minutes = Math.max(
    0,
    Math.floor((input.end - input.since) / MINUTE_SECONDS)
  );
  if (minutes === 0) return [];
  const buffers = accumulateSignedBubbles(input, minutes * MINUTE_SECONDS);
  const contract = input.contract.trim().slice(0, CONTRACT_MAX) || input.symbol;
  const rows: FlowTapeSecondBubblesRow[] = [];
  for (let index = 0; index < minutes; index += 1) {
    const row = buildMinuteBubbleRow(
      buffers,
      input.symbol,
      contract,
      input.since,
      index * MINUTE_SECONDS
    );
    if (row !== null) rows.push(row);
  }
  return rows;
};

/** The start of the note that a failed per-second tape-bubble write adds to the tape sample message. */
export const TAPE_SECOND_BUBBLES_FAILURE_PREFIX = "; tape bubbles not stored";

/** `; tape bubbles not stored (<name>[ <code>])`: short non-sensitive sample note. */
export const tapeSecondBubblesFailureNote = (error: unknown): string =>
  tapeFailureNote(TAPE_SECOND_BUBBLES_FAILURE_PREFIX, error);
