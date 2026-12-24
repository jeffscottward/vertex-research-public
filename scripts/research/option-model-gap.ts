// Historical test of the option model gap (research only): do flagged gaps close after costs?
// Nothing here creates, routes or simulates broker orders. Rules and pre-set pass rule:
// docs/vertex-rebuild/designs/vertex-option-model-gap-chain/design.md. Report:
// research/backtests/option-model-gap/README.md.
//
//   bun run research:option-model-gap -- trades --store ~/.local/share/vertex/option-chain \
//     --earnings <earnings.csv> --symbols AAPL,SPY --until 2026-12-23 --out <dir>
//   bun run research:option-model-gap -- trades --dolthub <dir> --earnings <earnings.csv> \
//     --symbols AAPL,SPY --until 2026-12-23 --out <dir>
//   bun run research:option-model-gap -- report --trades <dir> --name <title> --out <results.md>
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { median } from "../../packages/api/src/intraday-planner/statistics.ts";
import {
  isNyseTradingDay,
  isoDayOf,
  utcDayOfIso,
  weekday,
} from "../../packages/api/src/nyse-calendar.ts";
import {
  type GapQuote,
  modelGaps,
  type UsableQuote,
  usableQuote,
} from "../../packages/api/src/options/option-model-gap.ts";
import {
  SMILE_FITS,
  type SmileFit,
} from "../../packages/api/src/options/option-smile.ts";
import {
  expiryCloseMs,
  type OptionRight,
  yearsToExpiry,
} from "../../packages/api/src/options/options-chain-greeks.ts";
import { mean, stdev } from "../../packages/api/src/quant-lab/quant-arrays.ts";
import { studentTQuantile } from "../../packages/api/src/quant-lab/quant-distributions.ts";

const HOLD_DAYS = [1, 5, 10] as const;
export const STRUCTURE_KINDS = ["vertical", "butterfly"] as const;
export type StructureKind = (typeof STRUCTURE_KINDS)[number];
/** Commission per share, one contract, one way ($0.65 per contract of 100 shares). */
const COMMISSION_PER_SHARE = 0.0065;
/** One structure (100 shares per contract) may lose at most 2 % of a $100,000 example account. */
const MAX_LOSS_PER_SHARE = 20;
/** Below $10 at risk the commissions alone decide the result. */
const MIN_LOSS_PER_SHARE = 0.1;
/** A losing position closes this many trading days before expiry (owner rule). */
const LOSER_EXIT_DAYS = 3;
/** An entry or exit run may be this many trading days late, else the quote counts as missing. */
const LATE_DAYS = 3;
const RATE = 0.04;
// Pre-set pass rule (design document).
const MIN_TRADES = 100;
const MIN_BLOCKS = 10;
/** Chance of one false pass over all variants (Bonferroni). */
const FALSE_PASS = 0.05;
const MAX_MISSING = 0.1;
// 3x ETFs may not carry a short option leg (owner rule). None is stored today.
const TRIPLE_LEVERAGED: ReadonlySet<string> = new Set(
  "SOXL SOXS TQQQ SQQQ UPRO SPXU SPXL SPXS TNA TZA TECL TECS FAS FAZ LABU LABD UDOW SDOW YINN YANG".split(
    " "
  )
);
// The funds of both data sets: they publish no earnings.
const FUNDS: ReadonlySet<string> = new Set(
  "SPY QQQ DIA IWM GLD SLV USO EEM EFA XLE XLF XLK GDX XLB XLI XLP XLU XLV XLY XLRE XLC VNQ EWA EWC TLT IEF DBC FXE FXB FXA CORN".split(
    " "
  )
);

export type Run = Readonly<{
  // ISO day in New York and the time of the quotes.
  day: string;
  atMs: number;
  spot: number | null;
  expiries: ReadonlyMap<string, readonly GapQuote[]>;
}>;

export type Trade = Readonly<{
  symbol: string;
  // The judged contract.
  expiry: string;
  right: OptionRight;
  strike: number;
  fit: SmileFit;
  kind: StructureKind;
  hold: number;
  // "next": filled at the next run. "same": filled at the signal's own quotes (best case).
  entry: "next" | "same";
  entryDay: string;
  // closed: both fills found. missing: no exit quote in time. open: the data ends first.
  status: "closed" | "missing" | "open";
  // Shares of the maximum loss: after costs, and at mid prices without costs. The opposite trade
  // has minus the result at mid prices.
  net: number;
  mid: number;
  // The structure's gap at the exit is at most half of its gap at the signal; null when the exit
  // run has no model price for a leg.
  halved: boolean | null;
}>;

