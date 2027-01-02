// What: the whale_oi source of flow.collect. When the prints of a trading day are complete, at the
// start of the next session, it stores the whale contracts of that day (flow_whale_contracts). Then
// it reads the open interest of each one from the daily history of Quant Data and stores the
// result. One request holds every session of a contract, so a late run loses nothing.
// Research only: nothing here places, changes or cancels orders. Doc: docs/vertex-rebuild/flow-pipeline.md.
import type {
  FlowRepository,
  FlowWhaleAttemptRecord,
  FlowWhaleContractKey,
  FlowWhaleContractRecord,
} from "@darkfactory/db/server";

import {
  FLOW_OPTION_PRINT_SYMBOLS,
  type FlowOptionPrintSymbol,
} from "../../contracts/flow.ts";
import {
  type ContractOpenInterestHistory,
  contractOpenInterestRequest,
  parseContractOpenInterest,
} from "../../flow/flow-contract-open-interest.ts";
import {
  flowOptionStreamForSymbol,
  flowOptionSymbolForTicker,
} from "../../flow/flow-features.ts";
import {
  classifyWhale,
  FLOW_WHALE_RULES,
  FLOW_WHALE_RULES_VERSION,
  whaleCheckDay,
  whaleDte,
  whaleHistoryCounts,
  whaleNextDay,
} from "../../flow/flow-whale-rules.ts";
import {
  isNyseTradingDay,
  isoDayOf,
  utcDayOfIso,
} from "../../nyse-calendar.ts";
import { newYorkClock } from "../../signal-alerts.ts";
import {
  type Attempt,
  FLOW_WHALE_OI_REQUESTS,
  notDue,
  unavailableAttempt,
} from "../flow-collect/shared.ts";
import { newYorkTime } from "../merged-bars.ts";
import type { QuantDataClient, QuantDataResult } from "../quantdata-client.ts";
import {
  daysWithGaps,
  FLOW_WHALE_CANDIDATE_LIMIT,
  FLOW_WHALE_DAYS,
} from "./flow-option-whales.ts";

/** Quant Data shows the open interest of a session after the session starts. */
const WHALE_OI_FROM_MINUTE = 9 * 60 + 30;
/** A contract without a count is asked again at most this often. */
export const WHALE_OI_RETRY_SECONDS = 3 * 3600;
/** From this many days after the check day an answer without a count is the final result. */
export const WHALE_OI_GIVE_UP_DAYS = 10;
/** A day whose prints are not read to the end waits at most this many days for them. */
export const WHALE_PRINT_WAIT_DAYS = 5;
const CACHE_TTL_MS = 60_000;

export type WhaleOpenInterestDeps = Readonly<{
  client: QuantDataClient | null;
  /** Dry run: request and grade, store nothing. */
  dryRun: boolean;
  now: Date;
  repository: FlowRepository;
  signal?: AbortSignal | undefined;
}>;

type Clock = ReturnType<typeof newYorkClock>;

const daysBetween = (from: string, to: string): number =>
  utcDayOfIso(to) - utcDayOfIso(from);

/**
 * The days on which prints of a symbol can still be missing. The last prints of a day are read at the
 * start of the next session, so a day is complete when a print of a later day is stored and no range
 * is left to read.
 */
const unreadDays = async (
  repository: FlowRepository,
  symbol: FlowOptionPrintSymbol,
  days: Iterable<string>
): Promise<string[]> => {
  const newest = await repository.newestOptionPrintAt(symbol);
  const newestDay = newest === null ? "" : newYorkClock(newest).day;
  const gaps = await repository.optionGaps(symbol);
  return [...days].filter(
    (day) => day >= newestDay || daysWithGaps(gaps, day).includes(day)
  );
};

