// What: streamed futures tape reading, gap catch-up, and IBKR history audit for flow.collect.
// Used by: packages/api/src/server/flow-collect.ts.
import { deepTradesOf } from "../../flow/flow-deep-trades.ts";
import {
  buildMinuteFeatures,
  type FlowInstrument,
  type MinuteFeatures,
} from "../../flow/flow-features.ts";
import { compareTapeWithHistory } from "../../flow/flow-tape-audit.ts";
import { detectLiveTapeIcebergEvents } from "../../flow/flow-iceberg-rules.ts";
import {
  countTapeSecondBubbles,
  type TapeSecondBubblesInput,
  tapeSecondBubblesFailureNote,
} from "../../flow/flow-tape-second-bubbles.ts";
import {
  countTapeSeconds,
  type TapeSecondsInput,
  tapeFailureNote,
  tapeSecondsFailureNote,
} from "../../flow/flow-tape-seconds.ts";
import {
  countSigning,
  type SignedTrade,
  signTape,
  type TapePrint,
} from "../../flow/flow-trade-signing.ts";
import { flowSessionOpen } from "../flow/flow-snapshot.ts";
import type { MarketTape } from "../market-data.ts";
import {
  type Attempt,
  FLOW_IBKR_MAX_RECENT,
  FLOW_TAPE_LOOKBACK_SECONDS,
  FLOW_TAPE_MAX_ANSWERS,
  FLOW_TAPE_REREAD_SECONDS,
  failed,
  type RunState,
  sampleKey,
  snapshotContractName,
  store,
  storeEvents,
} from "./shared.ts";
import { historyPacing } from "./ticks.ts";

/**
 * Maximum seconds of stored tape gaps that one run catches up per symbol. Keeps a run inside
 * the 60 s timer budget while closing a 2-hour outage in about 12 runs.
 */
const FLOW_TAPE_CATCHUP_SECONDS = 600;
/** A tape gap whose end is older than this is deleted unread: the ring restarts every night. */
const FLOW_TAPE_GAP_MAX_AGE_SECONDS = 86_400;
/** Each streamed symbol checks its tape against IBKR history once per this many minutes. */
const FLOW_TAPE_AUDIT_EVERY_MINUTES = 5;

type TapeRead = Readonly<{
  /** The first answer: it holds the price before `since` and the contract. */
  first: MarketTape;
  /** The last answer: it holds the end of the read and the newest feed state. */
  last: MarketTape;
  prints: readonly TapePrint[];
  /** Inclusive pairs [from, to] of covered exchange seconds. */
  covered: MarketTape["covered"];
}>;

/**
 * All answers of one tape read from `since`, joined: while an answer says `more` and ends before
 * `stop` (the first second that is not needed; the default reads to the end of the ring), the next
 * request starts at `until + 1`. A `stop` function gets the first answer. A failed request throws;
 * so does a read that is not complete after FLOW_TAPE_MAX_ANSWERS answers.
 */
const readTape = async (
  state: RunState,
  instrument: FlowInstrument,
  since: number,
  stop: number | ((first: MarketTape) => number) = Number.POSITIVE_INFINITY
): Promise<TapeRead> => {
  const first = await state.deps.tape(instrument, since);
  const answers = [first];
  const end = typeof stop === "number" ? stop : stop(first);
  let last = first;
  while (last.more && last.until + 1 < end) {
    if (answers.length >= FLOW_TAPE_MAX_ANSWERS)
      throw new Error(
        `tape read not complete after ${FLOW_TAPE_MAX_ANSWERS} answers`
      );
    last = await state.deps.tape(instrument, last.until + 1);
    answers.push(last);
  }
  return {
    covered: answers.flatMap((answer) => answer.covered),
    first,
    last,
    prints: answers.flatMap((answer) => answer.trades),
  };
};

const floorMinute = (seconds: number): number => Math.floor(seconds / 60) * 60;

/**
 * Covered seconds of one minute (0 to 60): the seconds of the minute that lie inside the covered
 * pairs and inside the read range [since, end).
 */