export type FitCount = Readonly<{
  symbol: string;
  fit: SmileFit;
  // Contracts with a gap from every curve, and the ones whose model price lies inside bid and ask.
  judged: number;
  inside: number;
  // Contracts with a structure whose gap is larger than its cost.
  flagged: number;
}>;

const shiftTradingDays = (day: string, count: number): string => {
  let at = utcDayOfIso(day);
  for (let left = Math.abs(count); left > 0; ) {
    at += Math.sign(count);
    if (isNyseTradingDay(at)) left -= 1;
  }
  return isoDayOf(at);
};

// Trading days since the first day of 2025, to put entry days into equal blocks.
const STUDY_START = utcDayOfIso("2025-01-01");
const tradingDayNumber = (day: string): number => {
  let count = 0;
  for (let at = STUDY_START; at < utcDayOfIso(day); at += 1)
    if (isNyseTradingDay(at)) count += 1;
  return count;
};

/** True when a Monday-to-Friday week touched by the holding period has an earnings date. */
export const inEarningsWeek = (
  earnings: readonly string[],
  entryDay: string,
  exitDay: string
): boolean => {
  const entry = utcDayOfIso(entryDay);
  const exit = utcDayOfIso(exitDay);
  const first = isoDayOf(entry - weekday(entry));
  const last = isoDayOf(exit - weekday(exit) + 6);
  return earnings.some((day) => day >= first && day <= last);
};

type Leg = Readonly<{ quantity: number; right: OptionRight; strike: number }>;
type Structure = Readonly<{
  kind: StructureKind;
  // In contracts, for buying the judged contract; it is the first leg.
  legs: readonly Leg[];
  // Dollars per share to open and close it: every leg pays its bid-ask spread once and its
  // commission twice.
  cost: number;
}>;

const structureOf = (
  kind: StructureKind,
  legs: readonly (readonly [number, UsableQuote])[]
): Structure => {
  const plain = legs.map(([quantity, { right, strike }]) => ({
    quantity,
    right,
    strike,
  }));
  return {
    cost: legs.reduce(
      (sum, [quantity, { ask, bid }]) => sum + Math.abs(quantity) * (ask - bid),
      commissionOf(plain)
    ),
    kind,
    legs: plain,
  };
};

/**
 * The defined-risk structures that buy the contract (sell it: every quantity times -1): a vertical
 * with the next usable strike further out of the money, and a butterfly with the nearest usable
 * strikes at the same distance on both sides. `side` is the usable quotes of its right.
 */
export const structuresAround = (
  own: UsableQuote,
  side: readonly UsableQuote[]
): readonly Structure[] => {
  const others = side
    .filter(({ strike }) => strike !== own.strike)
    .sort(
      (a, b) =>
        Math.abs(a.strike - own.strike) - Math.abs(b.strike - own.strike)
    );
  const further = others.find(({ strike }) =>
    own.right === "call" ? strike > own.strike : strike < own.strike
  );
  const wings = others.flatMap((low) => {
    const high = others.find(
      ({ strike }) => strike === 2 * own.strike - low.strike
    );
    return low.strike < own.strike && high !== undefined ? [{ high, low }] : [];
  })[0];
  return [
    ...(further === undefined
      ? []
      : [
          structureOf("vertical", [
            [1, own],
            [-1, further],
          ]),
        ]),
    ...(wings === undefined
      ? []
      : [
          structureOf("butterfly", [
            [2, own],
            [-1, wings.low],
            [-1, wings.high],
          ]),
        ]),
  ];
};

type Fill = Readonly<{ bid: number; ask: number }>;

