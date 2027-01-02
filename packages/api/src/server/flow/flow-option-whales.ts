// What: read and assembly of flow.optionWhales (flow-option-whales.v1): the whale contracts of one
// option ticker over the stored option prints, each with the open interest of the next trading day
// (from the prints, the stored daily history of flow_whale_contracts or the chain snapshots).
// Research only; never a trade signal. Rules: packages/api/src/flow/flow-whale-rules.ts. Doc:
// docs/vertex-rebuild/designs/whale-flow/design.md.
import type {
  FlowOptionGapRecord,
  FlowRepository,
  OptionChainSnapshotsRepository,
} from "@darkfactory/db/server";

import {
  FLOW_OPTION_WHALES_MAX_ROWS,
  FLOW_OPTION_WHALES_VERSION,
  type FlowOptionWhale,
  type FlowOptionWhales,
  type FlowOptionWhalesParsedInput,
} from "../../contracts/flow.ts";
import {
  flowOptionStreamForSymbol,
  flowOptionSymbolForTicker,
} from "../../flow/flow-features.ts";
import { dominantSentiment } from "../../flow/flow-options.ts";
import {
  classifyWhale,
  FLOW_WHALE_RULES,
  FLOW_WHALE_RULES_VERSION,
  whaleCheckDay,
  whaleDte,
  whaleNextDay,
} from "../../flow/flow-whale-rules.ts";
import {
  isNyseTradingDay,
  isoDayOf,
  utcDayOfIso,
} from "../../nyse-calendar.ts";
import { newYorkClock } from "../../signal-alerts.ts";
import { FLOW_RETENTION_DAYS } from "../flow-collect/shared.ts";
import { newYorkTime } from "../merged-bars.ts";

/**
 * Calendar days before today that the read covers: one day less than the store keeps, because the
 * oldest stored day is already partly deleted and its sweep totals would be too small.
 */
export const FLOW_WHALE_DAYS = FLOW_RETENTION_DAYS.flow_option_prints - 1;
/** Contract days read before the open interest rule; far above a stored window of one ticker. */
export const FLOW_WHALE_CANDIDATE_LIMIT = 5000;

type ContractKey = Readonly<{
  day: string;
  expiry: string;
  right: "call" | "put";
  strike: number;
}>;
const keyOf = (contract: ContractKey): string =>
  `${contract.day}|${contract.expiry}|${contract.strike}|${contract.right}`;

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** NYSE trading days from `fromDay` on that overlap a print range the collector has not read yet. */
export const daysWithGaps = (
  gaps: readonly FlowOptionGapRecord[],
  fromDay: string
): string[] => {
  const days = new Set<string>();
  for (const gap of gaps) {
    const last = utcDayOfIso(newYorkClock(gap.endTime).day);
    const first = Math.max(
      utcDayOfIso(newYorkClock(gap.startTime).day),
      utcDayOfIso(fromDay)
    );
    for (let day = first; day <= last; day += 1)
      if (isNyseTradingDay(day)) days.add(isoDayOf(day));
  }
  return [...days].sort();
};