const tapeCoveredSeconds =
  (covered: MarketTape["covered"], since: number, end: number) =>
  (minuteStart: number): number => {
    const low = Math.max(minuteStart, since);
    const high = Math.min(minuteStart + 60, end);
    let seconds = 0;
    for (const [from, to] of covered)
      seconds += Math.max(0, Math.min(to + 1, high) - Math.max(from, low));
    return Math.min(60, seconds);
  };

/** The end of a tape sample message when the look-back limit cut the read. */
const TAPE_SKIPPED_NOTE = `; older minutes skipped (look-back limit ${FLOW_TAPE_LOOKBACK_SECONDS / 60} min)`;

/** The samples table holds messages of at most this many characters. */
const SAMPLE_MESSAGE_MAX = 300;

/**
 * A tape sample message of at most 300 characters (the limit of the samples table). `note` holds
 * the notes of the guarded steps (per-second counts, gap, catch-up, history check); it stands
 * before the skip note, and the text before both is cut. A suffix longer than the limit is cut too.
 */
const tapeMessage = (text: string, skipped: boolean, note = ""): string => {
  const suffix = `${note}${skipped ? TAPE_SKIPPED_NOTE : ""}`.slice(
    0,
    SAMPLE_MESSAGE_MAX
  );
  return `${text.slice(0, SAMPLE_MESSAGE_MAX - suffix.length)}${suffix}`;
};

/**
 * Stores the per-second counts of one tape read (tape speed, flow_tape_seconds). It runs after the
 * minute rows, the deep trades and the events are stored, and it never throws: an error of the
 * count or of the write becomes the note for the sample message. The status, the items and the
 * events of the sample do not depend on this step, so a missing table or grant does not stop the
 * minute rows or the cursor of the tape. A dry run stores nothing.
 */
const storeTapeSeconds = async (
  state: RunState,
  input: TapeSecondsInput
): Promise<string> => {
  try {
    await store(state, countTapeSeconds(input), (rows) =>
      state.deps.repository.upsertTapeSeconds(rows)
    );
    return "";
  } catch (error) {
    return tapeSecondsFailureNote(error);
  }
};

/**
 * Stores the per-second signed tape bubbles of one tape read (flow_tape_second_bubbles). Runs
 * after the minute rows, deep trades, events, and per-second counts, and never throws: a failure
 * becomes a short non-sensitive note on the sample message. A dry run stores nothing.
 */
const storeTapeSecondBubbles = async (
  state: RunState,
  input: TapeSecondBubblesInput
): Promise<string> => {
  try {
    await store(state, countTapeSecondBubbles(input), (rows) =>
      state.deps.repository.upsertTapeSecondBubbles(rows)
    );
    return "";
  } catch (error) {
    return tapeSecondBubblesFailureNote(error);
  }
};

/**
 * The first second of a tape read: one minute before the minute of the last stored ok sample, but
 * not before the look-back limit. Without an ok sample the read starts two minutes before the
 * present minute: a read that reaches the service in the first seconds of a minute ends in the
 * minute before, and one complete minute must be in the range, or no ok sample is ever written at
 * that timing. skipped: the limit cut the read, so the minutes from `wanted` to `since` are a gap
 * for the catch-up.
 */
const tapeCursor = (
  now: Date,
  lastOk: Date | undefined
): Readonly<{ since: number; skipped: boolean; wanted: number }> => {
  const minuteOf = (date: Date): number =>
    floorMinute(Math.floor(date.getTime() / 1000));
  const wanted =
    lastOk === undefined
      ? minuteOf(now) - 2 * FLOW_TAPE_REREAD_SECONDS
      : minuteOf(lastOk) - FLOW_TAPE_REREAD_SECONDS;
  const limit = minuteOf(now) - FLOW_TAPE_LOOKBACK_SECONDS;
  return { since: Math.max(wanted, limit), skipped: wanted < limit, wanted };
};

type TapeSymbol = "ES" | "NQ";