// The quotes of the legs in one run; null when a leg has no two-sided market.
const fillsOf = (
  run: Run,
  expiry: string,
  legs: readonly Leg[]
): readonly Fill[] | null => {
  const quotes = run.expiries.get(expiry) ?? [];
  const fills = legs.flatMap(({ right, strike }): Fill[] => {
    const quote = quotes.find(
      (item) => item.right === right && item.strike === strike
    );
    // A bid of 0 is a market: the contract can be bought, and sells for nothing.
    return quote === undefined ||
      quote.bid === null ||
      quote.ask === null ||
      !(quote.ask > quote.bid)
      ? []
      : [{ ask: quote.ask, bid: quote.bid }];
  });
  return fills.length === legs.length ? fills : null;
};

// Value per share of a set of legs. "open" pays the ask for a long leg and gets the bid for a
// short one; "close" is the opposite.
const valueAt = (
  legs: readonly Leg[],
  fills: readonly Fill[],
  at: "open" | "close" | "mid",
  direction = 1
): number =>
  legs.reduce((sum, leg, index) => {
    const { ask, bid } = fills[index] as Fill;
    const quantity = leg.quantity * direction;
    const price =
      at === "mid"
        ? (ask + bid) / 2
        : quantity > 0 === (at === "open")
          ? ask
          : bid;
    return sum + quantity * price;
  }, 0);

// Lowest value at expiry: the payoff is piecewise linear, so it is at one of the strikes or flat
// outside them (the quantities of a vertical and a butterfly sum to zero).
const lowestPayoff = (legs: readonly Leg[], direction: number): number =>
  Math.min(
    ...[
      0,
      ...legs.map(({ strike }) => strike),
      2 * Math.max(...legs.map(({ strike }) => strike)),
    ].map((spot) =>
      legs.reduce(
        (sum, { quantity, right, strike }) =>
          sum +
          quantity *
            direction *
            Math.max(0, right === "call" ? spot - strike : strike - spot),
        0
      )
    )
  );

type Position = Readonly<{
  fills: readonly Fill[];
  maxLoss: number;
}>;

const openPosition = (
  legs: readonly Leg[],
  run: Run,
  expiry: string,
  direction: number
): Position | null => {
  const fills = fillsOf(run, expiry, legs);
  if (fills === null) return null;
  const maxLoss =
    valueAt(legs, fills, "open", direction) -
    lowestPayoff(legs, direction) +
    commissionOf(legs);
  return maxLoss >= MIN_LOSS_PER_SHARE && maxLoss <= MAX_LOSS_PER_SHARE
    ? { fills, maxLoss }
    : null;
};

const commissionOf = (legs: readonly Leg[]): number =>
  2 *
  COMMISSION_PER_SHARE *
  legs.reduce((sum, { quantity }) => sum + Math.abs(quantity), 0);

const resultOf = (
  legs: readonly Leg[],
  opened: readonly Fill[],
  closed: readonly Fill[],
  direction: number
): number =>
  valueAt(legs, closed, "close", direction) -
  valueAt(legs, opened, "open", direction) -
  commissionOf(legs);

export type StudyInput = Readonly<{
  symbol: string;
  // In time order.
  runs: readonly Run[];
  // Earnings dates of the symbol; null when unknown (a stock without dates is not traded).
  earnings: readonly string[] | null;
}>;

export type SymbolResult = Readonly<{
  trades: readonly Trade[];
  counts: readonly FitCount[];
}>;

// Model price minus mid per contract.
type Gaps = ReadonlyMap<string, number>;

const contractKey = (expiry: string, right: string, strike: number): string =>
  `${expiry} ${right} ${strike}`;

type Exit = Readonly<{ run: number; fills: readonly Fill[] }>;

// The first run at or after the planned day that quotes every leg. A loser leaves early, at the
// first run inside its last three trading days.
const exitOf = (
  runs: readonly Run[],
  from: number,
  expiry: string,
  legs: readonly Leg[],
  position: Position,
  direction: number,
  plannedDay: string
): Exit | "missing" | "open" => {
  const loserDay = shiftTradingDays(expiry, -LOSER_EXIT_DAYS);
  const lastDay = shiftTradingDays(plannedDay, LATE_DAYS);
  // Without a run in the exit days the data has a hole there; that says nothing about the quotes.
  let covered = false;
  for (let index = from + 1; index < runs.length; index += 1) {
    const run = runs[index] as Run;
    if (run.day >= expiry || run.day > lastDay) break;
    const due = run.day >= plannedDay;
    covered ||= due;
    if (!due && run.day < loserDay) continue;
    const fills = fillsOf(run, expiry, legs);
    if (fills === null) continue;
    if (due || resultOf(legs, position.fills, fills, direction) < 0)
      return { fills, run: index };
  }
  return covered ? "missing" : "open";
};

