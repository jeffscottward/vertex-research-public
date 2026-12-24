import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { GapQuote } from "../../packages/api/src/options/option-model-gap.ts";
import {
  blackScholes,
  yearsToExpiry,
} from "../../packages/api/src/options/options-chain-greeks.ts";
import {
  inEarningsWeek,
  type Run,
  renderDataset,
  runOptionModelGapCli,
  structuresAround,
  studySymbol,
  summarize,
  type Trade,
} from "./option-model-gap.ts";

const EXPIRY = "2027-01-15";
const STRIKES = Array.from({ length: 11 }, (_, index) => 80 + 4 * index);
type Bump = Readonly<Record<number, number>>;

// A clean chain at spot 100; `calls` moves the mid of single calls.
const quotesOf = (
  day: string,
  calls: Bump = {},
  { scale = 1, volatility = 0.3 } = {}
): GapQuote[] =>
  STRIKES.flatMap((strike) =>
    (["call", "put"] as const).map((right) => {
      const fair =
        blackScholes({
          dividendYield: 0,
          rate: 0.04,
          right,
          spot: 100,
          strike,
          volatility,
          years: yearsToExpiry(EXPIRY, new Date(`${day}T17:00:00Z`)),
        })?.price ?? 0;
      const mid = fair + (right === "call" ? (calls[strike] ?? 0) : 0);
      return {
        ask: (mid + 0.01) * scale,
        bid: Math.max(0, mid - 0.01) * scale,
        lastTradeAt: null,
        right,
        strike: strike * scale,
      };
    })
  );
const runOf = (
  day: string,
  quotes: readonly GapQuote[] = quotesOf(day),
  expiry = EXPIRY
): Run => ({
  atMs: Date.parse(`${day}T17:00:00Z`),
  day,
  expiries: new Map([[expiry, quotes]]),
  spot: 100,
});
const CHEAP = { 104: -0.4 };
const without = (day: string, strike: number): GapQuote[] =>
  quotesOf(day).filter((quote) => quote.strike !== strike);
const study = (
  runs: readonly Run[],
  symbol = "SPY",
  earnings: readonly string[] | null = null
) => studySymbol({ earnings, runs, symbol });
const pick = (trades: readonly Trade[], more: Partial<Trade> = {}): Trade[] => {
  const want = {
    entry: "next",
    fit: "local",
    hold: 1,
    kind: "butterfly",
    right: "call",
    strike: 104,
    ...more,
  };
  return trades.filter((trade) =>
    Object.entries(want).every(
      ([name, value]) => trade[name as keyof Trade] === value
    )
  );
};
// The call at 104 is 40 cents cheap in the first two runs and fair on the third day.
const RECOVERS = [
  runOf("2026-12-07", quotesOf("2026-12-07", CHEAP)),
  runOf("2026-12-08", quotesOf("2026-12-08", CHEAP)),
  runOf("2026-12-09"),
];

describe("inEarningsWeek", () => {
  it("covers the whole calendar weeks of entry and exit", () => {
    // Entry on a Thursday, exit on the next Tuesday.
    const inWeek = (day: string) =>
      inEarningsWeek([day], "2026-12-10", "2026-12-15");
    expect(inWeek("2026-12-07")).toBe(true);
    expect(inWeek("2026-12-18")).toBe(true);
    expect(inWeek("2026-12-04")).toBe(false);
    expect(inWeek("2026-12-21")).toBe(false);
  });
});

describe("structuresAround", () => {
  const usable = (right: "call" | "put", strike: number, spread = 0.1) => ({
    ask: 2 + spread,
    bid: 2,
    mid: 2 + spread / 2,
    right,
    strike,
  });

  it("builds a vertical further out of the money and an even butterfly", () => {
    const [vertical, butterfly, ...rest] = structuresAround(
      usable("put", 100),
      [80, 95, 100, 110, 120].map((strike) => usable("put", strike))
    );
    expect(rest).toEqual([]);
    expect(vertical?.legs).toEqual([
      { quantity: 1, right: "put", strike: 100 },
      { quantity: -1, right: "put", strike: 95 },
    ]);
    // Two spreads of 10 cents and 2 contracts x 2 x $0.0065.
    expect(vertical?.cost).toBeCloseTo(0.2 + 0.026, 9);
    // 95 has no partner at 105; 80 and 120 are at the same distance.
    expect(
      butterfly?.legs.map(({ quantity, strike }) => [quantity, strike])
    ).toEqual([
      [2, 100],
      [-1, 80],
      [-1, 120],
    ]);
    expect(butterfly?.cost).toBeCloseTo(0.4 + 0.052, 9);
  });

  it("builds nothing without a strike to pair with", () => {
    const own = usable("call", 100);
    expect(structuresAround(own, [own, usable("call", 90)])).toEqual([]);
  });
});