type StoredTape = Readonly<{
  features: MinuteFeatures;
  /** Deep trades of the range. */
  deep: number;
  /** New deep trades and new events. */
  stored: Readonly<{ events: number; trades: number }>;
  /** Minute rows written. */
  items: number;
  signed: readonly SignedTrade[];
  /** The note of a failed per-second write, or "". */
  secondsNote: string;
}>;

/**
 * Signs the prints of the complete minutes [since, end) of one tape read and stores their minute
 * rows (rule "trades"), deep trades (capture streamed), events and per-second counts. The live
 * read and the catch-up use it. `prints` are the prints of the range, oldest first; the first
 * answer of the read seeds the tick rule.
 */
const storeTapeRange = async (
  state: RunState,
  instrument: FlowInstrument,
  read: TapeRead,
  range: Readonly<{ since: number; end: number; prints: readonly TapePrint[] }>,
  /** Runs once the minute rows are built, before any write (the price of the run). */
  built: (features: MinuteFeatures) => void = () => undefined
): Promise<StoredTape> => {
  const { end, prints, since } = range;
  const covered = tapeCoveredSeconds(read.covered, since, end);
  const signed = signTape(
    prints,
    read.first.previousPrice,
    read.first.previousDifferentPrice
  );
  const features = buildMinuteFeatures(
    instrument,
    signed,
    read.first.minTick ?? instrument.minTick,
    covered
  );
  built(features);
  // "trades": a second read replaces a minute row when it holds at least as many prints. A late or
  // out-of-order print lowers the covered seconds of its minute in the service, so the coverage
  // rule of the sampled ticks would keep the old row without that print.
  const items = await store(state, features.minutes, (rows) =>
    state.deps.repository.upsertMinutes(rows, "trades")
  );
  // The range is whole seconds from since to end - 1, so no second of it is cut.
  const deep = deepTradesOf(
    instrument,
    features.deepPrints,
    { first: since - 1, last: end },
    state.deps.now,
    "streamed"
  );
  const stored = state.dryRun
    ? { events: features.events.length, trades: deep.rows.length }
    : await state.deps.repository.insertTickSample({
        events: features.events,
        trades: deep.rows,
      });
  // Tape speed: the per-second counts of the same read, after the writes above. A failure is a
  // note in the message and changes nothing else.
  const contract = read.first.contract?.localSymbol ?? instrument.symbol;
  const secondsNote = await storeTapeSeconds(state, {
    contract,
    covered: read.covered,
    end,
    prints,
    since,
    symbol: instrument.symbol as TapeSymbol,
  });
  const bubblesNote = await storeTapeSecondBubbles(state, {
    contract,
    covered: read.covered,
    end,
    signed,
    since,
    symbol: instrument.symbol as TapeSymbol,
  });
  return {
    deep: deep.rows.length,
    features,
    items,
    secondsNote: `${secondsNote}${bubblesNote}`,
    signed,
    stored,
  };
};

type LiveTape = Readonly<{
  events: number;
  items: number;
  status: "ok" | "empty" | "unavailable";
  text: string;
  /** The note of a failed per-second write, or "". */
  note: string;
}>;

/**
 * The live part of a tape read: keeps complete minutes only (the minute in progress is read by
 * the next run) and stores them (storeTapeRange).
 */