const gapsOf = (run: Run, fit: SmileFit): Gaps =>
  new Map(
    [...run.expiries].flatMap(([expiry, quotes]) =>
      modelGaps(
        {
          // The stored chains have no dividend yield; the parity forward carries its main effect.
          dividendYield: 0,
          expiry,
          nowMs: run.atMs,
          quotes,
          rate: RATE,
          spot: run.spot,
          today: run.day,
          years: yearsToExpiry(expiry, new Date(run.atMs)),
        },
        fit
      ).flatMap(({ gap, right, strike }) =>
        gap === null ? [] : [[contractKey(expiry, right, strike), gap] as const]
      )
    )
  );

// Model value minus mid value of the whole structure; null when a leg has no gap.
const structureGap = (
  gaps: Gaps | undefined,
  expiry: string,
  legs: readonly Leg[]
): number | null =>
  legs.reduce<number | null>((sum, { quantity, right, strike }) => {
    const gap = gaps?.get(contractKey(expiry, right, strike));
    return sum === null || gap === undefined ? null : sum + quantity * gap;
  }, 0);

interface Curve {
  // Last day of the open position per contract and variant.
  readonly busyUntil: Map<string, string>;
  readonly fit: SmileFit;
  flagged: number;
  readonly gapsByRun: readonly Gaps[];
  inside: number;
  judged: number;
}

const judge = (
  curve: Curve,
  index: number,
  key: string,
  own: UsableQuote
): void => {
  const gap = curve.gapsByRun[index]?.get(key) as number;
  curve.judged += 1;
  if (Math.abs(gap) <= (own.ask - own.bid) / 2) curve.inside += 1;
};

// The structures whose gap is larger than their cost.
const signalsOf = (
  curve: Curve,
  index: number,
  expiry: string,
  structures: readonly Structure[]
): readonly Readonly<{ edge: number; structure: Structure }>[] =>
  structures.flatMap((structure) => {
    const edge = structureGap(curve.gapsByRun[index], expiry, structure.legs);
    return edge !== null && Math.abs(edge) > structure.cost
      ? [{ edge, structure }]
      : [];
  });

// Every usable contract of one run with the structures around it.
const candidatesOf = (run: Run, index: number) =>
  [...run.expiries].flatMap(([expiry, quotes]) => {
    const usable = quotes.flatMap(
      (quote) => usableQuote(quote, run.atMs) ?? []
    );
    return usable.map((own) => ({
      expiry,
      index,
      key: contractKey(expiry, own.right, own.strike),
      own,
      structures: structuresAround(
        own,
        usable.filter(({ right }) => right === own.right)
      ),
    }));
  });

/** Every trade of one symbol for all curves, structures, holding periods and both entries. */
export const studySymbol = ({
  earnings,
  runs,
  symbol,
}: StudyInput): SymbolResult => {
  const trades: Trade[] = [];
  const tradable =
    !TRIPLE_LEVERAGED.has(symbol) && (FUNDS.has(symbol) || earnings !== null);
  const curves = SMILE_FITS.map(
    (fit): Curve => ({
      busyUntil: new Map(),
      fit,
      flagged: 0,
      gapsByRun: runs.map((run) => gapsOf(run, fit)),
      inside: 0,
      judged: 0,
    })
  );
  for (const candidate of runs.flatMap(candidatesOf)) {
    const { expiry, index, key, own, structures } = candidate;
    const byAll = curves.every((curve) => curve.gapsByRun[index]?.has(key));
    for (const curve of curves) {
      if (byAll) judge(curve, index, key, own);
      const signals = signalsOf(curve, index, expiry, structures);
      if (byAll && signals.length > 0) curve.flagged += 1;
      if (tradable)
        trades.push(
          ...signals.flatMap((signal) =>
            tradesOf({
              ...signal,
              curve,
              earnings: earnings ?? [],
              expiry,
              index,
              key,
              own,
              runs,
              symbol,
            })
          )
        );
    }
  }
  return {
    counts: curves.map(({ fit, flagged, inside, judged }) => ({
      fit,
      flagged,
      inside,
      judged,
      symbol,
    })),
    trades,
  };
};

