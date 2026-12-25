// What: builds the read-only portfolio risk report (ibkrMonitor.riskReport) from one positions
// snapshot and daily closes: historical 1-day VaR and ES (full repricing), concentration over 10%
// of net liquidation, return correlation over 0.8, SPY-beta stress at -5/-10/-20%, net Greeks,
// options that can turn into shares (share-risk.ts) and a 3-line summary. Card vertex-quants-md-risk-report; see docs/vertex-rebuild/portfolio-risk-report.md.
// Why: the Portfolio page showed positions but no combined risk view.
// Pure function of its inputs, no I/O. Research numbers only: nothing here places, changes or
// cancels an order, and no risk setting, cap or gate is read or changed.
import type { DailyClose } from "../basket-index.ts";
import {
  PORTFOLIO_MONITOR_MAX_ROWS,
  type PortfolioMonitorOutput,
  type PortfolioMonitorPosition,
} from "../contracts/portfolio-monitor.ts";
import {
  PORTFOLIO_RISK_BENCHMARK,
  PORTFOLIO_RISK_CONCENTRATION_LIMIT_PCT,
  PORTFOLIO_RISK_CONFIDENCES,
  PORTFOLIO_RISK_CORRELATION_LIMIT,
  PORTFOLIO_RISK_MAX_OBSERVATIONS,
  PORTFOLIO_RISK_MAX_PAIRS,
  PORTFOLIO_RISK_MIN_OBSERVATIONS,
  PORTFOLIO_RISK_STRESS_SHOCKS,
  PORTFOLIO_RISK_WORST_NAMES,
  type PortfolioRiskBeta,
  type PortfolioRiskConcentrationRow,
  type PortfolioRiskCorrelationPair,
  type PortfolioRiskReportOutput,
  type PortfolioRiskSkip,
  type PortfolioRiskStressScenario,
  type PortfolioRiskVar,
  type PortfolioShareRisk,
} from "../contracts/portfolio-risk.ts";
import {
  blackScholes,
  type OptionRight,
  yearsToExpiry,
} from "../options/options-chain-greeks.ts";
import { parsePositionOptionContract } from "../position-option-contract.ts";
import {
  alignReturns,
  dailyReturns,
  impliedVolatility,
  MAX_VOLATILITY,
  MIN_VOLATILITY,
  optionValue,
  pairStats,
  RISK_FREE_RATE,
  returnColumns,
  tailRisk,
} from "./portfolio-risk-math.ts";
import { buildShareRisk } from "./share-risk.ts";
import type { UnderlyingQuote } from "./underlying-quote.ts";

export type RiskHistory = Readonly<{
  symbol: string;
  closes: readonly DailyClose[] | null;
  // Why closes is null (from the history loader).
  reason: string | null;
}>;

export type PortfolioRiskInput = Readonly<{
  snapshot: PortfolioMonitorOutput;
  history: readonly RiskHistory[];
  // Current price and dividends of the underlyings of shareRiskSymbols(snapshot, now).
  quotes: ReadonlyMap<string, UnderlyingQuote>;
  now: Date;
}>;

// One VaR scenario moves the clock one calendar day.
const ONE_DAY_YEARS = 1 / 365;
// A stressed price never falls below 1% of today's price.
const MIN_SHOCKED_RETURN = -0.99;
// Contract multiplier when the row does not imply one (US equity options).
const DEFAULT_MULTIPLIER = 100;
// Names listed in one summary line or note before "+N more".
const LISTED_NAMES = 3;

type Stock = Readonly<{
  kind: "stock";
  underlying: string;
  marketValue: number;
}>;

type Option = Readonly<{
  kind: "option";
  underlying: string;
  marketValue: number;
  right: OptionRight;
  strike: number;
  years: number;
  volatility: number;
  clamped: boolean;
  spot: number;
  // Quantity times multiplier (negative when short).
  shares: number;
  // Model value per share today.
  value: number;
  deltaDollars: number;
  gammaDollarsPer1Pct: number;
  vegaPerVolPoint: number;
  thetaPerDay: number;
}>;

type Instrument = Stock | Option;

const upper = (text: string): string => text.trim().toUpperCase();

const underlyingOf = (position: PortfolioMonitorPosition): string | null => {
  const kind = upper(position.secType);
  if (kind === "STK") return upper(position.symbol) || null;
  if (kind === "OPT")
    return parsePositionOptionContract(position)?.symbol ?? null;
  return null;
};