const storeLiveTape = async (
  state: RunState,
  instrument: FlowInstrument,
  read: TapeRead,
  since: number
): Promise<LiveTape> => {
  // The complete minutes end at the start of the minute that holds the first second after the
  // read.
  const end = floorMinute(read.last.until + 1);
  const prints = read.prints.filter(([t]) => t < end);
  const covered = tapeCoveredSeconds(read.covered, since, end);
  let coveredSeconds = 0;
  for (let minute = since; minute < end; minute += 60)
    coveredSeconds += covered(minute);
  const contract = read.first.contract?.localSymbol ?? instrument.symbol;
  const { error: cause, state: feed } = read.last.stream;
  /**
   * The sample of a read with no print and no covered second in `where`: empty for a live feed,
   * unavailable with the cause for a feed that is down or off. events and items count the rows of
   * earlier minutes that this run stored. note: the note of a failed per-second write.
   */
  const nothingIn = (
    where: string,
    events: number,
    items: number,
    note = ""
  ): LiveTape =>
    feed === "live"
      ? {
          events,
          items,
          note,
          status: "empty",
          text: `streamed tape ${contract}: no print and no covered second in ${where}`,
        }
      : {
          events,
          items,
          note,
          status: "unavailable",
          text: `tape stream ${feed}: ${cause ?? "no tick"}`,
        };
  if (end <= since || (prints.length === 0 && coveredSeconds === 0))
    return nothingIn("the complete minutes", 0, 0);
  const newestMinute = end - 60;
  const stored = await storeTapeRange(
    state,
    instrument,
    read,
    { end, prints, since },
    (features) => {
      // The close of the newest complete minute is at most about two minutes old. A price that
      // this run already has (the book mid of depth) is newer, so it stays. A minute row before
      // the newest complete minute gives no price: while a feed is off or halted, its prints can
      // be as old as the look-back limit. The price is set before the writes, so a failed write
      // does not take it from the later sources of the run.
      const newest = features.minutes.at(-1);
      if (
        newest &&
        newest.minute.getTime() === newestMinute * 1000 &&
        !state.prices.has(instrument.symbol)
      )
        state.prices.set(instrument.symbol, newest.close);
    }
  );
  // Live iceberg event correlation: strictly inside storeLiveTape (never catchUpTape), matching
  // this run's streamed depth snapshots overlapping [since, end) against raw signed prints.
  let icebergEventsStored = 0;
  let icebergNote = "";
  const runSnapshots = state.streamedSnapshots.get(
    instrument.symbol as TapeSymbol
  );
  if (runSnapshots !== undefined && runSnapshots.length >= 2) {
    try {
      const icebergEvents = detectLiveTapeIcebergEvents({
        contract,
        end,
        minTick: read.first.minTick ?? instrument.minTick,
        signed: stored.signed,
        since,
        snapshots: runSnapshots,
        symbol: instrument.symbol as TapeSymbol,
      });
      if (icebergEvents.length > 0) {
        icebergEventsStored = await storeEvents(state, icebergEvents);
      }
    } catch (error) {
      icebergNote = tapeFailureNote("; iceberg events not stored", error);
    }
  }
  const totalEvents = stored.stored.events + icebergEventsStored;
  const combinedNote = `${stored.secondsNote}${icebergNote}`;
  // A feed that gave nothing in the newest complete minute is reported now, not one run later,
  // whatever state it reports: a feed can say live and deliver no print. The rows above are of
  // the minute that was read again: they are stored, because the second read heals a print that
  // arrived late. A newest minute that is covered and has no print is a quiet minute: it is ok.
  if (covered(newestMinute) === 0 && !prints.some(([t]) => t >= newestMinute))
    return nothingIn(
      "the newest complete minute",
      totalEvents,
      stored.items,
      combinedNote
    );
  const counts = countSigning(stored.signed);
  return {
    events: totalEvents,
    items: stored.items,
    note: combinedNote,
    status: "ok",
    text: `streamed tape ${contract}: ${stored.signed.length} prints in ${stored.features.minutes.length} complete minutes, ${coveredSeconds} of ${end - since} s covered; ${stored.deep} deep trades, ${stored.stored.trades} new; ${counts.tick} prints signed by the tick rule, ${counts.none} without a side`,
  };
};

/** The start of the note when the cut range of a read could not be stored as a gap. */
const TAPE_GAP_FAILURE_PREFIX = "; tape gap not stored";

/**
 * The parts of [from, to) in which the Globex session of the symbol is open (flowSessionOpen),
 * as whole minutes, oldest first. A part never spans the daily break or a weekend: the ring holds
 * no print there, and a closed range would end the catch-up of the open minutes before it.
 */
