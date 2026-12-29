"use client";

import {
  isPastQuote,
  OPTIONS_CHAIN_SOURCE_LABELS,
  type OptionContract,
  type OptionsChainOutput,
  type OptionsChainRow,
} from "@darkfactory/api";
import { cn } from "@darkfactory/ui";
import { useState } from "react";

// Options chain for one expiry. Desktop: calls left, strike in the middle, puts right.
// Narrow screens: a Calls/Puts switch and one table that scrolls sideways. The at-the-money
// row is highlighted; in-the-money cells are shaded. A bid or ask from IBKR has a dotted
// underline, a closing one (IBKR, last session) has a dashed one, one from outside the regular session
// (IBKR, no closing quote yet) has a wavy one, a stored (past) one is in italics,
// both with their model price and gap; all have screen-reader text naming the source and a visible
// legend under the table.
// Read-only: no order controls.

type ColumnKey =
  | "bid"
  | "ask"
  | "model"
  | "gap"
  | "last"
  | "volume"
  | "openInterest"
  | "iv"
  | "delta"
  | "gamma"
  | "theta"
  | "vega"
  | "rho"
  | "lambda"
  | HigherOrderKey;

// Higher-order Greeks (Black-Scholes from the chosen IV), shown in their own column set.
type HigherOrderKey =
  | "epsilon"
  | "vanna"
  | "charm"
  | "vomma"
  | "veta"
  | "vera"
  | "speed"
  | "zomma"
  | "color"
  | "ultima"
  | "dualDelta"
  | "dualGamma";

type Column = Readonly<{ key: ColumnKey; label: string; title: string }>;

const COLUMNS: readonly Column[] = [
  { key: "bid", label: "Bid", title: "Bid" },
  { key: "ask", label: "Ask", title: "Ask" },
  {
    key: "model",
    label: "Model",
    title: "Model price: what the other strikes of this expiry imply",
  },
  {
    key: "gap",
    label: "Gap",
    title: "Gap: model price minus the mid of bid and ask. Not proven.",
  },
  { key: "last", label: "Last", title: "Last trade price" },
  { key: "volume", label: "Vol", title: "Volume" },
  { key: "openInterest", label: "OI", title: "Open interest" },
  { key: "iv", label: "IV", title: "Implied volatility" },
  { key: "delta", label: "Δ", title: "Delta" },
  { key: "gamma", label: "Γ", title: "Gamma" },
  { key: "theta", label: "Θ", title: "Theta per day" },
  { key: "vega", label: "Vega", title: "Vega per 1 volatility point" },
  { key: "rho", label: "Rho", title: "Rho per 1 rate point" },
  {
    key: "lambda",
    label: "Λ",
    title: "Lambda (Λ) — % option move per 1% underlying move",
  },
];

const HIGHER_ORDER_COLUMNS: readonly (Column & { key: HigherOrderKey })[] = [
  {
    key: "epsilon",
    label: "ε",
    title: "Epsilon (psi): price change per +1 dividend-yield point",
  },
  {
    key: "vanna",
    label: "Vanna",
    title: "Vanna: delta change per +1 volatility point",
  },
  {
    key: "charm",
    label: "Charm",
    title: "Charm: delta change per day as time passes",
  },
  {
    key: "vomma",
    label: "Vomma",
    title: "Vomma (volga): vega change per +1 volatility point",
  },
  {
    key: "veta",
    label: "Veta",
    title: "Veta: vega change per day as time passes",
  },
  {
    key: "vera",
    label: "Vera",
    title: "Vera: rho change per +1 volatility point",
  },
  {
    key: "speed",
    label: "Speed",
    title: "Speed: gamma change per $1 of the underlying",
  },
  {
    key: "zomma",
    label: "Zomma",
    title: "Zomma: gamma change per +1 volatility point",
  },
  {
    key: "color",
    label: "Color",
    title: "Color: gamma change per day as time passes",
  },
  {
    key: "ultima",
    label: "Ultima",
    title: "Ultima: vomma change per +1 volatility point",
  },
  {
    key: "dualDelta",
    label: "Dual Δ",
    title: "Dual delta: price change per $1 of strike",
  },
  {
    key: "dualGamma",
    label: "Dual Γ",
    title: "Dual gamma: dual delta change per $1 of strike",
  },
];

export const GREEK_SETS = ["core", "higher"] as const;
export type GreekSet = (typeof GREEK_SETS)[number];
const GREEK_SET_LABELS: Readonly<Record<GreekSet, string>> = {
  core: "Core Greeks",
  higher: "Higher-order Greeks",
};