/** Benchmark first, then each underlying of a stock or option row (the history to load). */
export const riskReportSymbols = (
  snapshot: Pick<PortfolioMonitorOutput, "positions">
): string[] => [
  ...new Set([
    PORTFOLIO_RISK_BENCHMARK,
    ...snapshot.positions
      .filter((position) => position.position !== 0)
      .map(underlyingOf)
      .filter((symbol): symbol is string => symbol !== null),
  ]),
];

const lastClose = (closes: readonly DailyClose[]): number | null => {
  const latest = closes
    .filter((close) => Number.isFinite(close.close) && close.close > 0)
    .toSorted((left, right) => right.date.localeCompare(left.date))[0];
  return latest?.close ?? null;
};

// Underlying price: the live last price of a held stock row first, else the latest daily close.
const underlyingPrices = (
  positions: readonly PortfolioMonitorPosition[],
  history: ReadonlyMap<string, RiskHistory>
): ReadonlyMap<string, number> => {
  const prices = new Map<string, number>();
  for (const position of positions) {
    if (upper(position.secType) === "STK" && (position.last ?? 0) > 0)
      prices.set(upper(position.symbol), position.last as number);
  }
  for (const [symbol, entry] of history) {
    const close = entry.closes === null ? null : lastClose(entry.closes);
    if (!prices.has(symbol) && close !== null) prices.set(symbol, close);
  }
  return prices;
};