const openTapeRanges = (
  symbol: TapeSymbol,
  from: number,
  to: number
): readonly (readonly [number, number])[] => {
  const ranges: [number, number][] = [];
  for (let minute = from; minute < to; minute += 60) {
    if (!flowSessionOpen("ticks", symbol, new Date(minute * 1000))) continue;
    const last = ranges.at(-1);
    if (last !== undefined && last[1] === minute) last[1] = minute + 60;
    else ranges.push([minute, minute + 60]);
  }
  return ranges;
};

/**
 * Stores the range [wanted, since) that the look-back limit cut from this read as tape gaps, one
 * per open part of the session (openTapeRanges), before the read, so no failure can lose them.
 * Minutes older than FLOW_TAPE_GAP_MAX_AGE_SECONDS are left out: the ring cannot hold them. A
 * failure becomes a note; a dry run stores nothing.
 */
const storeTapeGap = async (
  state: RunState,
  symbol: TapeSymbol,
  wanted: number,
  since: number
): Promise<string> => {
  if (state.dryRun) return "";
  const from = Math.max(wanted, since - FLOW_TAPE_GAP_MAX_AGE_SECONDS);
  try {
    for (const [start, end] of openTapeRanges(symbol, from, since))
      await state.deps.repository.addTapeGap({
        createdAt: state.deps.now,
        endTime: new Date(end * 1000),
        startTime: new Date(start * 1000),
        symbol,
      });
    return "";
  } catch (error) {
    return tapeFailureNote(TAPE_GAP_FAILURE_PREFIX, error);
  }
};

/**
 * The first second of the ring's data in an answer: its first print or its first covered second,
 * whichever is earlier, or null when it holds neither. The ring drops its oldest prints first and
 * an empty ring (after a restart of vertex-history) holds no print and no covered second before
 * the restart, so the seconds of a gap before this second are lost.
 */
const firstHeldSecond = (answer: MarketTape): number | null => {
  const seconds = [
    ...answer.trades.slice(0, 1).map(([t]) => t),
    ...answer.covered.map(([from]) => from),
  ];
  return seconds.length === 0 ? null : Math.min(...seconds);
};

/**
 * One chunk of the oldest tape gap of a symbol, read from the ring and stored like the complete
 * minutes of a live read. The ring drops its oldest prints first, so the oldest part goes first:
 * the chunk starts at the start of the gap, or at the minute of the first second that the ring
 * still holds (firstHeldSecond; the minutes before it are reported as not in the ring), and holds
 * at most FLOW_TAPE_CATCHUP_SECONDS. A chunk read to the end of the gap deletes it; else the start
 * of the gap moves forward to the end of the chunk. A gap that the ring does not hold at all is
 * deleted. Gaps whose end is older than FLOW_TAPE_GAP_MAX_AGE_SECONDS are deleted unread:
 * vertex-history restarts every night, so its ring cannot hold them. Returns the note for the
 * sample message ("" without a gap); it never throws. A dry run reads but writes nothing.
 */
