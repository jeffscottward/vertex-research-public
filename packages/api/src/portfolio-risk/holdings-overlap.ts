// What: overlap of each idea of a stored redeployment plan with the names held now: the highest
// correlation of one year of daily returns with a held name, and the beta to SPY.
// Why: the plan checks max loss and premium caps, but nothing said that an idea moves with a name
// already held (card vertex-redeployment-overlap-column).
// Pure functions, no I/O. Information only: no gate, size or ranking reads this.
// Used by: packages/api/src/server/daily-redeployment.ts.
import {
  PORTFOLIO_RISK_BENCHMARK,
  PORTFOLIO_RISK_MIN_OBSERVATIONS,
} from "../contracts/portfolio-risk.ts";
import type {
  DailyRedeploymentHoldingsOverlapOutput,
  RedeploymentIdeaOverlap,
} from "../contracts/redeployment-overlap.ts";
import { historyReturns, type RiskHistory } from "./history-returns.ts";
import { pairStats, returnColumns } from "./portfolio-risk-math.ts";

/** What is held now. `names` null: unknown, and `reason` says why. */
export type OverlapHoldings = Readonly<{
  connected: boolean;
  dataAsOf: string | null;
  names: readonly string[] | null;
  notCompared: number;
  reason: string | null;
}>;

// One spelling per share class (plan "BRK-B" or "BRK.B"), in the IBKR form "BRK B" that the history
// service takes and the risk report requests.
const canonical = (symbol: string): string =>
  symbol
    .trim()
    .toUpperCase()
    .replace(/[ .-]+([A-Z])$/u, " $1");

const distinct = (symbols: readonly string[]): string[] => [
  ...new Set(symbols.map(canonical)),
];

/**
 * Closes to load: benchmark, held names, then ideas. Held names come before ideas because a maximum
 * over only a part of the held names can miss the real one.
 */
export const overlapSymbols = (
  ideas: readonly string[],
  held: readonly string[] | null
): string[] => distinct([PORTFOLIO_RISK_BENCHMARK, ...(held ?? []), ...ideas]);

type Columns = ReadonlyMap<string, Float64Array>;

const noEstimate = (reason: string) =>
  ({ reason, status: "no_estimate" }) as const;

const highestCorrelation = (
  symbol: string,
  own: Float64Array,
  held: readonly string[],
  notCompared: number,
  columns: Columns
): RedeploymentIdeaOverlap["correlation"] => {
  if (held.length === 0)
    return noEstimate(
      notCompared === 0
        ? "No stock or option is held"
        : "No held row could be read as a stock or option"
    );
  const covered = held.filter((name) => columns.has(name));
  if (covered.length === 0)
    return noEstimate("No held name has enough daily history");
  const pairs = covered
    .flatMap((heldSymbol) => {
      const { correlation, observations } = pairStats(
        own,
        columns.get(heldSymbol) as Float64Array
      );
      return correlation === null ||
        observations < PORTFOLIO_RISK_MIN_OBSERVATIONS
        ? []
        : [{ correlation, heldSymbol, observations }];
    })
    .toSorted((left, right) => right.correlation - left.correlation);
  const [highest] = pairs;
  return highest === undefined
    ? noEstimate(
        `No held name has ${PORTFOLIO_RISK_MIN_OBSERVATIONS} comparable daily returns in common with ${symbol}`
      )
    : { ...highest, comparedNames: pairs.length, status: "estimate" };
};

const betaToBenchmark = (
  symbol: string,
  own: Float64Array,
  columns: Columns,
  benchmarkGap: string | undefined
): RedeploymentIdeaOverlap["beta"] => {
  const market = columns.get(PORTFOLIO_RISK_BENCHMARK);
  if (market === undefined)
    return noEstimate(`${PORTFOLIO_RISK_BENCHMARK}: ${benchmarkGap}`);
  const { beta, observations } = pairStats(own, market);
  return beta === null || observations < PORTFOLIO_RISK_MIN_OBSERVATIONS
    ? noEstimate(
        `${symbol} and ${PORTFOLIO_RISK_BENCHMARK} have fewer than ${PORTFOLIO_RISK_MIN_OBSERVATIONS} comparable daily returns in common`
      )
    : { beta, observations, status: "estimate" };
};

/** Overlap of every idea. `history` holds one entry per symbol of overlapSymbols(ideas, names). */
export const buildHoldingsOverlap = ({
  history,
  holdings,
  ideas,
  now,
  planDate,
}: Readonly<{
  history: readonly RiskHistory[];
  holdings: OverlapHoldings;
  // Symbols of the plan's positions, in plan order.
  ideas: readonly string[];
  now: Date;
  planDate: string | null;
}>): DailyRedeploymentHoldingsOverlapOutput => {
  const held = holdings.names === null ? null : distinct(holdings.names);
  const { missing, returns } = historyReturns(
    new Map(history.map((entry) => [entry.symbol, entry])),
    overlapSymbols(ideas, held)
  );
  const columns = returnColumns(returns);
  const gaps = new Map(missing.map((entry) => [entry.symbol, entry.reason]));

  const overlapOf = (symbol: string): RedeploymentIdeaOverlap => {
    const name = canonical(symbol);
    const own = columns.get(name);
    const alreadyHeld = held === null ? null : held.includes(name);
    if (own === undefined) {
      const gap = noEstimate(`${symbol}: ${gaps.get(name)}`);
      return { alreadyHeld, beta: gap, correlation: gap, symbol };
    }
    return {
      alreadyHeld,
      beta: betaToBenchmark(
        symbol,
        own,
        columns,
        gaps.get(PORTFOLIO_RISK_BENCHMARK)
      ),
      correlation:
        held === null
          ? noEstimate(holdings.reason ?? "The held names were not read")
          : highestCorrelation(
              symbol,
              own,
              held,
              holdings.notCompared,
              columns
            ),
      symbol,
    };
  };

  return {
    asOf: now.toISOString(),
    holdings: {
      connected: holdings.connected,
      dataAsOf: holdings.dataAsOf,
      missingHistory: missing.filter((entry) => held?.includes(entry.symbol)),
      names: held?.length ?? null,
      notCompared: holdings.notCompared,
      reason: holdings.reason,
    },
    ideas: [...new Set(ideas)].map(overlapOf),
    planDate,
  };
};