type Signal = Readonly<{
  curve: Curve;
  earnings: readonly string[];
  // The gap of the structure.
  edge: number;
  expiry: string;
  index: number;
  key: string;
  own: UsableQuote;
  runs: readonly Run[];
  structure: Structure;
  symbol: string;
}>;

const tradesOf = ({
  curve: { busyUntil, fit, gapsByRun },
  earnings,
  edge,
  expiry,
  index,
  key,
  own: { right, strike },
  runs,
  structure,
  symbol,
}: Signal): readonly Trade[] => {
  // Model above mid: the structure is cheap, so it is bought.
  const direction = Math.sign(edge);
  const { legs } = structure;
  const signal = runs[index] as Run;
  return (["next", "same"] as const).flatMap((entry) => {
    const at = entry === "same" ? index : index + 1;
    const run = runs[at];
    if (run === undefined || run.day > shiftTradingDays(signal.day, LATE_DAYS))
      return [];
    const position = openPosition(legs, run, expiry, direction);
    if (position === null) return [];
    return HOLD_DAYS.flatMap((hold): Trade[] => {
      const variant = `${key} ${structure.kind} ${hold} ${entry}`;
      if (run.day <= (busyUntil.get(variant) ?? "")) return [];
      const plannedDay = shiftTradingDays(run.day, hold);
      // Without a price of the stock a position cannot be settled at expiry.
      if (plannedDay >= expiry) return [];
      // The exit can be late, and its week counts too.
      const lastDay = shiftTradingDays(plannedDay, LATE_DAYS);
      if (inEarningsWeek(earnings, run.day, lastDay)) return [];
      const exit = exitOf(
        runs,
        at,
        expiry,
        legs,
        position,
        direction,
        plannedDay
      );
      busyUntil.set(
        variant,
        typeof exit === "string" ? plannedDay : (runs[exit.run] as Run).day
      );
      const base = {
        entry,
        entryDay: run.day,
        expiry,
        fit,
        hold,
        kind: structure.kind,
        right,
        strike,
        symbol,
      };
      if (typeof exit === "string")
        return [{ ...base, halved: null, mid: 0, net: 0, status: exit }];
      const after = structureGap(gapsByRun[exit.run], expiry, legs);
      const share = (value: number): number => value / position.maxLoss;
      return [
        {
          ...base,
          halved: after === null ? null : Math.abs(after) <= Math.abs(edge) / 2,
          mid: share(
            direction *
              (valueAt(legs, exit.fills, "mid") -
                valueAt(legs, position.fills, "mid"))
          ),
          // Closing at a very wide market can cost more than the maximum loss; holding to expiry cannot.
          net: Math.max(
            -1,
            share(resultOf(legs, position.fills, exit.fills, direction))
          ),
          status: "closed",
        },
      ];
    });
  });
};

export type VariantResult = Readonly<{
  fit: SmileFit;
  kind: StructureKind;
  hold: number;
  trades: number;
  entryDays: number;
  // Groups of entry days as long as the holding period: trades of one group share their market.
  blocks: number;
  // Mean over the blocks (also of the result at mid prices), and the median trade.
  net: number;
  median: number | null;
  t: number | null;
  winners: number;
  mid: number;
  halved: number | null;
  missing: number;
  open: number;
  verdict:
    | "passed"
    | "too few"
    | "not positive"
    | "not significant"
    | "gaps stay open"
    | "missing quotes";
}>;

const shareOf = <T>(items: readonly T[], test: (item: T) => boolean): number =>
  items.length === 0 ? 0 : items.filter(test).length / items.length;

const verdictOf = (
  result: Omit<VariantResult, "verdict">
): VariantResult["verdict"] => {
  if (result.trades < MIN_TRADES || result.blocks < MIN_BLOCKS)
    return "too few";
  if (!(result.net > 0)) return "not positive";
  const variants =
    SMILE_FITS.length * STRUCTURE_KINDS.length * HOLD_DAYS.length;
  const limit = studentTQuantile(1 - FALSE_PASS / variants, result.blocks - 1);
  if (result.t === null || result.t < limit) return "not significant";
  if (result.halved === null || result.halved <= 0.5) return "gaps stay open";
  return result.missing > MAX_MISSING ? "missing quotes" : "passed";
};