export const readFlowOptionWhales = async (
  repositories: Readonly<{
    chain: Pick<OptionChainSnapshotsRepository, "readOpenInterest"> | undefined;
    flow: Pick<
      FlowRepository,
      | "optionGaps"
      | "readOptionDayOpenInterest"
      | "readWhaleCandidates"
      | "readWhaleContracts"
    >;
  }>,
  input: FlowOptionWhalesParsedInput,
  now: Date
): Promise<FlowOptionWhales> => {
  const symbol = flowOptionSymbolForTicker(input.ticker);
  const { closeMinuteEt } = flowOptionStreamForSymbol(symbol);
  const clock = newYorkClock(now);
  const fromDay = isoDayOf(utcDayOfIso(clock.day) - FLOW_WHALE_DAYS);
  const window = {
    from: newYorkTime(fromDay, 0),
    symbol,
    to: new Date(now.getTime() + 1),
  };
  const [candidates, gaps] = await Promise.all([
    repositories.flow.readWhaleCandidates({
      ...window,
      limit: FLOW_WHALE_CANDIDATE_LIMIT,
      maxDte: FLOW_WHALE_RULES.maxDte,
      minDte: FLOW_WHALE_RULES.minDte,
      minSweepPremium: FLOW_WHALE_RULES.minPremium,
    }),
    repositories.flow.optionGaps(symbol),
  ]);
  const matched = candidates.filter(
    (row) =>
      classifyWhale({ ...row, dte: whaleDte(row.tradeDay, row.expiry) }) !==
      "none"
  );
  const rows = matched.slice(0, FLOW_OPTION_WHALES_MAX_ROWS);
  const contracts = {
    expiries: unique(rows.map((row) => row.expiry)),
    strikes: unique(rows.map((row) => row.strike)),
  };
  const [printRows, storedRows, chainRows] = await Promise.all([
    repositories.flow.readOptionDayOpenInterest({ ...contracts, ...window }),
    repositories.flow.readWhaleContracts({
      from: fromDay,
      ticker: input.ticker,
    }),
    repositories.chain?.readOpenInterest({
      ...contracts,
      tradingDays: unique(
        rows.flatMap((row) => [row.tradeDay, whaleCheckDay(row.tradeDay)])
      ),
      underlying: input.ticker,
    }) ?? [],
  ]);
  const prints = new Map(
    printRows.map((row) => [keyOf(row), row.openInterest])
  );
  const stored = new Map(
    storedRows.map((row) => [keyOf({ ...row, day: row.tradeDay }), row])
  );
  const chain = new Map(
    chainRows.map((row) => [
      keyOf({ ...row, day: row.tradingDay }),
      row.openInterest,
    ])
  );
  return {
    asOf: now.toISOString(),
    fromDay,
    incompleteDays: daysWithGaps(gaps, fromDay),
    rulesVersion: FLOW_WHALE_RULES_VERSION,
    schemaVersion: FLOW_OPTION_WHALES_VERSION,
    ticker: input.ticker,
    truncated:
      matched.length > rows.length ||
      candidates.length === FLOW_WHALE_CANDIDATE_LIMIT,
    whales: rows.map((row): FlowOptionWhale => {
      const dte = whaleDte(row.tradeDay, row.expiry);
      const tradeKey = keyOf({ ...row, day: row.tradeDay });
      const nextKey = keyOf({ ...row, day: whaleCheckDay(row.tradeDay) });
      const history = stored.get(tradeKey);
      return {
        contract: `${input.ticker} ${row.expiry} ${row.strike}${row.right === "call" ? "C" : "P"}`,
        dte,
        early: dte >= FLOW_WHALE_RULES.earlyDte,
        expiry: row.expiry,
        nextDay: whaleNextDay({
          chainOpenInterest: chain.get(nextKey) ?? null,
          chainTradeDayOpenInterest: chain.get(tradeKey) ?? null,
          clock,
          closeMinute: closeMinuteEt,
          historyOpenInterest: history?.historyNextOpenInterest ?? null,
          historyTradeDayOpenInterest: history?.historyOpenInterest ?? null,
          openInterest: row.openInterest,
          printOpenInterest: prints.get(nextKey) ?? null,
          sweepSize: row.sweepSize,
          tradeDay: row.tradeDay,
        }),
        openInterest: row.openInterest,
        otherPremium: row.otherPremium,
        right: row.right,
        sentiment: dominantSentiment(row.bullishPremium, row.bearishPremium),
        strike: row.strike,
        sweepPremium: row.sweepPremium,
        sweepSize: row.sweepSize,
        sweeps: row.sweeps,
        tradeDay: row.tradeDay,
      };
    }),
    withinOpenInterest: candidates.length - matched.length,
  };
};