// The quote and IV columns stay in both sets, so each Greek still reads against its price.
const COLUMN_SETS: Readonly<Record<GreekSet, readonly Column[]>> = {
  core: COLUMNS,
  higher: [
    ...COLUMNS.filter((column) =>
      ["bid", "ask", "model", "gap", "iv"].includes(column.key)
    ),
    ...HIGHER_ORDER_COLUMNS,
  ],
};

export const STRIKE_WINDOWS = [10, 20, 40, "all"] as const;
export type StrikeWindow = (typeof STRIKE_WINDOWS)[number];

// Tiny negatives round to "-0.000"; show them as "0.000".
const fixed = (value: number, digits: number): string => {
  const text = value.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
};

/** The value of one column, or null when the source sent none. */
const cellValue = (contract: OptionContract, key: ColumnKey): number | null => {
  switch (key) {
    case "bid":
    case "ask":
    case "last":
    case "volume":
    case "openInterest":
    case "iv":
      return contract[key];
    case "model":
      return contract.model?.price ?? null;
    case "gap":
      return contract.model?.gap ?? null;
    default:
      return contract.greeks?.[key] ?? null;
  }
};

type MissingCell = Readonly<{ text: string; title?: string }>;

const NO_CONTRACT: MissingCell = {
  text: "no contract",
  title: "No contract listed at this strike",
};
const NO_QUOTE: MissingCell = { text: "no quote" };
const NO_CLOSING_BID: MissingCell = {
  text: "no bid",
  title: "IBKR had no bid for this contract at the close",
};
const NO_OFF_HOURS_BID: MissingCell = {
  text: "no bid",
  title: "IBKR had no bid for this contract when its quotes were read",
};
const NO_GREEKS: MissingCell = {
  text: "no greeks",
  title: "Greeks not sent by the source",
};
const NO_LAMBDA_PRICE: MissingCell = {
  text: "no price",
  title: "Lambda (Λ) needs a positive option price",
};
const PAST_LAMBDA_PRICE: MissingCell = {
  text: "no live price",
  title: "Lambda (Λ) is not computed from a closing, off-hours or stored quote",
};

// The reason shown in place of a null value (status language rule 2), by column.
// Greek columns without an entry (the higher-order set) use NO_GREEKS.
const MISSING_CELLS: Readonly<Partial<Record<ColumnKey, MissingCell>>> = {
  ask: NO_QUOTE,
  bid: NO_QUOTE,
  delta: NO_GREEKS,
  gamma: NO_GREEKS,
  gap: {
    text: "no gap",
    title:
      "The gap needs a model price and a recent quote with a bid and a normal spread",
  },
  iv: { text: "no IV", title: "IV not computed by the source" },
  lambda: NO_GREEKS,
  last: { text: "no trade" },
  model: {
    text: "no model",
    title:
      "The model price needs an expiry after today and at least six usable quotes at other strikes, on both sides of this one",
  },
  openInterest: {
    text: "no OI",
    title: "Open interest not sent by the source",
  },
  rho: NO_GREEKS,
  theta: NO_GREEKS,
  vega: NO_GREEKS,
  volume: { text: "no volume" },
};

const missingCell = (
  contract: OptionContract | null,
  key: ColumnKey
): MissingCell | null => {
  if (contract === null) return NO_CONTRACT;
  if (cellValue(contract, key) !== null) return null;
  if (key === "lambda" && contract.greeks !== null)
    return isPastQuote(contract.sources.quote)
      ? PAST_LAMBDA_PRICE
      : NO_LAMBDA_PRICE;
  if (key === "bid" && contract.sources.quote === "closing")
    return NO_CLOSING_BID;
  if (key === "bid" && contract.sources.quote === "offHours")
    return NO_OFF_HOURS_BID;
  return MISSING_CELLS[key] ?? NO_GREEKS;
};

const valueText = (value: number, key: ColumnKey): string => {
  switch (key) {
    case "bid":
    case "ask":
    case "last":
    case "lambda":
    case "model":
      return fixed(value, 2);
    case "gap": {
      const text = fixed(value, 2);
      return Number(text) > 0 ? `+${text}` : text;
    }
    case "volume":
    case "openInterest":
      return value.toLocaleString("en-US");
    case "iv":
      return `${(value * 100).toFixed(1)}%`;
    case "gamma":
      return fixed(value, 4);
    case "delta":
    case "theta":
    case "vega":
    case "rho":
      return fixed(value, 3);
    default:
      // Higher-order Greeks span many magnitudes: three significant digits, with an
      // exponent below 0.001 so small values stay short.
      if (value === 0) return "0";
      return Math.abs(value) < 0.001
        ? value.toExponential(2)
        : value.toPrecision(3);
  }
};