/** One result per curve, structure and holding period. */
export const summarize = (
  trades: readonly Trade[],
  entry: Trade["entry"]
): readonly VariantResult[] =>
  SMILE_FITS.flatMap((fit) =>
    STRUCTURE_KINDS.flatMap((kind) =>
      HOLD_DAYS.map((hold) => {
        const all = trades.filter(
          (trade) =>
            trade.entry === entry &&
            trade.fit === fit &&
            trade.kind === kind &&
            trade.hold === hold
        );
        const closed = all.filter(({ status }) => status === "closed");
        const byBlock = new Map<number, Trade[]>();
        for (const trade of closed) {
          const block = Math.floor(tradingDayNumber(trade.entryDay) / hold);
          byBlock.set(block, [...(byBlock.get(block) ?? []), trade]);
        }
        const blockMeans = (value: (trade: Trade) => number): number[] =>
          [...byBlock.values()].map((block) => mean(block.map(value)));
        const means = blockMeans(({ net }) => net);
        const spread = stdev(means);
        const known = closed.filter(({ halved }) => halved !== null);
        const result = {
          blocks: means.length,
          entryDays: new Set(closed.map(({ entryDay }) => entryDay)).size,
          fit,
          halved:
            known.length === 0
              ? null
              : shareOf(known, ({ halved }) => halved === true),
          hold,
          kind,
          median: median(closed.map((trade) => trade.net)),
          mid: mean(blockMeans((trade) => trade.mid)),
          missing: shareOf(
            all.filter(({ status }) => status !== "open"),
            ({ status }) => status === "missing"
          ),
          net: mean(means),
          open: all.filter(({ status }) => status === "open").length,
          t:
            spread > 0
              ? mean(means) / (spread / Math.sqrt(means.length))
              : null,
          trades: closed.length,
          winners: shareOf(closed, ({ net }) => net > 0),
        };
        return { ...result, verdict: verdictOf(result) };
      })
    )
  );

const percent = (value: number | null): string =>
  value === null ? "none" : `${(100 * value).toFixed(1)} %`;

const table = (
  head: readonly string[],
  rows: readonly (readonly (string | number)[])[]
): string =>
  [head, head.map(() => "---"), ...rows]
    .map((cells) => `|${cells.join("|")}|`)
    .join("\n");

const resultTable = (results: readonly VariantResult[]): string =>
  table(
    [
      "Curve",
      "Structure",
      "Days held",
      "Trades",
      "Entry days",
      "Blocks",
      "Mean net",
      "Median net",
      "t",
      "Winners",
      "Mean at mid",
      "Gap halved",
      "No exit quote",
      "Still open",
      "Verdict",
    ],
    results.map((item) => {
      const share = (value: number | null): string =>
        percent(item.trades === 0 ? null : value);
      return [
        item.fit,
        item.kind,
        item.hold,
        item.trades,
        item.entryDays,
        item.blocks,
        share(item.net),
        share(item.median),
        item.t === null ? "none" : item.t.toFixed(1),
        share(item.winners),
        share(item.mid),
        share(item.halved),
        percent(item.missing),
        item.open,
        item.verdict,
      ];
    })
  );

/** The result tables of one data set as Markdown. */
export const renderDataset = (
  name: string,
  trades: readonly Trade[],
  counts: readonly FitCount[]
): string => {
  const days = trades.map(({ entryDay }) => entryDay).sort();
  const fits = SMILE_FITS.map((fit) => {
    const own = counts.filter((count) => count.fit === fit);
    const sum = (key: "judged" | "inside" | "flagged"): number =>
      own.reduce((total, item) => total + item[key], 0);
    const judged = sum("judged");
    return [
      fit,
      judged,
      percent(sum("inside") / Math.max(1, judged)),
      sum("flagged"),
      percent(sum("flagged") / Math.max(1, judged)),
    ];
  });
  return [
    `## ${name}`,
    "",
    `Symbols: ${new Set(counts.map(({ symbol }) => symbol)).size}. Entry days: ${days[0] ?? "none"} to ${days.at(-1) ?? "none"}.`,
    "",
    table(
      [
        "Curve",
        "Contracts judged",
        "Model inside bid and ask",
        "Flagged",
        "Flagged share",
      ],
      fits
    ),
    "",
    "Entry at the next run (decides):",
    "",
    resultTable(summarize(trades, "next")),
    "",
    "Entry at the signal's own quotes (best case, does not count):",
    "",
    resultTable(summarize(trades, "same")),
    "",
  ].join("\n");
};

