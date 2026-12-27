import {
  FINVIZ_LISTS,
  blackScholes,
  computeOptionsExpectedMove,
  daysToExpiry,
  expiryCloseMs,
  type FinvizListInput,
  type FinvizStockInput,
  type MarketBarsInput,
  type MarketBarsOutput,
  type OptionContract,
  type OptionsChainExpiriesInput,
  type OptionsChainExpiriesOutput,
  type OptionsChainInput,
  type OptionsChainOutput,
  type OptionsExpectedMoveInput,
  optionLambda,
  optionMarkPrice,
  yearsToExpiry,
} from "@darkfactory/api";

import type { MarketDataGateway } from "../../components/portal/market-data-client.ts";
import type { FinvizGateway } from "../finviz/finviz-client.ts";
import type { OptionsChainGateway } from "./options-chain-client.ts";

// Deterministic DUMMY market data for tests and the /lab component browser. Prices, quotes,
// volumes and open interest are generated from the symbol; none of it is real market data.
// The chain mimics the merged response (Quant Data first, then IBKR, then Yahoo): the 13 strikes
// nearest the spot carry an "IBKR" quote and "Quant Data" open interest and flow, the rest are
// tagged Yahoo, as the real merge does for contracts that Quant Data and IBKR do not have.
// Special symbols: NOOPT lists no options, FAIL makes every request fail. STORED is an evening on
// which Yahoo refuses: the nearest expiry has no quotes, the others have stored ones. CLOSED is the same
// evening with IBKR's closing quotes for the 13 strikes nearest the spot.

export const FAKE_NOW = new Date("2026-11-04T15:00:00.000Z");
const RATE = 0.04;

type FakeOptions = Readonly<{
  now?: Date;
  spotFor?: (symbol: string) => number;
}>;

const MODULUS = 2_147_483_647;

// Polynomial string hash: the same symbol always gives the same numbers.
const hash = (text: string): number => {
  let value = 7;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) % MODULUS;
  return value;
};

// Park-Miller pseudo-random generator in (0, 1).
const random = (seed: number): (() => number) => {
  let state = (seed % (MODULUS - 1)) + 1;
  return () => {
    state = (state * 48_271) % MODULUS;
    return state / MODULUS;
  };
};

const cents = (value: number): number => Math.round(value * 100) / 100;

/** Dummy spot price for a symbol, between 20 and 520. */
export const fakeSpot = (symbol: string): number =>
  cents(20 + (hash(symbol) % 50_000) / 100);

const failure = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

// Next six weekly Fridays plus the third Friday of the next four months.
const fakeExpiries = (now: Date): string[] => {
  const today = isoDay(now);
  const dates = new Set<string>();
  const day = new Date(`${today}T00:00:00Z`);
  const toFriday = (5 - day.getUTCDay() + 7) % 7;
  for (let week = 0; week < 6; week += 1)
    dates.add(
      isoDay(new Date(day.getTime() + (toFriday + 7 * week) * 86_400_000))
    );
  for (let month = 1; month <= 4; month += 1) {
    const first = new Date(
      Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + month, 1)
    );
    const firstFriday = 1 + ((5 - first.getUTCDay() + 7) % 7);
    dates.add(
      isoDay(
        new Date(
          Date.UTC(
            first.getUTCFullYear(),
            first.getUTCMonth(),
            firstFriday + 14
          )
        )
      )
    );
  }
  return [...dates].sort();
};

const quoteFields = (
  symbol: string,
  now: Date,
  spot: number
): OptionsChainExpiriesOutput => ({
  currency: "USD",
  expiries: fakeExpiries(now).map((date) => ({
    date,
    dte: daysToExpiry(date, isoDay(now)),
  })),
  expiriesSources: ["quantdata", "ibkr", "yahoo"],
  // Quant Data sends no quote time, as on the server.
  quoteTime: null,
  receivedAt: now.toISOString(),
  sources: [
    { message: null, source: "quantdata", status: "used" },
    { message: null, source: "ibkr", status: "used" },
    { message: null, source: "yahoo", status: "used" },
    { message: null, source: "nasdaq", status: "off" },
  ],
  spot,
  spotSource: "quantdata",
  symbol,
});

const strikeStep = (spot: number): number =>
  spot < 50 ? 1 : spot < 200 ? 5 : 10;