const isoDate = (yyyymmdd: string): string =>
  `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;

const toOption = (
  position: PortfolioMonitorPosition,
  prices: ReadonlyMap<string, number>,
  now: Date
): Option | string => {
  const contract = parsePositionOptionContract(position);
  if (contract === null) return "Option contract not recognized";
  const mark = position.last;
  if (mark === null || !(mark > 0)) return "No option mark price";
  const years = yearsToExpiry(isoDate(contract.expiry), now);
  if (!(years > 0)) return "Option at or past expiry";
  const spot = prices.get(contract.symbol);
  if (spot === undefined) return `No price for underlying ${contract.symbol}`;
  const right: OptionRight = contract.right === "P" ? "put" : "call";
  const { volatility, clamped } = impliedVolatility(
    right,
    mark,
    spot,
    contract.strike,
    years
  );
  const greeks = blackScholes({
    dividendYield: 0,
    rate: RISK_FREE_RATE,
    right,
    spot,
    strike: contract.strike,
    volatility,
    years,
  });
  if (greeks === null) return "Option could not be priced";
  const multiplier =
    position.marketValue === null
      ? DEFAULT_MULTIPLIER
      : Math.abs(position.marketValue / (position.position * mark));
  const shares = position.position * multiplier;
  return {
    clamped,
    deltaDollars: greeks.delta * spot * shares,
    gammaDollarsPer1Pct: greeks.gamma * spot * spot * 0.01 * shares,
    kind: "option",
    marketValue: position.marketValue ?? mark * shares,
    right,
    shares,
    spot,
    strike: contract.strike,
    thetaPerDay: greeks.theta * shares,
    underlying: contract.symbol,
    value: optionValue(right, spot, contract.strike, years, volatility),
    vegaPerVolPoint: greeks.vega * shares,
    volatility,
    years,
  };
};

const toInstrument = (
  position: PortfolioMonitorPosition,
  prices: ReadonlyMap<string, number>,
  now: Date
): Instrument | string => {
  if (position.position === 0) return "Flat position (quantity 0)";
  const kind = upper(position.secType);
  if (kind === "OPT") return toOption(position, prices, now);
  if (kind !== "STK")
    return kind === ""
      ? "IBKR sent no security type; only stocks and options are modelled"
      : `${kind} positions are not modelled (stocks and options only)`;
  const marketValue =
    position.marketValue ??
    (position.last === null ? null : position.last * position.position);
  if (marketValue === null) return "No market value or last price";
  return { kind: "stock", marketValue, underlying: upper(position.symbol) };
};

const deltaOf = (instrument: Instrument): number =>
  instrument.kind === "stock"
    ? instrument.marketValue
    : instrument.deltaDollars;

// Value change of one instrument when its underlying returns `change` and `elapsed` years pass.
const pnlOf = (
  instrument: Instrument,
  change: number,
  elapsed: number
): number => {
  if (instrument.kind === "stock") return instrument.marketValue * change;
  const moved = optionValue(
    instrument.right,
    instrument.spot * (1 + change),
    instrument.strike,
    instrument.years - elapsed,
    instrument.volatility
  );
  return (moved - instrument.value) * instrument.shares;
};

// Up to LISTED_NAMES names, then "+N more" counted against `total` (the list may be capped).
const listNames = (names: readonly string[], total = names.length): string => {
  const shown = names.slice(0, LISTED_NAMES).join(", ");
  return total > LISTED_NAMES
    ? `${shown}, +${total - LISTED_NAMES} more`
    : shown;
};

const dollars = (value: number): string => {
  const rounded = Math.round(value);
  const amount = `$${Math.abs(rounded).toLocaleString("en-US")}`;
  return rounded < 0 ? `-${amount}` : amount;
};

const ofNlv = (pct: number | null): string =>
  pct === null ? "" : ` (${pct.toFixed(1)}% NLV)`;

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

type Returns = ReadonlyMap<string, ReadonlyMap<string, number>>;

const varReport = (
  instruments: readonly Instrument[],
  returns: Returns,
  percent: (value: number) => number | null
): Readonly<{ valueAtRisk: PortfolioRiskVar | null; note: string | null }> => {
  if (instruments.length === 0)
    return {
      note: "No stock or option position to model",
      valueAtRisk: null,
    };
  const names = [...new Set(instruments.map((item) => item.underlying))];
  const covered = names.filter((name) => returns.has(name));
  const left = names.filter((name) => !returns.has(name));
  if (covered.length === 0)
    return {
      note: "No position has enough daily history",
      valueAtRisk: null,
    };
  const aligned = alignReturns(
    covered.map((name) => returns.get(name) as ReadonlyMap<string, number>)
  );
  if (aligned.dates.length < PORTFOLIO_RISK_MIN_OBSERVATIONS)
    return {
      note: `Only ${aligned.dates.length} daily returns are common to all names; ${PORTFOLIO_RISK_MIN_OBSERVATIONS} needed`,
      valueAtRisk: null,
    };
  const columnOf = new Map(
    covered.map((name, index) => [name, aligned.columns[index]])
  );
  const scenarios = aligned.dates.map((_, day) =>
    instruments.reduce((total, instrument) => {
      const column = columnOf.get(instrument.underlying);
      return column === undefined
        ? total
        : total + pnlOf(instrument, column[day] as number, ONE_DAY_YEARS);
    }, 0)
  );
  return {
    note:
      left.length === 0
        ? null
        : `Leaves out ${listNames(left)} (not enough daily history)`,
    valueAtRisk: {
      from: aligned.dates[0] as string,
      levels: PORTFOLIO_RISK_CONFIDENCES.map((confidence) => {
        const tail = tailRisk(scenarios, confidence);
        return {
          confidence,
          ...tail,
          expectedShortfallPct: percent(tail.expectedShortfall),
          valueAtRiskPct: percent(tail.valueAtRisk),
        };
      }),
      scenarios: scenarios.length,
      to: aligned.dates.at(-1) as string,
    },
  };
};

type Columns = ReadonlyMap<string, Float64Array>;

const correlationPairs = (
  names: readonly string[],
  columns: Columns
): Readonly<{
  pairsChecked: number;
  flaggedCount: number;
  flagged: PortfolioRiskCorrelationPair[];
}> => {
  const usable = names.filter((name) => columns.has(name)).toSorted();
  let pairsChecked = 0;
  const flagged: PortfolioRiskCorrelationPair[] = [];
  usable.forEach((first, index) => {
    const own = columns.get(first) as Float64Array;
    for (const second of usable.slice(index + 1)) {
      const stats = pairStats(own, columns.get(second) as Float64Array);
      if (stats.observations < PORTFOLIO_RISK_MIN_OBSERVATIONS) continue;
      pairsChecked += 1;
      if (
        stats.correlation !== null &&
        stats.correlation > PORTFOLIO_RISK_CORRELATION_LIMIT
      )
        flagged.push({
          correlation: stats.correlation,
          first,
          observations: stats.observations,
          second,
        });
    }
  });
  return {
    flagged: flagged
      .toSorted((left, right) => right.correlation - left.correlation)
      .slice(0, PORTFOLIO_RISK_MAX_PAIRS),
    flaggedCount: flagged.length,
    pairsChecked,
  };
};

const betaRows = (
  names: readonly string[],
  columns: Columns
): PortfolioRiskBeta[] => {
  const market = columns.get(PORTFOLIO_RISK_BENCHMARK);
  return names.map((underlying) => {
    const own = columns.get(underlying);
    if (own === undefined || market === undefined)
      return { beta: null, observations: 0, underlying };
    const stats = pairStats(own, market);
    return {
      beta:
        stats.observations < PORTFOLIO_RISK_MIN_OBSERVATIONS
          ? null
          : stats.beta,
      observations: stats.observations,
      underlying,
    };
  });
};

const stressScenarios = (
  instruments: readonly Instrument[],
  betas: ReadonlyMap<string, number>,
  percent: (value: number) => number | null
): PortfolioRiskStressScenario[] =>
  betas.size === 0
    ? []
    : PORTFOLIO_RISK_STRESS_SHOCKS.map((shock) => {
        const byName = new Map<string, number>();
        for (const instrument of instruments) {
          const exposure = betas.get(instrument.underlying);
          if (exposure === undefined) continue;
          const change = Math.max(MIN_SHOCKED_RETURN, exposure * shock);
          byName.set(
            instrument.underlying,
            (byName.get(instrument.underlying) ?? 0) +
              pnlOf(instrument, change, 0)
          );
        }
        const pnl = [...byName.values()].reduce((sum, value) => sum + value, 0);
        return {
          pnl,
          pnlPct: percent(pnl),
          shockPct: Math.round(shock * 1000) / 10,
          worst: [...byName]
            .map(([underlying, value]) => ({ pnl: value, underlying }))
            .filter((row) => row.pnl < 0)
            .toSorted((left, right) => left.pnl - right.pnl)
            .slice(0, PORTFOLIO_RISK_WORST_NAMES),
        };
      });

const concentrationRows = (
  instruments: readonly Instrument[],
  percent: (value: number) => number | null
): PortfolioRiskConcentrationRow[] => {
  const groups = new Map<string, Instrument[]>();
  for (const instrument of instruments)
    groups.set(instrument.underlying, [
      ...(groups.get(instrument.underlying) ?? []),
      instrument,
    ]);
  return [...groups]
    .map(([underlying, members]) => {
      const marketValue = members.reduce(
        (sum, member) => sum + member.marketValue,
        0
      );
      const deltaDollars = members.reduce(
        (sum, member) => sum + deltaOf(member),
        0
      );
      const marketValuePct = percent(marketValue);
      const deltaPct = percent(deltaDollars);
      return {
        deltaDollars,
        deltaPct,
        flagged:
          Math.max(Math.abs(marketValuePct ?? 0), Math.abs(deltaPct ?? 0)) >
          PORTFOLIO_RISK_CONCENTRATION_LIMIT_PCT,
        marketValue,
        marketValuePct,
        positions: members.length,
        underlying,
      };
    })
    .toSorted(
      (left, right) =>
        Math.max(Math.abs(right.marketValue), Math.abs(right.deltaDollars)) -
        Math.max(Math.abs(left.marketValue), Math.abs(left.deltaDollars))
    );
};

const varLine = (
  valueAtRisk: PortfolioRiskVar | null,
  note: string | null
): string => {
  if (valueAtRisk === null)
    return `1-day VaR and ES not computed: ${note as string}.`;
  const [ninetyFive, ninetyNine] = valueAtRisk.levels as [
    PortfolioRiskVar["levels"][number],
    PortfolioRiskVar["levels"][number],
  ];
  return `1-day historical VaR 95% ${dollars(ninetyFive.valueAtRisk)}${ofNlv(ninetyFive.valueAtRiskPct)}, ES ${dollars(ninetyFive.expectedShortfall)}; 99% VaR ${dollars(ninetyNine.valueAtRisk)}, ES ${dollars(ninetyNine.expectedShortfall)}${ofNlv(ninetyNine.expectedShortfallPct)} over ${valueAtRisk.scenarios} days.`;
};

const stressLine = (
  scenarios: readonly PortfolioRiskStressScenario[],
  greeks: PortfolioRiskReportOutput["greeks"]
): string => {
  const stress =
    scenarios.length === 0
      ? "SPY-beta stress not computed: no name has a beta to SPY."
      : `SPY-beta stress: ${scenarios
          .map(
            (scenario) =>
              `${scenario.shockPct}% ${dollars(scenario.pnl)}${ofNlv(scenario.pnlPct)}`
          )
          .join(", ")}.`;
  const weighted =
    greeks.betaWeightedDeltaDollars === null
      ? ""
      : ` (SPY-beta weighted ${dollars(greeks.betaWeightedDeltaDollars)})`;
  return `${stress} Net delta ${dollars(greeks.deltaDollars)}${weighted}, gamma ${dollars(greeks.gammaDollarsPer1Pct)} per 1%, vega ${dollars(greeks.vegaPerVolPoint)} per vol point, theta ${dollars(greeks.thetaPerDay)} per day.`;
};

const shareRiskText = ({ notChecked, rows }: PortfolioShareRisk): string => {
  const count = (status: PortfolioShareRisk["rows"][number]["status"]) =>
    rows.filter((row) => row.status === status).length;
  const parts = [
    [count("high"), "at risk now"],
    [count("watch"), "to watch"],
    [count("incomplete") + notChecked.length, "not fully checked"],
  ]
    .filter(([size]) => size !== 0)
    .map(([size, label]) => `${size} ${label}`);
  return parts.length === 0
    ? ""
    : ` Options that can turn into shares: ${parts.join(", ")}.`;
};

const flagLine = (
  rows: readonly PortfolioRiskConcentrationRow[],
  pairs: readonly PortfolioRiskCorrelationPair[],
  pairCount: number,
  nlvKnown: boolean,
  skipped: number,
  shareRisk: PortfolioShareRisk
): string => {
  const heavy = rows.filter((row) => row.flagged);
  const concentration = nlvKnown
    ? heavy.length === 0
      ? `No name over ${PORTFOLIO_RISK_CONCENTRATION_LIMIT_PCT}% NLV`
      : `${plural(heavy.length, "name")} over ${PORTFOLIO_RISK_CONCENTRATION_LIMIT_PCT}% NLV: ${listNames(
          heavy.map(
            (row) =>
              `${row.underlying} ${Math.max(
                Math.abs(row.marketValuePct as number),
                Math.abs(row.deltaPct as number)
              ).toFixed(1)}%`
          )
        )}`
    : "Concentration not checked: IBKR sent no positive net liquidation";
  const correlated =
    pairCount === 0
      ? `no pair above ${PORTFOLIO_RISK_CORRELATION_LIMIT} correlation`
      : `${plural(pairCount, "pair")} above ${PORTFOLIO_RISK_CORRELATION_LIMIT} correlation: ${listNames(
          pairs.map(
            (pair) =>
              `${pair.first}/${pair.second} ${pair.correlation.toFixed(2)}`
          ),
          pairCount
        )}`;
  const left =
    skipped === 0 ? "" : ` ${plural(skipped, "position")} not modelled.`;
  return `${concentration}; ${correlated}.${left}${shareRiskText(shareRisk)}`;
};

/** The whole report. `history` holds one entry per symbol of riskReportSymbols(snapshot). */
export const buildPortfolioRiskReport = ({
  snapshot,
  history,
  quotes,
  now,
}: PortfolioRiskInput): PortfolioRiskReportOutput => {
  const nlv = snapshot.summary.netLiquidation;
  const base = nlv !== null && nlv > 0 ? nlv : null;
  const percent = (value: number): number | null =>
    base === null ? null : (value / base) * 100;
  const historyBySymbol = new Map(
    history.map((entry) => [upper(entry.symbol), entry])
  );
  const prices = underlyingPrices(snapshot.positions, historyBySymbol);

  const shareRisk = buildShareRisk({
    lastPrices: prices,
    now,
    quotes,
    snapshot,
  });

  const instruments: Instrument[] = [];
  const skipped: PortfolioRiskSkip[] = [];
  for (const position of snapshot.positions) {
    const result = toInstrument(position, prices, now);
    if (typeof result === "string")
      skipped.push({
        id: position.id,
        reason: result,
        symbol: position.symbol,
      });
    else instruments.push(result);
  }

  const names = [...new Set(instruments.map((item) => item.underlying))];
  const returns = new Map<string, ReadonlyMap<string, number>>();
  const missingHistory: PortfolioRiskReportOutput["coverage"]["missingHistory"] =
    [];
  for (const symbol of new Set([PORTFOLIO_RISK_BENCHMARK, ...names])) {
    const closes = historyBySymbol.get(symbol)?.closes ?? null;
    if (closes === null) {
      missingHistory.push({
        reason: (
          historyBySymbol.get(symbol)?.reason ?? "No daily history loaded"
        ).slice(0, 300),
        symbol,
      });
      continue;
    }
    const series = dailyReturns(closes, PORTFOLIO_RISK_MAX_OBSERVATIONS);
    if (series.size >= PORTFOLIO_RISK_MIN_OBSERVATIONS)
      returns.set(symbol, series);
    else
      missingHistory.push({
        reason: `Only ${series.size} daily returns; ${PORTFOLIO_RISK_MIN_OBSERVATIONS} needed`,
        symbol,
      });
  }

  const { valueAtRisk, note } = varReport(instruments, returns, percent);
  const rows = concentrationRows(instruments, percent);
  const columns = returnColumns(returns);
  const betas = betaRows(
    rows.map((row) => row.underlying),
    columns
  );
  const betaByName = new Map(
    betas.flatMap((row) =>
      row.beta === null ? [] : [[row.underlying, row.beta] as const]
    )
  );
  const scenarios = stressScenarios(instruments, betaByName, percent);
  const correlated = correlationPairs(names, columns);
  const options = instruments.filter(
    (item): item is Option => item.kind === "option"
  );
  const sum = (pick: (option: Option) => number): number =>
    options.reduce((total, option) => total + pick(option), 0);
  const greeks = {
    betaWeightedDeltaDollars:
      betaByName.size === 0
        ? null
        : rows.reduce(
            (total, row) =>
              total + row.deltaDollars * (betaByName.get(row.underlying) ?? 0),
            0
          ),
    deltaDollars: rows.reduce((total, row) => total + row.deltaDollars, 0),
    gammaDollarsPer1Pct: sum((option) => option.gammaDollarsPer1Pct),
    optionsPriced: options.length,
    thetaPerDay: sum((option) => option.thetaPerDay),
    vegaPerVolPoint: sum((option) => option.vegaPerVolPoint),
  };
  const clamped = options.filter((option) => option.clamped).length;

  return {
    accountMode: snapshot.account.mode,
    asOf: now.toISOString(),
    assumptions: [
      `VaR and ES replay each of the last ${PORTFOLIO_RISK_MAX_OBSERVATIONS} or fewer daily returns of every name on today's positions; options are repriced one day closer to expiry.`,
      `Option volatility is implied from each IBKR option mark (Black-Scholes, ${RISK_FREE_RATE * 100}% rate, no dividends) and held constant in the stress and the Greeks.`,
      `Stress moves each name by its daily-return beta to ${PORTFOLIO_RISK_BENCHMARK} times the ${PORTFOLIO_RISK_BENCHMARK} move; names without a beta are left out of the stress and count as 0 in the beta-weighted delta.`,
      "An option can turn into shares when it is in the money at expiry or when the holder of a short option exercises early. The next ex-dividend date is estimated from past dividends. Adjusted contracts are found by their value only.",
      "Concentration compares market value and dollar delta per underlying with net liquidation.",
      ...(clamped === 0
        ? []
        : [
            `${plural(clamped, "option")} had a mark outside the model range; volatility was set to the ${MIN_VOLATILITY * 100}% or ${MAX_VOLATILITY * 100}% bound.`,
          ]),
      "Read-only research numbers: no order, arming or risk setting is read or changed.",
    ],
    concentration: {
      limitPct: PORTFOLIO_RISK_CONCENTRATION_LIMIT_PCT,
      rows,
    },
    correlation: {
      limit: PORTFOLIO_RISK_CORRELATION_LIMIT,
      ...correlated,
    },
    coverage: {
      missingHistory: missingHistory.slice(0, PORTFOLIO_MONITOR_MAX_ROWS),
      modelled: instruments.length,
      positions: snapshot.positions.length,
      skipped,
    },
    dataAsOf: snapshot.status.dataAsOf,
    greeks,
    netLiquidation: nlv,
    shareRisk,
    stress: { benchmark: PORTFOLIO_RISK_BENCHMARK, betas, scenarios },
    summary: [
      varLine(valueAtRisk, note),
      stressLine(scenarios, greeks),
      flagLine(
        rows,
        correlated.flagged,
        correlated.flaggedCount,
        base !== null,
        skipped.length,
        shareRisk
      ),
    ],
    valueAtRisk,
    valueAtRiskNote: note,
  };
};