/** Display text for one contract column; a null value shows its short reason. */
export const formatCell = (
  contract: OptionContract | null,
  key: ColumnKey
): string => {
  const value = contract === null ? null : cellValue(contract, key);
  return value === null
    ? (missingCell(contract, key) as MissingCell).text
    : valueText(value, key);
};
/** The `title` of a cell without a value: the full cause, when the short reason needs one. */
export const cellTitle = (
  contract: OptionContract | null,
  key: ColumnKey
): string | undefined => missingCell(contract, key)?.title;

/** Index of the strike nearest the spot price, or -1 without a spot or rows. */
export const atmIndex = (
  rows: readonly OptionsChainRow[],
  spot: number | null
): number => {
  if (spot === null) return -1;
  let best = -1;
  let distance = Number.POSITIVE_INFINITY;
  rows.forEach((row, index) => {
    const gap = Math.abs(row.strike - spot);
    if (gap < distance) {
      best = index;
      distance = gap;
    }
  });
  return best;
};

/** Rows centered on the at-the-money strike; "all" keeps every row. */
export const windowRows = (
  rows: readonly OptionsChainRow[],
  atm: number,
  size: StrikeWindow
): readonly OptionsChainRow[] => {
  if (size === "all" || rows.length <= size) return rows;
  const center = atm < 0 ? Math.floor(rows.length / 2) : atm;
  const start = Math.min(
    Math.max(0, center - Math.floor(size / 2)),
    rows.length - size
  );
  return rows.slice(start, start + size);
};

const inTheMoney = (
  side: "call" | "put",
  row: OptionsChainRow,
  spot: number | null
): boolean => {
  if (spot !== null)
    return side === "call" ? row.strike < spot : row.strike > spot;
  return row[side]?.inTheMoney ?? false;
};

// Tight horizontal padding: the split table has 29 columns, and a narrow panel scrolls sideways.
const headClass =
  "h-9 whitespace-nowrap px-1.5 text-right font-medium text-[11px] text-muted-foreground";
const cellClass = "h-10 whitespace-nowrap px-1.5 text-right tabular-nums";
const itmClass = "bg-muted/50";
const strikeClass =
  "h-10 whitespace-nowrap border-x border-border bg-card px-2 text-center font-semibold tabular-nums";
// Only the one-side table pins the strike: in the split table it sits in the middle.
const stickyStrike = "sticky left-0 z-10";

const HeadCells = ({ columns }: { readonly columns: readonly Column[] }) =>
  columns.map((column) => (
    <th className={headClass} key={column.key} scope="col">
      <abbr className="no-underline" title={column.title}>
        {column.label}
      </abbr>
    </th>
  ));

type QuoteMark = Readonly<{
  className: string;
  columns: readonly ColumnKey[];
  label: string;
  // `closedOn`: " of <session date>" for closing quotes.
  legend: (closedOn: string) => string;
}>;
const LIVE_QUOTE_LABEL = `${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} live quote`;
// The quote sources that are marked; an unmarked quote is the delayed Yahoo one.
const MARKED_SOURCES = ["ibkr", "closing", "offHours", "stored"] as const;
const QUOTE_MARKS: Readonly<
  Record<(typeof MARKED_SOURCES)[number], QuoteMark>
> = {
  closing: {
    className: "underline decoration-dashed underline-offset-4",
    // The model price and gap of a closing quote come from the closing quotes.
    columns: ["bid", "ask", "model", "gap"],
    label: `${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} closing quote`,
    legend: (closedOn) =>
      ` A dashed underline marks an ${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} closing quote${closedOn}, not live, and its model price and gap.`,
  },
  ibkr: {
    className: "underline decoration-dotted underline-offset-4",
    columns: ["bid", "ask"],
    label: LIVE_QUOTE_LABEL,
    legend: () => ` A dotted underline marks an ${LIVE_QUOTE_LABEL}.`,
  },
  offHours: {
    className: "underline decoration-wavy underline-offset-4",
    columns: ["bid", "ask", "model", "gap"],
    label: `${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} off-hours quote`,
    legend: () =>
      ` A wavy underline marks an ${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} quote from outside the regular session (not a closing quote), and its model price and gap.`,
  },
  stored: {
    className: "text-muted-foreground italic",
    // The model price and gap of a stored quote come from the same snapshot.
    columns: ["bid", "ask", "model", "gap"],
    label: "stored quote",
    legend: () => " Italics mark a stored quote and its model price and gap.",
  },
};