/** The whale contracts of every finished trading day that holds no stored contract yet. */
const findWhales = async (
  { now, repository }: WhaleOpenInterestDeps,
  today: string
): Promise<FlowWhaleContractRecord[]> => {
  const end = utcDayOfIso(today);
  const from = isoDayOf(end - FLOW_WHALE_DAYS);
  const stored = new Set(await repository.whaleContractDays(from));
  const missing = new Set<string>();
  for (let day = utcDayOfIso(from); day < end; day += 1)
    if (isNyseTradingDay(day) && !stored.has(isoDayOf(day)))
      missing.add(isoDayOf(day));
  const [first] = missing;
  // A day without one whale contract stays missing and is read again: a few short queries per run.
  if (first === undefined) return [];
  const whales: FlowWhaleContractRecord[] = [];
  for (const symbol of FLOW_OPTION_PRINT_SYMBOLS) {
    for (const day of await unreadDays(repository, symbol, missing))
      if (daysBetween(day, today) < WHALE_PRINT_WAIT_DAYS) missing.delete(day);
    const candidates = await repository.readWhaleCandidates({
      from: newYorkTime(first, 0),
      limit: FLOW_WHALE_CANDIDATE_LIMIT,
      maxDte: FLOW_WHALE_RULES.maxDte,
      minDte: FLOW_WHALE_RULES.minDte,
      minSweepPremium: FLOW_WHALE_RULES.minPremium,
      symbol,
      to: newYorkTime(today, 0),
    });
    for (const { openInterest, ...row } of candidates) {
      const dte = whaleDte(row.tradeDay, row.expiry);
      if (
        openInterest === null ||
        classifyWhale({ ...row, dte, openInterest }) !== "whale"
      )
        continue;
      whales.push({
        ...row,
        attempts: 0,
        checkDay: whaleCheckDay(row.tradeDay),
        foundAt: now,
        gradedAt: null,
        historyNextOpenInterest: null,
        historyOpenInterest: null,
        lastAttemptAt: null,
        lastMessage: null,
        nextOpenInterest: null,
        nextSource: null,
        openInterest,
        rulesVersion: FLOW_WHALE_RULES_VERSION,
        state: "waiting",
        ticker: flowOptionStreamForSymbol(symbol).optionsTicker,
      });
    }
  }
  return whales.filter((row) => missing.has(row.tradeDay));
};

/** The largest open interest on the contract's own prints of the check day, or null. */
const printOpenInterest = async (
  repository: FlowRepository,
  row: FlowWhaleContractRecord
): Promise<number | null> => {
  const counts = await repository.readOptionDayOpenInterest({
    expiries: [row.expiry],
    from: newYorkTime(row.checkDay, 0),
    strikes: [row.strike],
    symbol: flowOptionSymbolForTicker(row.ticker),
    to: newYorkTime(isoDayOf(utcDayOfIso(row.checkDay) + 1), 0),
  });
  return (
    counts.find((count) => count.right === row.right)?.openInterest ?? null
  );
};

const keyOf = (row: FlowWhaleContractRecord): FlowWhaleContractKey => ({
  expiry: row.expiry,
  right: row.right,
  strike: row.strike,
  ticker: row.ticker,
  tradeDay: row.tradeDay,
});

/** What one answered request says about a contract. */
const gradeWhale = (
  row: FlowWhaleContractRecord,
  history: ContractOpenInterestHistory,
  print: number | null,
  clock: Clock,
  now: Date
): FlowWhaleAttemptRecord => {
  // An answer without any session does not remove the counts of an earlier answer.
  const counts =
    history.size === 0
      ? {
          nextOpenInterest: row.historyNextOpenInterest,
          tradeDayOpenInterest: row.historyOpenInterest,
        }
      : whaleHistoryCounts(history, row.tradeDay);
  const next = whaleNextDay({
    chainOpenInterest: null,
    chainTradeDayOpenInterest: null,
    clock,
    closeMinute: flowOptionStreamForSymbol(
      flowOptionSymbolForTicker(row.ticker)
    ).closeMinuteEt,
    historyOpenInterest: counts.nextOpenInterest,
    historyTradeDayOpenInterest: counts.tradeDayOpenInterest,
    openInterest: row.openInterest,
    printOpenInterest: print,
    sweepSize: row.sweepSize,
    tradeDay: row.tradeDay,
  });
  // A result from prints alone waits for the history, so that the row can hold both counts.
  const final =
    daysBetween(row.checkDay, clock.day) >= WHALE_OI_GIVE_UP_DAYS ||
    (next.openInterest !== null && counts.nextOpenInterest !== null);
  const shown = (count: number | null) => count ?? "no count";
  return {
    ...keyOf(row),
    gradedAt: final ? now : null,
    historyNextOpenInterest: counts.nextOpenInterest,
    historyOpenInterest: counts.tradeDayOpenInterest,
    lastAttemptAt: now,
    lastMessage: `history: ${shown(counts.tradeDayOpenInterest)} on ${row.tradeDay} (prints ${row.openInterest}), ${shown(counts.nextOpenInterest)} on ${row.checkDay} (prints ${shown(print)})`,
    nextOpenInterest: final ? next.openInterest : null,
    nextSource:
      final && next.openInterest !== null
        ? next.source === "prints"
          ? "prints"
          : "history"
        : null,
    state: final ? next.state : "waiting",
  };
};