const fakeContract = (
  symbol: string,
  expiry: string,
  right: "call" | "put",
  strike: number,
  spot: number,
  now: Date,
  // One of the strikes nearest the spot: the ones the dummy IBKR and Quant Data cover.
  near: boolean
): OptionContract => {
  const moneyness = Math.log(strike / spot);
  const years = Math.max(yearsToExpiry(expiry, now), 1 / 365);
  // Far strikes get no IV (like provider placeholders), so the lab shows missing Greeks.
  const iv =
    Math.abs(moneyness) > 0.4
      ? null
      : 0.28 + 0.9 * moneyness * moneyness + 0.02 / Math.sqrt(years);
  const model =
    iv === null
      ? null
      : blackScholes({
          dividendYield: 0,
          rate: RATE,
          right,
          spot,
          strike,
          volatility: iv,
          years,
        });
  const intrinsic = Math.max(
    0,
    right === "call" ? spot - strike : strike - spot
  );
  const price = model?.price ?? intrinsic;
  const spread = Math.max(0.01, price * 0.03);
  const ask = cents(price + spread);
  const bid = cents(Math.max(0, price - spread));
  const last = cents(price);
  const mark = optionMarkPrice(bid, ask, last);
  const volume = Math.floor(6000 * Math.exp(-Math.abs(moneyness) * 14));
  const code = `${expiry.slice(2).replaceAll("-", "")}${right === "call" ? "C" : "P"}${String(Math.round(strike * 1000)).padStart(8, "0")}`;
  return {
    ask,
    bid,
    change: cents(price * 0.04 * (right === "call" ? 1 : -1)),
    contractSymbol: `${symbol}${code}`.slice(0, 40),
    flow: near
      ? {
          premium: cents(price * volume * 10),
          trades: 1 + (volume % 7),
          volume: Math.floor(volume / 10),
        }
      : null,
    greeks:
      model === null
        ? null
        : {
            ...model.higherOrder,
            delta: model.delta,
            gamma: model.gamma,
            lambda: optionLambda(model.delta, spot, mark),
            rho: model.rho,
            theta: model.theta,
            vega: model.vega,
          },
    inTheMoney: right === "call" ? strike < spot : strike > spot,
    iv,
    last,
    lastTradeAt: now.toISOString(),
    // One percent above the dummy mid, so the lab shows a gap.
    ...(model === null
      ? {}
      : {
          model: {
            gap: price * 1.01 - (bid + ask) / 2,
            price: price * 1.01,
          },
        }),
    openInterest: volume * 7 + 13,
    sources: {
      delta: model === null ? null : "model",
      iv: iv === null ? null : "yahoo",
      openInterest: near ? "quantdata" : "yahoo",
      quote: near ? "ibkr" : "yahoo",
    },
    volume,
  };
};

// The chain of STORED: no live or Yahoo quote, and stored ones except for the nearest expiry.
const withStoredQuotes = (chain: OptionsChainOutput): OptionsChainOutput => {
  const has = chain.expiry !== chain.expiries[0]?.date;
  // Every dummy row has a call and a put.
  const past = (contract: OptionContract | null): OptionContract => {
    const { model, ...rest } = contract as OptionContract;
    return {
      ...rest,
      ...(has && model !== undefined ? { model } : {}),
      ask: has ? rest.ask : null,
      bid: has ? rest.bid : null,
      change: null,
      greeks: rest.greeks === null ? null : { ...rest.greeks, lambda: null },
      last: null,
      lastTradeAt: null,
      sources: { ...rest.sources, quote: has ? "stored" : null },
      volume: null,
    };
  };
  const [quantdata, , , nasdaq] = chain.sources;
  const reason = "Yahoo Finance gave no bid and ask for this expiry.";
  return {
    ...chain,
    rows: chain.rows.map(({ call, put, strike }) => ({
      call: past(call),
      put: past(put),
      strike,
    })),
    sources: [
      quantdata,
      {
        message:
          "IBKR live quotes are asked only during the US regular session (09:30 to 16:00 New York)",
        source: "ibkr",
        status: "off",
      },
      {
        message:
          "Yahoo refuses requests from this server (HTTP 429); paused, retries later",
        source: "yahoo",
        status: "failed",
      },
      nasdaq,
    ],
    storedQuotes: has
      ? {
          message: `${reason} Stored ones are shown: chain snapshot of 2026-11-03 14:00 New York time, 20 h old, collected from yahoo. They are not live quotes.`,
          quoteCount: 2 * chain.rows.length,
          snapshotAt: "2026-11-03T19:00:00.000Z",
          source: "yahoo",
        }
      : {
          message: `${reason} No stored chain of it either: the newest one (2026-11-03 14:00 New York time) has 2026-12-18, 2027-01-15.`,
          quoteCount: 0,
          snapshotAt: null,
          source: null,
        },
  };
};