describe("studySymbol", () => {
  it("buys a cheap contract at the next run's ask and sells the recovery at the bid", () => {
    const { counts, trades } = study(RECOVERS);
    const [trade, ...rest] = pick(trades);
    expect(rest).toEqual([]);
    expect(trade).toMatchObject({
      entryDay: "2026-12-08",
      halved: true,
      status: "closed",
      symbol: "SPY",
    });
    // Two contracts recover 40 cents each. The costs are 8 cents of spreads and 5.2 cents of
    // commissions; both are shares of the same maximum loss.
    const { mid = 0, net = 0 } = trade ?? {};
    expect(mid).toBeGreaterThan(0.25);
    expect(mid - net).toBeCloseTo((mid * 0.132) / 0.8, 2);
    const local = counts.find(({ fit }) => fit === "local");
    expect(local?.judged).toBeGreaterThan(40);
    expect(local?.flagged).toBeGreaterThan(0);
    expect(local?.inside).toBeGreaterThan(0);
  });

  it("sells a contract that is too expensive", () => {
    const rich = (day: string) => runOf(day, quotesOf(day, { 104: 0.15 }));
    const { trades } = study([
      rich("2026-12-07"),
      rich("2026-12-08"),
      runOf("2026-12-09"),
    ]);
    expect(pick(trades)[0]?.net).toBeGreaterThan(0);
  });

  it("fills the best case at the signal's own run and holds one position at a time", () => {
    const same = pick(study(RECOVERS).trades, { entry: "same" });
    // The signals of day 1 and day 2: day 2 is still inside the first position.
    expect(same.map(({ entryDay }) => entryDay)).toEqual(["2026-12-07"]);
    // Day 1 to day 2: nothing recovered, only costs.
    expect(same[0]?.net).toBeLessThan(0);
    expect(same[0]?.halved).toBe(false);
  });

  // One study per test from here on: a study takes about a second on a CI coverage shard.
  const [first, second] = RECOVERS as [Run, Run];
  const gone = runOf("2026-12-09", without("2026-12-09", 104));

  it.each([
    ["missing without the quote on the exit day", [gone], "missing"],
    [
      "closed when the quote is back one day later",
      [gone, runOf("2026-12-10")],
      "closed",
    ],
    ["open when the data ends", [], "open"],
    ["open when the data has a hole there", [runOf("2026-12-22")], "open"],
  ] as const)("an exit is %s", (_, later, status) => {
    const [trade] = pick(study([first, second, ...later]).trades);
    expect(trade?.status).toBe(status);
    if (status !== "closed")
      expect(trade).toMatchObject({ halved: null, net: 0 });
  });

  it("does not know if a gap closed when a leg has no model price at the exit", () => {
    // Both quotes are there, but too wide for the model.
    const wide = quotesOf("2026-12-09").map((quote) =>
      quote.strike === 104 ? { ...quote, ask: 9, bid: 0 } : quote
    );
    const [trade] = pick(
      study([first, second, runOf("2026-12-09", wide)]).trades
    );
    expect(trade).toMatchObject({ halved: null, net: -1, status: "closed" });
  });

  it.each([
    ["a run too many days later", runOf("2026-12-14"), 0],
    [
      "a leg without a quote",
      runOf("2026-12-08", without("2026-12-08", 108)),
      0,
    ],
    ["no quotes of the expiry", { ...second, expiries: new Map() }, 0],
    [
      "a leg with a locked market",
      runOf(
        "2026-12-08",
        quotesOf("2026-12-08").map((quote) =>
          quote.strike === 108 ? { ...quote, ask: 1, bid: 1 } : quote
        )
      ),
      0,
    ],
    ["every leg quoted", runOf("2026-12-08"), 1],
  ] as const)("the next run has %s", (_, next, entries) => {
    expect(pick(study([first, next]).trades)).toHaveLength(entries);
  });

  it("leaves out structures that risk more than 2 % of the example account", () => {
    const big = RECOVERS.map(({ day }, index) =>
      runOf(day, quotesOf(day, index < 2 ? CHEAP : {}, { scale: 20 }))
    ).map((run) => ({ ...run, spot: 2000 }));
    const { counts, trades } = study(big);
    expect(counts.some(({ flagged }) => flagged > 0)).toBe(true);
    expect(pick(trades, { strike: 2080 })).toEqual([]);
  });

  // 2027-01-15 is a Friday: the loser day is Tuesday 2027-01-12, the planned exit 2027-01-14.
  const near = (day: string, bump: number) =>
    runOf(day, quotesOf(day, { 104: bump }, { volatility: 1 }));

  it.each([
    // Still as cheap on the 12th: closed there at a loss, no later run needed.
    ["a loser closes three trading days before expiry", -0.4, [], "closed", -1],
    ["a winner waits for the planned day", 0, [], "open", 0],
    [
      "a winner closes on the planned day",
      0,
      [near("2027-01-14", 0)],
      "closed",
      1,
    ],
    ["nothing closes on the expiry day", 0, [near("2027-01-15", 0)], "open", 0],
  ] as const)("%s", (_, after, later, status, sign) => {
    const { trades } = study([
      near("2027-01-06", -0.4),
      near("2027-01-07", -0.4),
      near("2027-01-11", after),
      near("2027-01-12", after),
      ...later,
    ]);
    const [trade] = pick(trades, { hold: 5 });
    expect(trade?.status).toBe(status);
    expect(Math.sign(trade?.net ?? 9)).toBe(sign);
  });

  it("leaves out a holding period that reaches the expiry", () => {
    const { trades } = study([
      near("2027-01-07", -0.4),
      near("2027-01-08", -0.4),
    ]);
    expect(pick(trades, { hold: 1 })).toHaveLength(1);
    expect(pick(trades, { hold: 5 })).toEqual([]);
  });

  it("knows the maximum loss between half-dollar strikes", () => {
    // 62.50, 65 and 67.50: every number is 0.625 of the usual chain, so the shares stay the same
    // but for the commission.
    const small = RECOVERS.map(({ day }, index) => ({
      ...runOf(day, quotesOf(day, index < 2 ? CHEAP : {}, { scale: 0.625 })),
      spot: 62.5,
    }));
    const usual = pick(study(RECOVERS).trades)[0]?.mid ?? 0;
    const half = pick(study(small).trades, { strike: 65 })[0]?.mid ?? 0;
    expect(half / usual).toBeGreaterThan(0.97);
    expect(half / usual).toBeLessThan(1.01);
  });

  it("does not count a gap that turned around as closed", () => {
    const day = "2026-12-09";
    const turned = runOf(day, quotesOf(day, { 104: 0.4 }));
    expect(pick(study([first, second, turned]).trades)[0]?.halved).toBe(false);
  });

  it.each([
    ["a 3x fund", "TQQQ", null],
    ["a stock without earnings dates", "AAPL", null],
    ["a stock in its earnings week", "AAPL", ["2026-12-10"]],
  ])("does not trade %s", (_, symbol, earnings) => {
    expect(study(RECOVERS, symbol, earnings).trades).toEqual([]);
  });

  it("does not trade a stock with earnings in the week of a late exit", () => {
    // Planned for the 9th; three days late is Monday the 14th, so that week counts too.
    expect(pick(study(RECOVERS, "AAPL", ["2026-12-16"]).trades)).toEqual([]);
  });

  it("trades a stock with earnings in another week", () => {
    expect(pick(study(RECOVERS, "AAPL", ["2026-11-02"]).trades)).toHaveLength(
      1
    );
  });
});