const catchUpTape = async (
  state: RunState,
  instrument: FlowInstrument,
  symbol: TapeSymbol
): Promise<string> => {
  const { now, repository } = state.deps;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const write = async (step: () => Promise<void>): Promise<void> => {
    if (!state.dryRun) await step();
  };
  try {
    let gap: Readonly<{ startTime: Date; endTime: Date }> | undefined;
    let dropped = 0;
    for (const row of await repository.tapeGaps(symbol)) {
      if (
        nowSeconds - row.endTime.getTime() / 1000 >
        FLOW_TAPE_GAP_MAX_AGE_SECONDS
      ) {
        await write(() => repository.deleteTapeGap(symbol, row.startTime));
        dropped += 1;
      } else gap ??= row;
    }
    const droppedNote =
      dropped === 0
        ? ""
        : `; ${dropped} tape ${dropped === 1 ? "gap" : "gaps"} older than 1 day ${state.dryRun ? "to drop" : "dropped"}`;
    if (gap === undefined) return droppedNote;
    const { startTime } = gap;
    const gapStart = startTime.getTime() / 1000;
    const gapEnd = gap.endTime.getTime() / 1000;
    let start = gapStart;
    let end = gapEnd;
    const read = await readTape(state, instrument, gapStart, (first) => {
      start = Math.max(gapStart, floorMinute(firstHeldSecond(first) ?? gapEnd));
      end = Math.min(gapEnd, start + FLOW_TAPE_CATCHUP_SECONDS);
      return end;
    });
    const lostMinutes = (Math.min(start, gapEnd) - gapStart) / 60;
    const lostNote =
      lostMinutes > 0 ? `, ${lostMinutes} min not in the ring` : "";
    if (start >= gapEnd) {
      await write(() => repository.deleteTapeGap(symbol, startTime));
      return `${droppedNote}; tape gap of ${lostMinutes} min not in the ring`;
    }
    if (read.last.until + 1 < end) return `${droppedNote}; catch-up waits`;
    const prints = read.prints.filter(([t]) => t >= start && t < end);
    const { items, secondsNote } = await storeTapeRange(
      state,
      instrument,
      read,
      {
        end,
        prints,
        since: start,
      }
    );
    const left = (gapEnd - end) / 60;
    await write(() =>
      left === 0
        ? repository.deleteTapeGap(symbol, startTime)
        : repository.moveTapeGapStart(symbol, startTime, new Date(end * 1000))
    );
    return `${droppedNote}; caught up ${(end - start) / 60} min (${prints.length} prints, ${items} rows)${lostNote}${left > 0 ? `, ${left} gap min left` : ""}${secondsNote}`;
  } catch (error) {
    return tapeFailureNote("; catch-up failed", error);
  }
};

/** The minute of each 5-minute cycle in which a symbol checks its tape against IBKR history. */
const TAPE_AUDIT_MINUTE: Readonly<Record<TapeSymbol, number>> = {
  ES: 1,
  NQ: 3,
};

/** True in the minutes in which the tape of the symbol is checked against IBKR history. */
const tapeAuditTurn = (symbol: TapeSymbol, now: Date): boolean =>
  Math.floor(now.getTime() / 60_000) % FLOW_TAPE_AUDIT_EVERY_MINUTES ===
  TAPE_AUDIT_MINUTE[symbol];

/**
 * Checks the tape against IBKR history in the symbol's turn (tapeAuditTurn): the newest 1000
 * history prints (one IBKR request, only while at most FLOW_IBKR_MAX_RECENT of 6 requests are
 * recent, so /charts keeps priority), then one tape read from the first history second, compared
 * second by second (compareTapeWithHistory) and stored in flow_tape_audits. Only history prints
 * from the minute after the symbol's previous turn, and after the checks already stored in this
 * turn, count, so two checks never overlap. Returns the note for the sample message ("" when it
 * is not the turn); it never throws. A dry run checks but stores nothing.
 */