// The chain of CLOSED: as STORED, and with `asked` the "IBKR" quotes of `chain` as closing quotes.
const withClosingQuotes = (
  chain: OptionsChainOutput,
  asked: boolean
): OptionsChainOutput => {
  const stored = withStoredQuotes(chain);
  const sessionDate = "2026-11-03";
  const closed = "The US regular session is over.";
  let quoteCount = 0;
  // Every dummy row has a call and a put, with Greeks and a model price while the expiry is open.
  const close = (
    live: OptionContract | null,
    past: OptionContract | null
  ): OptionContract => {
    const { ask, bid, greeks, model, sources } = live as OptionContract;
    const shown = past as OptionContract;
    if (!asked || sources.quote !== "ibkr") return shown;
    quoteCount += 1;
    const { delta } = greeks as NonNullable<OptionContract["greeks"]>;
    return {
      ...shown,
      ask,
      // Nobody bids for the far out-of-the-money ones.
      bid: Math.abs(delta) < 0.1 ? null : bid,
      model: model as NonNullable<OptionContract["model"]>,
      sources: { ...shown.sources, quote: "closing" },
    };
  };
  const rows = stored.rows.map((row, index) => {
    const live = chain.rows[index] as OptionsChainOutput["rows"][number];
    return {
      ...row,
      call: close(live.call, row.call),
      put: close(live.put, row.put),
    };
  });
  return {
    ...stored,
    closingQuotes: {
      message: asked
        ? `${closed} ${quoteCount} contracts show IBKR's closing bid and ask of the ${sessionDate} session. They are not live quotes. IBKR sends no quote time: the date is the last US session.`
        : `${closed} IBKR's closing quotes of the ${sessionDate} session are loading.`,
      pending: !asked,
      quoteCount,
      sessionDate,
    },
    rows,
  };
};

/** Dummy options chain gateway: 41 strikes around the dummy spot for every fake expiry. */
export const createFakeOptionsChainGateway = (
  options: FakeOptions = {}
): OptionsChainGateway => {
  const now = options.now ?? FAKE_NOW;
  const spotOf = options.spotFor ?? fakeSpot;
  const check = (symbol: string): string => {
    const upper = symbol.trim().toUpperCase();
    if (upper === "FAIL")
      throw failure("UNAVAILABLE", "Options data source unavailable (dummy)");
    if (upper === "NOOPT")
      throw failure("NOT_FOUND", `No listed options for ${upper} (dummy)`);
    return upper;
  };
  const readChain = ({ symbol, expiry, quoteFallback }: OptionsChainInput) =>
    Promise.resolve().then(() => {
      const upper = check(symbol);
      const spot = spotOf(upper);
      const fields = quoteFields(upper, now, spot);
      const match =
        expiry === undefined
          ? fields.expiries.find(
              (item) => expiryCloseMs(item.date) > now.getTime()
            )
          : fields.expiries.find((item) => item.date === expiry);
      if (match === undefined)
        throw failure(
          "NOT_FOUND",
          `No ${upper} options expire on ${expiry} (dummy)`
        );
      const selected = match.date;
      const step = strikeStep(spot);
      const center = Math.round(spot / step) * step;
      const strikes = Array.from(
        { length: 41 },
        (_, index) => center + (index - 20) * step
      ).filter((strike) => strike > 0);
      const output: OptionsChainOutput = {
        ...fields,
        assumptions: {
          dayCount: "act/365",
          dividendYield: 0,
          model: "black-scholes-european",
          riskFreeRate: RATE,
        },
        dte: match.dte,
        expiry: selected,
        flowFirstPageOnly: false,
        notes: [
          "DUMMY DATA for the lab and tests. These are not market quotes.",
          "Greeks are calculated with Black-Scholes (European exercise): risk-free rate 4.00 % (fixed assumption), dividend yield 0.00 %.",
        ],
        rows: strikes.map((strike) => {
          const near = Math.abs(strike - center) <= 6 * step;
          return {
            call: fakeContract(
              upper,
              selected,
              "call",
              strike,
              spot,
              now,
              near
            ),
            put: fakeContract(upper, selected, "put", strike, spot, now, near),
            strike,
          };
        }),
      };
      if (upper === "CLOSED")
        return withClosingQuotes(output, quoteFallback === "closing");
      return upper === "STORED" ? withStoredQuotes(output) : output;
    });
  return Object.freeze({
    chain: readChain,
    expectedMove: (input: OptionsExpectedMoveInput) =>
      readChain(input).then((chain) => computeOptionsExpectedMove(chain, now)),
    expiries: ({ symbol }: OptionsChainExpiriesInput) =>
      Promise.resolve().then(() => {
        const upper = check(symbol);
        return quoteFields(upper, now, spotOf(upper));
      }),
  });
};