const csvRows = (text: string): readonly Readonly<Record<string, string>>[] => {
  const [head = "", ...lines] = text.trim().split(/\r?\n/u);
  const names = head.split(",");
  return lines.map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(
      names.map((name, index) => [name, cells[index] ?? ""])
    );
  });
};

const numberOrNull = (text: string | undefined): number | null =>
  text === undefined || text === "" || !Number.isFinite(Number(text))
    ? null
    : Number(text);

const quoteOf = (
  row: Readonly<Record<string, string>>,
  right: OptionRight
): GapQuote => ({
  ask: numberOrNull(row["ask"]),
  bid: numberOrNull(row["bid"]),
  // "2026-12-22 14:31:56+00:00" in the store; absent in the DoltHub files.
  lastTradeAt: row["lastTradeDate"]?.replace(" ", "T") || null,
  right,
  strike: Number(row["strike"]),
});

const STORE_FILE =
  /^(?<symbol>.+)-(?<expiry>\d{4}-\d{2}-\d{2})-(?<right>call|put)s\.csv$/u;

/** The runs of one symbol in the snapshot store: <day>/<time>Z/<symbol>-<expiry>-calls.csv. */
const loadStoreRuns = async (
  root: string,
  symbol: string
): Promise<readonly Run[]> => {
  const runs: Run[] = [];
  for (const day of (await readdir(root))
    .filter((name) => /^\d{4}-/u.test(name))
    .sort())
    for (const time of (await readdir(join(root, day))).sort()) {
      const folder = join(root, day, time);
      const files = (await readdir(folder)).flatMap((name) => {
        const groups = STORE_FILE.exec(name)?.groups;
        return groups?.["symbol"] === symbol ? [{ groups, name }] : [];
      });
      if (files.length === 0) continue;
      const summary: unknown = JSON.parse(
        await readFile(join(folder, "summary.json"), "utf8")
      );
      const { fetchedAt, spots } = summary as {
        fetchedAt: string;
        spots: Readonly<Record<string, number>>;
      };
      const expiries = new Map<string, GapQuote[]>();
      for (const { groups, name } of files) {
        const expiry = groups["expiry"] as string;
        const right = groups["right"] as OptionRight;
        expiries.set(expiry, [
          ...(expiries.get(expiry) ?? []),
          ...csvRows(await readFile(join(folder, name), "utf8")).map((row) =>
            quoteOf(row, right)
          ),
        ]);
      }
      runs.push({
        atMs: Date.parse(fetchedAt),
        day,
        expiries,
        spot: spots[symbol] ?? null,
      });
    }
  return runs;
};

/** The runs of one symbol in the DoltHub download: <day>/<symbol>.csv, quotes of the close. */
const loadDolthubRuns = async (
  root: string,
  symbol: string
): Promise<readonly Run[]> => {
  const runs: Run[] = [];
  for (const day of (await readdir(root)).sort()) {
    const text = await readFile(join(root, day, `${symbol}.csv`), "utf8").catch(
      () => ""
    );
    const expiries = new Map<string, GapQuote[]>();
    for (const row of csvRows(text)) {
      const expiry = row["expiration"] as string;
      expiries.set(expiry, [
        ...(expiries.get(expiry) ?? []),
        quoteOf(row, row["call_put"] === "Call" ? "call" : "put"),
      ]);
    }
    // The database repeats the last chain on some holidays. expiryCloseMs is the New York close of
    // any day.
    if (expiries.size > 0 && isNyseTradingDay(utcDayOfIso(day)))
      runs.push({ atMs: expiryCloseMs(day), day, expiries, spot: null });
  }
  return runs;
};