const tradesOn = (
  days: number,
  perDay: number,
  net: (day: number) => number,
  more: Partial<Trade> = {}
): Trade[] =>
  Array.from({ length: days * perDay }, (_, index) => {
    const day = index % days;
    return {
      entry: "next",
      entryDay: new Date(Date.UTC(2026, 5, 1) + 7 * day * 86_400_000)
        .toISOString()
        .slice(0, 10),
      expiry: EXPIRY,
      fit: "local",
      halved: true,
      hold: 1,
      kind: "vertical",
      mid: 0.1,
      net: net(day),
      right: "call",
      status: "closed",
      strike: 100,
      symbol: "SPY",
      ...more,
    };
  });
const verdict = (trades: readonly Trade[]) =>
  summarize(trades, "next").find(
    ({ fit, hold, kind }) =>
      fit === "local" && hold === 1 && kind === "vertical"
  );

describe("summarize", () => {
  const good = (day: number) => 0.1 + 0.01 * (day % 3);

  it("applies the pass rule in order", () => {
    expect(verdict([])).toMatchObject({
      halved: null,
      t: null,
      verdict: "too few",
    });
    expect(verdict(tradesOn(5, 40, good))?.verdict).toBe("too few");
    expect(verdict(tradesOn(20, 5, () => -0.1))?.verdict).toBe("not positive");
    expect(
      verdict(tradesOn(20, 5, (day) => (day % 2 === 0 ? 1 : -0.9)))?.verdict
    ).toBe("not significant");
    expect(verdict(tradesOn(20, 5, good, { halved: false }))?.verdict).toBe(
      "gaps stay open"
    );
    expect(verdict(tradesOn(20, 5, good, { halved: null }))?.verdict).toBe(
      "gaps stay open"
    );
    const lost = tradesOn(20, 1, good, { status: "missing" });
    expect(verdict([...tradesOn(20, 5, good), ...lost])?.verdict).toBe(
      "missing quotes"
    );
    expect(verdict(tradesOn(20, 5, good))).toMatchObject({
      blocks: 20,
      entryDays: 20,
      trades: 100,
      verdict: "passed",
      winners: 1,
    });
  });

  it("counts entry days of one holding period as one block", () => {
    const days = [
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
    ];
    const trades = days.flatMap((entryDay) =>
      tradesOn(1, 1, () => 0.1, { entryDay, hold: 5 })
    );
    const result = summarize(trades, "next").find(
      ({ fit, hold, kind }) =>
        fit === "local" && hold === 5 && kind === "vertical"
    );
    expect(result?.entryDays).toBe(5);
    expect(result?.blocks).toBeLessThanOrEqual(2);
  });
});