const BAR_STEP_SECONDS: Readonly<
  Record<MarketBarsInput["barSize"] & string, number>
> = {
  "1 day": 86_400,
  "1 hour": 3600,
  "1 min": 60,
  "5 mins": 300,
  "15 mins": 900,
  "30 mins": 1800,
};

/** Dummy IBKR-shaped bars: a seeded random walk ending at the fake spot. */
export const createFakeMarketDataGateway = (
  options: FakeOptions = {}
): MarketDataGateway => {
  const now = options.now ?? FAKE_NOW;
  return Object.freeze({
    bars: (input: MarketBarsInput): Promise<MarketBarsOutput> =>
      Promise.resolve().then(() => {
        const symbol = input.symbol.trim().toUpperCase();
        if (symbol === "FAIL")
          throw failure(
            "UNAVAILABLE",
            "IBKR history service unavailable (dummy)"
          );
        const barSize = input.barSize ?? "1 day";
        const step = BAR_STEP_SECONDS[barSize];
        const count = barSize === "1 day" ? 252 : 390;
        const next = random(hash(`${symbol}|${barSize}`));
        const end = Math.floor(now.getTime() / 1000 / step) * step;
        let walk = fakeSpot(symbol);
        const closes: number[] = [walk];
        for (let index = 1; index < count; index += 1) {
          walk = Math.max(1, walk * (1 + (next() - 0.5) * 0.04));
          closes.unshift(walk);
        }
        const bars = closes.map((close, index) => {
          const open = cents(close * (1 + (next() - 0.5) * 0.01));
          const c = cents(close);
          return {
            c,
            h: cents(Math.max(open, c) * (1 + next() * 0.01)),
            l: cents(Math.min(open, c) * (1 - next() * 0.01)),
            o: open,
            t: end - (count - 1 - index) * step,
            v: Math.floor(1_000_000 + next() * 9_000_000),
          };
        });
        return {
          asOf: new Date(end * 1000).toISOString(),
          bars,
          cache: { ageSeconds: 0, hit: false, stale: false, ttlSeconds: 300 },
          contract: {
            conId: hash(symbol) % 1_000_000,
            currency: "USD",
            exchange: "SMART",
            lastTradeDateOrContractMonth: null,
            localSymbol: symbol,
            longName: `${symbol} Dummy Corp (fake)`,
            matches: 1,
            multiplier: null,
            secType: "STK",
            timeZoneId: "US/Eastern",
          },
          count: bars.length,
          fetchedAt: now.toISOString(),
          receivedAt: now.toISOString(),
          request: {
            barSize,
            contractMonth: null,
            currency: "USD",
            duration: input.duration ?? "1 Y",
            exchange: "SMART",
            secType: "STK",
            symbol,
            useRTH: input.useRTH ?? true,
            whatToShow: input.whatToShow ?? "TRADES",
          },
          source: "ibkr-gateway",
        } satisfies MarketBarsOutput;
      }),
  });
};

/** One made-up row of a Finviz list. */
const fakeFinvizRow = (ticker: string, index: number) => ({
  analystActions: [
    {
      action: "Upgrade",
      date: "11/03/2026",
      firm: "Example Bank",
      rating: "Hold → Buy",
    },
  ],
  averageVolume: 1_200_000,
  change: 4.25 - index * 2,
  country: "USA",
  exchange: "NASD",
  industry: "Example Machines",
  marketCap: 2_400_000_000 / (index + 1),
  name: `${ticker} Example Inc`,
  price: cents(fakeSpot(ticker)),
  ticker,
  volume: 6_000_000 - index * 900_000,
});