const quoteMarkOf = (
  contract: OptionContract | null
): keyof typeof QUOTE_MARKS | null => {
  const source = contract?.sources.quote;
  return MARKED_SOURCES.find((marked) => marked === source) ?? null;
};

const ContractCells = ({
  columns,
  contract,
  shaded,
}: {
  readonly columns: readonly Column[];
  readonly contract: OptionContract | null;
  readonly shaded: boolean;
}) =>
  columns.map((column) => {
    const source = quoteMarkOf(contract);
    const mark =
      source !== null &&
      missingCell(contract, column.key) === null &&
      QUOTE_MARKS[source].columns.includes(column.key)
        ? QUOTE_MARKS[source]
        : null;
    return (
      <td
        className={cn(cellClass, shaded && itmClass, mark?.className)}
        data-quote-source={mark === null ? undefined : source}
        key={column.key}
        title={cellTitle(contract, column.key)}
      >
        {formatCell(contract, column.key)}
        {mark === null ? null : (
          <span className="sr-only"> ({mark.label})</span>
        )}
      </td>
    );
  });

const StrikeCell = ({
  row,
  atm,
  sticky = false,
}: {
  readonly row: OptionsChainRow;
  readonly atm: boolean;
  readonly sticky?: boolean;
}) => (
  <th
    className={cn(strikeClass, sticky && stickyStrike, atm && "bg-muted")}
    scope="row"
  >
    {row.strike.toFixed(2)}
    {atm ? (
      <span className="ml-2 rounded-full border border-border-strong px-1.5 py-0.5 font-medium text-[10px]">
        ATM
      </span>
    ) : null}
  </th>
);

type TableProps = Readonly<{
  chain: OptionsChainOutput;
  rows: readonly OptionsChainRow[];
  atmStrike: number | null;
  columns: readonly Column[];
}>;