const TRADE_COLUMNS = [
  "symbol",
  "expiry",
  "right",
  "strike",
  "fit",
  "kind",
  "hold",
  "entry",
  "entryDay",
  "status",
  "net",
  "mid",
  "halved",
] as const satisfies readonly (keyof Trade)[];
const COUNT_COLUMNS = [
  "symbol",
  "fit",
  "judged",
  "inside",
  "flagged",
] as const satisfies readonly (keyof FitCount)[];

const toCsv = <Row>(
  columns: readonly (keyof Row & string)[],
  rows: readonly Row[]
): string =>
  `${[
    columns.join(","),
    ...rows.map((row) => columns.map((name) => String(row[name])).join(",")),
  ].join("\n")}\n`;

const tradeFrom = (row: Readonly<Record<string, string>>): Trade => ({
  entry: row["entry"] as Trade["entry"],
  entryDay: row["entryDay"] as string,
  expiry: row["expiry"] as string,
  fit: row["fit"] as SmileFit,
  halved: row["halved"] === "null" ? null : row["halved"] === "true",
  hold: Number(row["hold"]),
  kind: row["kind"] as StructureKind,
  mid: Number(row["mid"]),
  net: Number(row["net"]),
  right: row["right"] as OptionRight,
  status: row["status"] as Trade["status"],
  strike: Number(row["strike"]),
  symbol: row["symbol"] as string,
});

const countFrom = (row: Readonly<Record<string, string>>): FitCount => ({
  fit: row["fit"] as SmileFit,
  flagged: Number(row["flagged"]),
  inside: Number(row["inside"]),
  judged: Number(row["judged"]),
  symbol: row["symbol"] as string,
});

type CliIo = Readonly<{
  stdout: { write: (text: string) => unknown };
  stderr: { write: (text: string) => unknown };
}>;

const optionOf = (args: readonly string[], name: string): string => {
  const value = args[args.indexOf(`--${name}`) + 1];
  if (!args.includes(`--${name}`) || value === undefined)
    throw new Error(`--${name} is required`);
  return value;
};

const readAll = async (
  root: string,
  suffix: string
): Promise<readonly Readonly<Record<string, string>>[]> => {
  const names = (await readdir(root)).filter((name) => name.endsWith(suffix));
  const texts = await Promise.all(
    names.sort().map((name) => readFile(join(root, name), "utf8"))
  );
  return texts.flatMap(csvRows);
};

export const runOptionModelGapCli = async (
  args: readonly string[],
  io: CliIo
): Promise<number> => {
  try {
    const [command, ...rest] = args;
    const out = optionOf(rest, "out");
    if (command === "trades") {
      const earnings = csvRows(
        await readFile(optionOf(rest, "earnings"), "utf8")
      );
      const until = optionOf(rest, "until");
      await mkdir(out, { recursive: true });
      for (const symbol of optionOf(rest, "symbols").split(",")) {
        const stored = rest.includes("--dolthub")
          ? await loadDolthubRuns(optionOf(rest, "dolthub"), symbol)
          : await loadStoreRuns(optionOf(rest, "store"), symbol);
        const runs = stored.filter(({ day }) => day <= until);
        const dates = earnings
          .filter((row) => row["act_symbol"] === symbol.replace("-", "."))
          .map((row) => row["date"] as string);
        const result = studySymbol({
          earnings: dates.length === 0 ? null : dates,
          runs,
          symbol,
        });
        await writeFile(
          join(out, `${symbol}.trades.csv`),
          toCsv<Trade>(TRADE_COLUMNS, result.trades)
        );
        await writeFile(
          join(out, `${symbol}.counts.csv`),
          toCsv<FitCount>(COUNT_COLUMNS, result.counts)
        );
        io.stdout.write(
          `${symbol}: ${runs.length} runs, ${result.trades.length} trades\n`
        );
      }
      return 0;
    }
    if (command === "report") {
      const root = optionOf(rest, "trades");
      const text = renderDataset(
        optionOf(rest, "name"),
        (await readAll(root, ".trades.csv")).map(tradeFrom),
        (await readAll(root, ".counts.csv")).map(countFrom)
      );
      await writeFile(out, text);
      io.stdout.write(text);
      return 0;
    }
    throw new Error("Usage: option-model-gap trades|report --out <path> ...");
  } catch (error) {
    io.stderr.write(`${String(error)}\n`);
    return 1;
  }
};