describe("renderDataset", () => {
  it("shows the numbers of a variant and names an empty data set", () => {
    const some = renderDataset(
      "Some",
      tradesOn(2, 2, (day) => day / 10),
      []
    );
    expect(some).toContain("|local|vertical|1|4|2|2|5.0 %|5.0 %|1.0|");
    const text = renderDataset("Empty", [], []);
    expect(text).toContain("Entry days: none to none.");
    expect(text).toContain(
      "|local|vertical|1|0|0|0|none|none|none|none|none|none|0.0 %|0|too few|"
    );
  });
});

describe("command line", () => {
  const folders: string[] = [];
  afterEach(async () => {
    for (const folder of folders.splice(0))
      await rm(folder, { force: true, recursive: true });
  });
  const run = async (...args: string[]) => {
    const text = { err: "", out: "" };
    const code = await runOptionModelGapCli(args, {
      stderr: { write: (part) => (text.err += part) },
      stdout: { write: (part) => (text.out += part) },
    });
    return { code, ...text };
  };
  const folder = async () => {
    const path = await mkdtemp(join(tmpdir(), "option-model-gap-"));
    folders.push(path);
    await writeFile(
      join(path, "earnings.csv"),
      "act_symbol,date\nBRK.B,2026-11-02\n"
    );
    return path;
  };
  const lines = (
    quotes: readonly GapQuote[],
    line: (quote: GapQuote) => string
  ): string => quotes.map(line).join("\n");

  it("reads the snapshot store and the DoltHub files, and writes the report", async () => {
    const root = await folder();
    for (const { day, expiries } of RECOVERS) {
      const quotes = expiries.get(EXPIRY) ?? [];
      const store = join(root, "store", day, "170000Z");
      await mkdir(store, { recursive: true });
      await writeFile(
        join(store, "summary.json"),
        JSON.stringify({
          fetchedAt: `${day}T17:00:00+00:00`,
          spots: { "BRK-B": 100 },
        })
      );
      for (const right of ["call", "put"] as const)
        await writeFile(
          join(store, `BRK-B-${EXPIRY}-${right}s.csv`),
          `contractSymbol,lastTradeDate,strike,lastPrice,bid,ask\n${lines(
            quotes.filter((quote) => quote.right === right),
            ({ ask, bid, strike }) =>
              `X,${day} 15:00:00+00:00,${strike},,${bid},${ask}`
          )}\nX,,130,,,nan\nX,,132\n`
        );
      const dolthub = join(root, "dolthub", day);
      await mkdir(dolthub, { recursive: true });
      // Windows line ends, as an earlier download wrote them.
      await writeFile(
        join(dolthub, "BRK-B.csv"),
        `expiration,strike,call_put,bid,ask\n${lines(
          quotes,
          ({ ask, bid, right, strike }) =>
            `${EXPIRY},${strike},${right === "call" ? "Call" : "Put"},${bid},${ask}`
        )}`.replaceAll("\n", "\r\n")
      );
    }
    // A run without the symbol, a day without its file and a folder that is no day.
    await mkdir(join(root, "store", "2026-12-10", "170000Z"), {
      recursive: true,
    });
    await mkdir(join(root, "store", "cache"));
    await mkdir(join(root, "dolthub", "2026-12-10"));
    // The database repeats a chain on a holiday (Labor Day): not a run.
    await cp(
      join(root, "dolthub", "2026-12-07"),
      join(root, "dolthub", "2026-09-07"),
      { recursive: true }
    );
    const common = [
      "--earnings",
      join(root, "earnings.csv"),
      "--symbols",
      "BRK-B",
      "--until",
      "2026-12-09",
    ];
    for (const source of ["store", "dolthub"]) {
      const out = join(root, `out-${source}`);
      const trades = await run(
        "trades",
        `--${source}`,
        join(root, source),
        ...common,
        "--out",
        out
      );
      expect(trades).toMatchObject({ code: 0, err: "" });
      expect(trades.out).toMatch(/^BRK-B: 3 runs, [1-9]\d* trades\n$/u);
      const file = join(root, `${source}.md`);
      const report = await run(
        "report",
        "--trades",
        out,
        "--name",
        source,
        "--out",
        file
      );
      expect(report.code).toBe(0);
      expect(await readFile(file, "utf8")).toBe(report.out);
      expect(report.out).toContain(
        "Symbols: 1. Entry days: 2026-12-07 to 2026-12-09."
      );
      expect(report.out).toMatch(/\|local\|butterfly\|1\|[1-9]\d*\|1\|1\|/u);
    }
  });

  it("does not trade a stock the earnings file does not know, and needs no spot", async () => {
    const root = await folder();
    const store = join(root, "store", "2026-12-07", "170000Z");
    await mkdir(store, { recursive: true });
    await writeFile(
      join(store, "summary.json"),
      JSON.stringify({ fetchedAt: "2026-12-07T17:00:00+00:00", spots: {} })
    );
    await writeFile(join(store, `KO-${EXPIRY}-calls.csv`), "strike,bid,ask\n");
    const result = await run(
      "trades",
      "--store",
      join(root, "store"),
      "--earnings",
      join(root, "earnings.csv"),
      "--symbols",
      "KO",
      "--until",
      "2026-12-31",
      "--out",
      join(root, "out")
    );
    expect(result).toMatchObject({ code: 0, out: "KO: 1 runs, 0 trades\n" });
  });

  it("names what is missing", async () => {
    expect(await run("report")).toMatchObject({
      code: 1,
      err: "Error: --out is required\n",
    });
    expect((await run("report", "--out")).err).toBe(
      "Error: --out is required\n"
    );
    expect((await run("other", "--out", "x")).err).toContain("Usage");
  });
});