const SplitTable = ({ chain, rows, atmStrike, columns }: TableProps) => {
  const callColumns = [...columns].reverse();
  return (
    <table
      className="w-full min-w-[64rem] border-collapse text-xs"
      data-chain-layout="split"
    >
      <caption className="sr-only">
        {chain.symbol} options expiring {chain.expiry}: calls, strike, puts
      </caption>
      <thead>
        <tr className="border-border border-b bg-muted/60">
          <th
            className={cn(headClass, "text-center")}
            colSpan={columns.length}
            scope="colgroup"
          >
            Calls
          </th>
          <th className={cn(headClass, "text-center")} scope="col">
            Strike
          </th>
          <th
            className={cn(headClass, "text-center")}
            colSpan={columns.length}
            scope="colgroup"
          >
            Puts
          </th>
        </tr>
        <tr className="border-border border-b bg-muted/60">
          <HeadCells columns={callColumns} />
          <th className={cn(headClass, "text-center")} scope="col">
            <span className="sr-only">Strike</span>
          </th>
          <HeadCells columns={columns} />
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const atm = row.strike === atmStrike;
          return (
            <tr
              className={cn(
                "border-border/60 border-b",
                atm && "font-semibold"
              )}
              data-atm={atm ? "" : undefined}
              data-strike={row.strike}
              key={row.strike}
            >
              <ContractCells
                columns={callColumns}
                contract={row.call}
                shaded={inTheMoney("call", row, chain.spot)}
              />
              <StrikeCell atm={atm} row={row} />
              <ContractCells
                columns={columns}
                contract={row.put}
                shaded={inTheMoney("put", row, chain.spot)}
              />
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

const SideTable = ({
  chain,
  rows,
  atmStrike,
  columns,
  side,
}: TableProps & Readonly<{ side: "call" | "put" }>) => (
  <table
    className="w-full min-w-[52rem] border-collapse text-sm"
    data-chain-layout={side === "call" ? "calls" : "puts"}
  >
    <caption className="sr-only">
      {chain.symbol} {side === "call" ? "calls" : "puts"} expiring{" "}
      {chain.expiry}
    </caption>
    <thead>
      <tr className="border-border border-b bg-muted/60">
        <th
          className={cn(headClass, "sticky left-0 z-10 bg-muted text-center")}
          scope="col"
        >
          Strike
        </th>
        <HeadCells columns={columns} />
      </tr>
    </thead>
    <tbody>
      {rows.map((row) => {
        const atm = row.strike === atmStrike;
        return (
          <tr
            className={cn("border-border/60 border-b", atm && "font-semibold")}
            data-atm={atm ? "" : undefined}
            key={row.strike}
          >
            <StrikeCell atm={atm} row={row} sticky />
            <ContractCells
              columns={columns}
              contract={row[side]}
              shaded={inTheMoney(side, row, chain.spot)}
            />
          </tr>
        );
      })}
    </tbody>
  </table>
);

export type OptionsChainTableProps = Readonly<{
  chain: OptionsChainOutput;
  strikes: StrikeWindow;
}>;

export const OptionsChainTable = ({
  chain,
  strikes,
}: OptionsChainTableProps) => {
  const [side, setSide] = useState<"call" | "put">("call");
  const [greekSet, setGreekSet] = useState<GreekSet>("core");
  const columns = COLUMN_SETS[greekSet];
  const atm = atmIndex(chain.rows, chain.spot);
  const rows = windowRows(chain.rows, atm, strikes);
  const atmStrike = chain.rows[atm]?.strike ?? null;
  // The legends of the marked cells on the given sides of the shown rows: they follow the view.
  const legendOf = (sides: readonly ("call" | "put")[]): string => {
    const shown = new Set(
      rows.flatMap((row) => sides.map((item) => quoteMarkOf(row[item])))
    );
    const day = chain.closingQuotes?.sessionDate;
    const closedOn = day === undefined ? "" : ` of ${day}`;
    return MARKED_SOURCES.filter((source) => shown.has(source))
      .map((source) => QUOTE_MARKS[source].legend(closedOn))
      .join("");
  };
  const splitLegend = legendOf(["call", "put"]);
  const sideLegend = legendOf([side]);
  if (chain.rows.length === 0)
    return (
      <p className="p-4 text-muted-foreground text-sm" role="status">
        No contracts are listed for this expiry.
      </p>
    );
  return (
    <div data-greek-set={greekSet} data-options-chain={chain.expiry}>
      <fieldset className="flex flex-wrap gap-1 px-3 pt-3">
        <legend className="sr-only">Greek columns</legend>
        {GREEK_SETS.map((option) => (
          <button
            aria-pressed={greekSet === option}
            className={cn(
              "min-h-11 rounded-md border border-border-strong px-3 font-medium text-sm",
              greekSet === option
                ? "border-foreground bg-muted"
                : "text-muted-foreground"
            )}
            key={option}
            onClick={() => setGreekSet(option)}
            type="button"
          >
            {GREEK_SET_LABELS[option]}
          </button>
        ))}
      </fieldset>
      {/* `relative` on both scroll boxes: else the sr-only quote labels, absolute, widen the page. */}
      <div className="relative hidden overflow-x-auto lg:block">
        <SplitTable
          atmStrike={atmStrike}
          chain={chain}
          columns={columns}
          rows={rows}
        />
      </div>
      <div className="lg:hidden">
        <fieldset className="flex gap-1 p-3">
          <legend className="sr-only">Contract side</legend>
          {(["call", "put"] as const).map((option) => (
            <button
              aria-pressed={side === option}
              className={cn(
                "min-h-11 min-w-20 rounded-md border border-border-strong px-3 font-medium text-sm",
                side === option
                  ? "border-foreground bg-muted"
                  : "text-muted-foreground"
              )}
              key={option}
              onClick={() => setSide(option)}
              type="button"
            >
              {option === "call" ? "Calls" : "Puts"}
            </button>
          ))}
        </fieldset>
        <div className="relative overflow-x-auto">
          <SideTable
            atmStrike={atmStrike}
            chain={chain}
            columns={columns}
            rows={rows}
            side={side}
          />
        </div>
      </div>
      <p
        className="px-4 py-3 text-muted-foreground text-xs"
        data-strike-count=""
      >
        Showing {rows.length} of {chain.rows.length} strikes. Shaded cells are
        in the money.
        {/* Wide screens show both sides; narrow screens show the chosen side. */}
        {splitLegend === "" ? null : (
          <span className="hidden lg:inline" data-quote-legend="split">
            {splitLegend}
          </span>
        )}
        {sideLegend === "" ? null : (
          <span className="lg:hidden" data-quote-legend={side}>
            {sideLegend}
          </span>
        )}
      </p>
      <p className="px-4 pb-3 text-muted-foreground text-xs" data-model-note="">
        Model is the price that the other strikes of this expiry imply; the
        quotes of the strike itself are left out. Gap is Model minus the mid of
        bid and ask, in dollars per share. Not proven: in a test on stored
        chains, trades on large gaps lost money after bid, ask and commissions.
      </p>
    </div>
  );
};