const auditTape = async (
  state: RunState,
  instrument: FlowInstrument,
  symbol: TapeSymbol
): Promise<string> => {
  const { now } = state.deps;
  if (!tapeAuditTurn(symbol, now)) return "";
  const pacing = await historyPacing(state);
  if (pacing === null) return "; history check skipped (no pacing data)";
  if (pacing.backoffSeconds > 0)
    return "; history check skipped (IBKR pacing back-off)";
  if (pacing.recentRequests > FLOW_IBKR_MAX_RECENT)
    return `; history check skipped (IBKR window ${pacing.recentRequests}/6)`;
  // One TRADES request (quotes off) counts against the window for the later symbols of the run.
  state.pacing = { ...pacing, recentRequests: pacing.recentRequests + 1 };
  try {
    const history = await state.deps.tapeHistory(instrument);
    if (history.cache.stale)
      return "; history check skipped (stale history copy)";
    // From the start of the minute after the previous turn: two checks never compare the same
    // second (in a quiet market 1000 prints span more than 5 minutes).
    const floor =
      floorMinute(Math.floor(now.getTime() / 1000)) -
      (FLOW_TAPE_AUDIT_EVERY_MINUTES - 1) * 60;
    // A second run in the same turn (an operator run) starts after the checks stored before it.
    const stored = await state.deps.repository.readTapeAudits({
      from: new Date(floor * 1000),
      symbol,
      to: new Date(now.getTime() + 1000),
    });
    const start = Math.max(
      floor,
      ...stored.map(({ toSecond }) => toSecond.getTime() / 1000 + 1)
    );
    const trades = history.trades.filter(({ t }) => t >= start);
    if (trades.length === 0)
      return "; history check skipped (no recent history print)";
    const tape = await readTape(
      state,
      instrument,
      Math.min(...trades.map(({ t }) => t))
    );
    if (tape.first.contract?.conId !== history.contract.conId)
      return "; history check skipped (contract differs)";
    const result = compareTapeWithHistory({
      covered: tape.covered,
      history: trades,
      tape: tape.prints,
      until: tape.last.until,
    });
    if (result === null) return "; history check: no covered second to compare";
    if (!state.dryRun)
      await state.deps.repository.insertTapeAudit({
        checkedAt: now,
        comparedSeconds: result.comparedSeconds,
        contract: snapshotContractName(history.contract.localSymbol, symbol),
        fromSecond: new Date(result.fromSecond * 1000),
        historyContracts: result.historyContracts,
        historyTrades: result.historyTrades,
        matchedSeconds: result.matchedSeconds,
        symbol,
        tapeContracts: result.tapeContracts,
        tapeTrades: result.tapeTrades,
        toSecond: new Date(result.toSecond * 1000),
      });
    return `; history check ${result.matchedSeconds} of ${result.comparedSeconds} s match`;
  } catch (error) {
    return tapeFailureNote("; history check failed", error);
  }
};

/**
 * One read of the streamed tape (ES and NQ). It reads from one minute before the minute of the last
 * stored ok sample (tapeCursor) and stores the complete minutes (storeLiveTape). When the look-back
 * limit cut the read, the cut range is stored as tape gaps first. After an ok live read, the
 * run reads one chunk of the oldest tape gap (catchUpTape) and, with a live feed in the symbol's
 * turn, checks the tape against IBKR history (auditTape). Those two steps add notes to the
 * message; they never change the status, the items, the events or the cursor of the sample. The
 * live read sends no IBKR request: no pacing read, no stagger.
 */

export const collectTape = async (
  state: RunState,
  instrument: FlowInstrument
): Promise<Attempt> => {
  // collectTape runs only for the instruments with a streamed tape: ES and NQ (the flow registry
  // test pins it).
  const symbol = instrument.symbol as TapeSymbol;
  const key = sampleKey(symbol, "ticks");
  const { since, skipped, wanted } = tapeCursor(
    state.deps.now,
    state.lastOk.get(key)
  );
  state.last.set(key, state.deps.now);
  const gapNote = skipped
    ? await storeTapeGap(state, symbol, wanted, since)
    : "";
  let read: TapeRead;
  try {
    read = await readTape(state, instrument, since);
  } catch (error) {
    return failed(error);
  }
  const live = await storeLiveTape(state, instrument, read, since);
  // The catch-up runs after an ok live read only: while the feed gives nothing, the cursor does not
  // move, each run cuts the same range again and the ring has nothing new to give. A gap that
  // could not be stored means that the gap table cannot be used.
  const catchUp =
    live.status === "ok" && gapNote === ""
      ? await catchUpTape(state, instrument, symbol)
      : "";
  const audit =
    read.last.stream.state === "live"
      ? await auditTape(state, instrument, symbol)
      : "";
  return {
    events: live.events,
    items: live.items,
    message: tapeMessage(
      live.text,
      skipped,
      `${live.note}${gapNote}${catchUp}${audit}`
    ),
    record: true,
    status: live.status,
  };
};