/** One made-up industry. */
const fakeFinvizIndustry = (name: string, index: number) => ({
  change: 0.8 - index * 0.5,
  epsNext5Y: 12.5 + index,
  epsPast5Y: 9.1 - index * 4,
  forwardPe: 16.4 + index,
  marketCap: 820_000_000_000 / (index + 1),
  name,
  pb: 3.1 + index / 2,
  pc: 14.2,
  pe: index === 2 ? null : 19.8 + index * 3,
  peg: 1.4,
  pfcf: 21.3,
  ps: 2.2 + index / 4,
  salesPast5Y: 7.7,
  volume: 84_000_000,
});

/** Finviz detail of a symbol with made-up values. */
export const createFakeFinvizGateway = (): FinvizGateway => {
  const points = (values: readonly number[]) =>
    values.map((value, index) => ({ period: String(2022 + index), value }));
  const series = {
    eps: points([-0.4, 1.1, 2.3, 3.2]),
    sales: points([820, 910, 1040, 1180]),
    shares: points([52, 51, 50, 49]),
  };
  const field = (label: string, value: string, hint = label) => ({
    hint,
    label,
    value,
  });
  const provenance = {
    fetchedAt: FAKE_NOW.toISOString(),
    sourceLabel: "Made-up Finviz data",
    staleReason: null,
  };
  return Object.freeze({
    industries: async () => ({
      ...provenance,
      detail: {
        rows: ["Example Airlines", "Example Banks", "Example Software"].map(
          fakeFinvizIndustry
        ),
      },
      url: "https://finviz.com/groups?g=industry&v=120&o=name",
    }),
    list: ({ list }: FinvizListInput) => {
      const { kind, path } = FINVIZ_LISTS[list];
      return Promise.resolve({
        ...provenance,
        detail: {
          rows: ["ACME", "BETA", "GAMA", "DLTA", "EPSN"]
            .map(fakeFinvizRow)
            .map((row) =>
              kind === "quotes"
                ? row
                : {
                    ...row,
                    analystActions: [],
                    averageVolume: null,
                    change: null,
                    exchange: "",
                    price: null,
                    volume: null,
                  }
            ),
          total: 48,
        },
        list,
        url: `https://finviz.com${path}`,
      });
    },
    stock: async ({ symbol }: FinvizStockInput) => ({
      detail: {
        analystActions: [
          {
            action: "Upgrade",
            date: "Nov 02, 2026",
            firm: "Example Bank",
            rating: "Hold → Buy",
            target: "$40 → $50",
          },
        ],
        fields: [
          field("P/E", "18.20", "Price-to-Earnings (ttm)"),
          field("P/S", "1.40", "Price-to-Sales (ttm)"),
          field("Target Price", "50.00", "Analysts' mean target price"),
          field("EPS next Y", "3.60", "EPS estimate for next year"),
          field("EPS next Y", "12.50%", "EPS growth next year"),
          field("ROE", "21.00%", "Return on Equity (ttm)"),
          field("Short Float", "3.10%", "Short interest share"),
          field("RSI (14)", "54.00", "Relative Strength Index"),
          field("Perf YTD", "7.70%", "Performance (Year To Date)"),
          field("Price", "42.10", "Current stock price"),
        ],
        financials: { annual: series, quarterly: series },
        heldBy: ["SPY", "VTI"],
        holders: {
          funds: [{ name: "Example Index Fund", percent: 2.5 }],
          managers: [{ name: "Example Asset Management", percent: 9.1 }],
        },
        insiderTrades: [
          {
            cost: "41.00",
            date: "Oct 20 '26",
            filingUrl: "https://www.sec.gov/Archives/edgar/data/1/form4.xml",
            name: "DOE JANE",
            relationship: "Director",
            shares: "500",
            transaction: "Sale",
            value: "20,500",
          },
        ],
        name: `${symbol} Example Inc`,
        peers: ["AAPL", "MSFT"],
        tags: ["Industrials", "Example Industry", "USA", "NYSE"],
        unreadParts: [],
      },
      ...provenance,
      symbol,
      url: `https://finviz.com/stock?t=${symbol}`,
    }),
  });
};