/** HTTP 422 is "data-unavailable". Every other refusal is a failure, also a request that is wrong. */
const answeredWithoutData = (result: QuantDataResult): boolean =>
  !result.ok && result.httpStatus === 422;

/** Requests that left no mark at Quant Data: held back by the budget, a cooldown or the quota. */
const notSent = (result: QuantDataResult): boolean =>
  !result.ok &&
  (result.reason === "reserved" ||
    (result.reason === "rate_limited" && result.httpStatus === undefined));

/** The whale_oi attempt of one flow.collect run (at most FLOW_WHALE_OI_REQUESTS requests). */
export const collectWhaleOpenInterest = async (
  deps: WhaleOpenInterestDeps
): Promise<Attempt> => {
  const { client, dryRun, now, repository } = deps;
  if (client === null) return notDue("QuantData not configured");
  const clock = newYorkClock(now);
  const found = await findWhales(deps, clock.day);
  const added = dryRun
    ? found.length
    : await repository.insertWhaleContracts(found);
  const checkDayTo =
    clock.minute >= WHALE_OI_FROM_MINUTE
      ? clock.day
      : isoDayOf(utcDayOfIso(clock.day) - 1);
  const waiting = await repository.waitingWhaleContracts({
    checkDayTo,
    limit: FLOW_WHALE_OI_REQUESTS,
    triedBefore: new Date(now.getTime() - WHALE_OI_RETRY_SECONDS * 1000),
  });
  // A dry run stored nothing, so it looks at the contracts that it found.
  const queue = dryRun
    ? [...waiting, ...found.filter((row) => row.checkDay <= checkDayTo)].slice(
        0,
        FLOW_WHALE_OI_REQUESTS
      )
    : waiting;
  let asked = 0;
  let graded = 0;
  // A dry run stores no row, so its sample shows the counts of the last contract.
  let example = "";
  const summary = () =>
    `${added} whale contracts found, ${asked} asked, ${graded} graded${example}`;
  for (const row of queue) {
    if (deps.signal?.aborted) break;
    const result = await client.request(
      "openInterestOverTime",
      contractOpenInterestRequest(row),
      CACHE_TTL_MS
    );
    if (notSent(result)) break;
    const parsed = result.ok
      ? parseContractOpenInterest(result.data, row.right)
      : answeredWithoutData(result)
        ? { history: new Map<string, number>(), ok: true as const }
        : { message: result.message, ok: false as const };
    if (!parsed.ok) {
      // The contract goes to the end of the line, so one bad answer does not hold up the others.
      if (!dryRun)
        await repository.recordWhaleAttempt({
          ...keyOf(row),
          gradedAt: null,
          historyNextOpenInterest: row.historyNextOpenInterest,
          historyOpenInterest: row.historyOpenInterest,
          lastAttemptAt: now,
          lastMessage: parsed.message.slice(0, 300),
          nextOpenInterest: null,
          nextSource: null,
          state: "waiting",
        });
      return unavailableAttempt(`${parsed.message}; ${summary()}`);
    }
    asked += 1;
    const attempt = gradeWhale(
      row,
      parsed.history,
      await printOpenInterest(repository, row),
      clock,
      now
    );
    if (attempt.state !== "waiting") graded += 1;
    if (dryRun)
      example = `; ${row.ticker} ${row.expiry} ${row.strike} ${row.right} ${attempt.lastMessage}`;
    else await repository.recordWhaleAttempt(attempt);
  }
  return {
    events: 0,
    items: added + graded,
    message: summary(),
    record: true,
    status: added + graded > 0 ? "ok" : "empty",
  };
};
