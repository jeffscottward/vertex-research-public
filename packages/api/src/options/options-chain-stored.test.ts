import type { OptionChainSnapshotReadResult } from "@darkfactory/db/server";
import { describe, expect, it } from "vitest";

import {
  OptionsChainOutputSchema,
  OptionsClosingQuotesSchema,
  OptionsStoredQuotesSchema,
} from "../contracts/options-chain.ts";
import type {
  OptionQuote,
  OptionsChainSnapshot,
  OptionsClosingQuote,
  OptionsStoredQuoteSnapshot,
} from "../server/options-chain-source.ts";
import { buildOptionsSpread } from "../server/options-spread.ts";
import { priceCrr } from "./binomial-tree.ts";
import { closingQuotesInfo, pastQuoteCount } from "./options-chain-closing.ts";
import {
  mergeOptionsChain,
  type OptionsChainReads,
} from "./options-chain-merge.ts";
import {
  chainModelPrices,
  pastModelPrices,
  withModelPrices,
} from "./options-chain-model.ts";
import {
  needsStoredQuotes,
  noStoredQuotes,
  olderStoredRuns,
  STORED_QUOTE_MAX_AGE_MS,
  storedIbkrQuotesFrom,
  storedQuotesFrom,
} from "./options-chain-stored.ts";
import { computeOptionsExpectedMove } from "./options-expected-move.ts";

// 14:00 New York time on a trading day, and that evening.
const SNAPSHOT_AT = new Date("2026-11-04T19:00:00.000Z");
const NOW = new Date("2026-11-05T01:30:00.000Z");
const EXPIRY = "2026-12-18";
const OFF = { message: "off in test", status: "off" } as const;
const REFUSED = {
  message:
    "Yahoo refuses requests from this server (HTTP 429); paused, retries later",
  status: "failed",
} as const;
const STRIKES = Array.from({ length: 17 }, (_, index) => 80 + 2.5 * index);

type StoredQuote =
  OptionChainSnapshotReadResult["expiries"][number]["quotes"][number];
const storedQuote = (overrides: Partial<StoredQuote> = {}): StoredQuote => ({
  ask: 1.4,
  bid: 1.3,
  iv: 0.3,
  last: 1.35,
  openInterest: 10,
  quoteSource: null,
  right: "call",
  source: "yahoo",
  strike: 100,
  volume: 1,
  ...overrides,
});
const stored = (
  quotes: readonly StoredQuote[] = [storedQuote()],
  overrides: Partial<OptionChainSnapshotReadResult> = {}
): OptionChainSnapshotReadResult => ({
  availableDays: ["2026-11-04"],
  availableSnapshots: [
    {
      expiries: ["2026-10-16", EXPIRY, "2027-12-17"],
      quoteCount: quotes.length,
      snapshotAt: SNAPSHOT_AT,
      source: "yahoo",
      spot: 100,
      tradingDay: "2026-11-04",
    },
  ],
  expiries: [
    {
      expiry: EXPIRY,
      quoteCount: quotes.length,
      quotes,
      source: "ibkr+yahoo",
      spot: 100,
    },
  ],
  snapshotAt: SNAPSHOT_AT,
  tradingDay: "2026-11-04",
  underlying: "DEMO",
  ...overrides,
});

const yahooRow = (overrides: Partial<OptionQuote> = {}): OptionQuote => ({
  ask: 0,
  bid: 0,
  change: null,
  contractSymbol: "DEMO261218C00100000",
  inTheMoney: false,
  iv: 0.3,
  last: 1.2,
  lastTradeAt: null,
  openInterest: 5,
  strike: 100,
  volume: 1,
  ...overrides,
});
const yahoo = (
  calls: readonly OptionQuote[],
  puts: readonly OptionQuote[] = []
): OptionsChainSnapshot => ({
  calls,
  currency: "USD",
  dividendYield: null,
  expiries: [EXPIRY],
  expiry: EXPIRY,
  puts,
  quoteTime: null,
  spot: 100,
  symbol: "DEMO",
});
// Quant Data gives the contracts, IV and the spot; Yahoo refuses.
const reads = (
  overrides: Partial<OptionsChainReads> = {},
  strikes: readonly number[] = [100]
) => ({
  ibkr: OFF,
  nasdaq: OFF,
  quantdata: {
    data: {
      expiries: [EXPIRY],
      flowFirstPageOnly: false,
      rows: strikes.flatMap((strike) =>
        (["call", "put"] as const).map((right) => ({
          delta: null,
          expiry: EXPIRY,
          flow: null,
          iv: 0.3,
          openInterest: null,
          right,
          strike,
        }))
      ),
      spot: 104,
      warning: null,
    },
    status: "ok",
  } as const,
  symbol: "DEMO",
  yahoo: REFUSED,
  ...overrides,
});
const snapshotOf = (
  quotes: OptionsStoredQuoteSnapshot["quotes"]
): OptionsStoredQuoteSnapshot => ({
  beforeYahoo: false,
  expiry: EXPIRY,
  quotes,
  snapshotAt: SNAPSHOT_AT,
  spot: 100,
});
const CALL = { ask: 1.4, bid: 1.3, right: "call", strike: 100 } as const;
const PUT = { ask: 1.5, bid: 1.4, right: "put", strike: 100 } as const;

describe("needsStoredQuotes", () => {
  it("is true unless Yahoo has an ask above zero for the expiry", () => {
    const ok = (data: OptionsChainSnapshot) =>
      reads({ yahoo: { data, status: "ok" } });
    expect(needsStoredQuotes(reads(), EXPIRY)).toBe(true);
    expect(needsStoredQuotes(ok(yahoo([])), EXPIRY)).toBe(true);
    // Outside market hours Yahoo can send 0 for bid and ask.
    expect(
      needsStoredQuotes(
        ok(yahoo([yahooRow()], [yahooRow({ ask: null })])),
        EXPIRY
      )
    ).toBe(true);
    const quoted = ok(yahoo([], [yahooRow({ ask: 0.01 })]));
    expect(needsStoredQuotes(quoted, EXPIRY)).toBe(false);
    expect(needsStoredQuotes(quoted, "2027-01-15")).toBe(true);
  });
});

describe("storedQuotesFrom", () => {
  it("keeps only usable quotes and says the time, age and source", () => {
    const read = storedQuotesFrom(
      stored([
        storedQuote({ bid: 0 }),
        storedQuote({ right: "put" }),
        storedQuote({ ask: null, strike: 101 }),
        storedQuote({ bid: null, strike: 102 }),
        storedQuote({ ask: 0, bid: 0, strike: 103 }),
        storedQuote({ ask: 1, bid: 2, strike: 104 }),
      ]),
      EXPIRY,
      NOW
    );
    expect(read.snapshot).toEqual({
      beforeYahoo: false,
      expiry: EXPIRY,
      quotes: [
        { ask: 1.4, bid: 0, right: "call", strike: 100 },
        { ask: 1.4, bid: 1.3, right: "put", strike: 100 },
      ],
      snapshotAt: SNAPSHOT_AT,
      spot: 100,
    });
    expect(OptionsStoredQuotesSchema.parse(read.info)).toEqual({
      message:
        "Yahoo Finance gave no bid and ask for this expiry. Stored ones are shown: chain snapshot of 2026-11-04 14:00 New York time, 6 h old, collected from ibkr+yahoo. They are not live quotes.",
      quoteCount: 2,
      snapshotAt: "2026-11-04T19:00:00.000Z",
      source: "ibkr+yahoo",
    });
  });

  it("gives the age in minutes, hours or days, and shows nothing older than five days", () => {
    const after = (ms: number) =>
      storedQuotesFrom(stored(), EXPIRY, new Date(SNAPSHOT_AT.getTime() + ms));
    const minute = 60_000;
    // A collector clock slightly ahead of this server.
    expect(after(-minute).info.message).toContain(" 0 min old");
    expect(after(119 * minute).info.message).toContain(" 119 min old");
    expect(after(120 * minute).info.message).toContain(" 2 h old");
    expect(after(47.9 * 60 * minute).info.message).toContain(" 47 h old");
    expect(after(48 * 60 * minute).info.message).toContain(" 2 days old");
    expect(after(STORED_QUOTE_MAX_AGE_MS).snapshot).not.toBeNull();
    expect(after(STORED_QUOTE_MAX_AGE_MS + 1)).toEqual({
      info: {
        message:
          "Yahoo Finance gave no bid and ask for this expiry. The newest stored ones are from 2026-11-04 14:00 New York time (5 days old): too old to show.",
        quoteCount: 0,
        snapshotAt: "2026-11-04T19:00:00.000Z",
        source: null,
      },
      snapshot: null,
    });
  });

  it("says which expiries are stored when this one is not", () => {
    const missing = stored([], { expiries: [], snapshotAt: null });
    expect(storedQuotesFrom(missing, "2026-11-06", NOW).info).toEqual({
      message:
        "Yahoo Finance gave no bid and ask for this expiry. No stored chain of it either: the newest one (2026-11-04 14:00 New York time) has 2026-12-18, 2027-12-17.",
      quoteCount: 0,
      snapshotAt: null,
      source: null,
    });
    const none =
      "Yahoo Finance gave no bid and ask for this expiry. No stored chain of DEMO with an open expiry either.";
    expect(
      storedQuotesFrom({ ...missing, availableSnapshots: [] }, EXPIRY, NOW).info
        .message
    ).toBe(none);
    expect(
      storedQuotesFrom(missing, EXPIRY, new Date("2028-01-03T15:00:00Z")).info
        .message
    ).toBe(none);
  });

  it("says when the stored chain has no usable quote, within the message limit", () => {
    expect(
      storedQuotesFrom(stored([storedQuote({ ask: 0 })]), EXPIRY, NOW)
    ).toMatchObject({
      info: {
        message:
          "Yahoo Finance gave no bid and ask for this expiry. The stored chain of 2026-11-04 14:00 New York time has none either.",
        quoteCount: 0,
      },
      snapshot: null,
    });
    // The most expiries one snapshot can hold.
    const expiries = Array.from(
      { length: 20 },
      (_, index) => `2027-01-${String(index + 1).padStart(2, "0")}`
    );
    const run = stored().availableSnapshots.map((item) => ({
      ...item,
      expiries,
    }));
    const { info } = storedQuotesFrom(
      stored([], { availableSnapshots: run, expiries: [], snapshotAt: null }),
      EXPIRY,
      NOW
    );
    expect(OptionsStoredQuotesSchema.parse(info).message).toContain(
      "2027-01-20"
    );
    expect(noStoredQuotes("Reason.").snapshot).toBeNull();
  });
});

describe("olderStoredRuns", () => {
  it("gives up to three older runs of the expiry within five days, newest first", () => {
    const [run] = stored().availableSnapshots;
    const hoursBefore = (hours: number) =>
      new Date(SNAPSHOT_AT.getTime() - hours * 3_600_000);
    const runs = [0, 2, 24, 26, 48].map((hours) => ({
      ...(run as NonNullable<typeof run>),
      ...(hours === 2 ? { expiries: ["2027-12-17"] } : {}),
      snapshotAt: hoursBefore(hours),
    }));
    const read = stored([], { availableSnapshots: runs });
    expect(olderStoredRuns(read, EXPIRY, NOW)).toEqual(
      [24, 26, 48].map(hoursBefore)
    );
    const many = [...runs, { ...runs[4], snapshotAt: hoursBefore(50) }];
    expect(
      olderStoredRuns(
        stored([], { availableSnapshots: many as typeof runs }),
        EXPIRY,
        NOW
      )
    ).toHaveLength(3);
    // 4 days and 19 hours later only the first two are young enough.
    expect(
      olderStoredRuns(read, EXPIRY, new Date(NOW.getTime() + 87 * 3_600_000))
    ).toEqual([24, 26].map(hoursBefore));
    expect(olderStoredRuns({ ...read, snapshotAt: null }, EXPIRY, NOW)).toEqual(
      []
    );
  });
});

describe("storedIbkrQuotesFrom", () => {
  const SESSION = new Date("2026-11-04T14:30:00.000Z");

  it("gives the IBKR quotes of the last session only, with their time and age", () => {
    const quotes = [
      storedQuote({ quoteSource: "ibkr", source: "mixed" }),
      storedQuote({ ask: 0, quoteSource: "ibkr", strike: 105 }),
      storedQuote({ quoteSource: "yahoo", strike: 110 }),
      // Stored before the provider of bid and ask was kept.
      storedQuote({ source: "ibkr", strike: 115 }),
    ];
    const read = storedIbkrQuotesFrom(stored(quotes), EXPIRY, NOW, SESSION);
    expect(read?.snapshot).toEqual({
      ...snapshotOf([CALL]),
      beforeYahoo: true,
    });
    expect(OptionsStoredQuotesSchema.parse(read?.info)).toEqual({
      message:
        "The US option market is closed. Stored IBKR quotes are shown before Yahoo's: chain snapshot of 2026-11-04 14:00 New York time, 6 h old. They are not live quotes.",
      quoteCount: 1,
      snapshotAt: "2026-11-04T19:00:00.000Z",
      source: "ibkr",
    });
    const next = new Date("2026-11-05T14:30:00.000Z");
    expect(storedIbkrQuotesFrom(stored(quotes), EXPIRY, NOW, next)).toBeNull();
    expect(
      storedIbkrQuotesFrom(stored(quotes.slice(2)), EXPIRY, NOW, SESSION)
    ).toBeNull();
    expect(
      storedIbkrQuotesFrom(stored(quotes), "2026-11-06", NOW, SESSION)
    ).toBeNull();
    expect(
      storedIbkrQuotesFrom(
        stored([], { expiries: [], snapshotAt: null }),
        EXPIRY,
        NOW,
        SESSION
      )
    ).toBeNull();
  });
});

describe("mergeOptionsChain with closing quotes", () => {
  const DAY = "2026-11-04";
  const closing = (
    quotes: readonly OptionsClosingQuote[]
  ): NonNullable<OptionsChainReads["closing"]> => ({
    quotes,
    sessionDate: DAY,
  });
  const closed = (overrides: Partial<OptionsChainReads> = {}) =>
    mergeOptionsChain(
      {
        ...reads({
          ibkr: { message: "asked only in the session", status: "off" },
        }),
        ...overrides,
      },
      EXPIRY,
      NOW
    );

  it("puts them before stored and Yahoo quotes, tagged", () => {
    const quoted = { ask: 2.4, bid: 2.2 };
    const chain = closed({
      closing: closing([
        { ask: 1.9, bid: 1.8, right: "call", strike: 100 },
        // Only IBKR lists this strike.
        { ask: 1, bid: 0.9, right: "call", strike: 120 },
      ]),
      stored: { ...snapshotOf([CALL]), beforeYahoo: true },
      yahoo: {
        data: yahoo([yahooRow(quoted), yahooRow({ ...quoted, strike: 110 })]),
        status: "ok",
      },
    });
    expect(OptionsChainOutputSchema.parse(chain)).toEqual(chain);
    expect(
      chain.rows.map(({ call }) => [call?.bid, call?.ask, call?.sources.quote])
    ).toEqual([
      [1.8, 1.9, "closing"],
      [2.2, 2.4, "yahoo"],
      [0.9, 1, "closing"],
    ]);
    expect(chain.notes[0]).toContain("IBKR closing quotes for 2");
    expect(chain.sources[1]).toEqual({
      message: `Closing quotes of the ${DAY} session, not live`,
      source: "ibkr",
      status: "used",
    });
    expect(pastQuoteCount(chain, "closing")).toBe(2);
  });

  it("lists every contract that IBKR has when Yahoo refuses and Quant Data has few", () => {
    // 2026-12-29 before the open: AAPL had 10 Quant Data contracts and 120 IBKR rows with an ask.
    const strikes = Array.from({ length: 60 }, (_, index) => 75 + index);
    const quotes = strikes.flatMap((strike) =>
      (["call", "put"] as const).map((right) => ({
        ask: 2,
        bid: 1.9,
        right,
        strike,
      }))
    );
    const chain = closed({ closing: closing(quotes) });
    expect(OptionsChainOutputSchema.parse(chain)).toEqual(chain);
    expect(chain.rows.map(({ strike }) => strike)).toEqual(strikes);
    for (const { call, put } of chain.rows)
      for (const contract of [call, put])
        expect(contract).toMatchObject({
          ask: 2,
          bid: 1.9,
          sources: { quote: "closing" },
        });
    expect(chain.rows[0]?.call?.contractSymbol).toBe("DEMO261218C00075000");
  });

  it("lists the contracts that IBKR names without a quote, and its expiries", () => {
    // The same morning: KO had 72 rows, each one timed out.
    const chain = closed({
      closing: {
        ...closing([]),
        expiries: [EXPIRY, "2027-01-15"],
        listed: [
          { right: "call", strike: 100 },
          { right: "put", strike: 105 },
        ],
      },
    });
    expect(
      chain.rows.map(({ call, put, strike }) => [
        strike,
        call?.sources.quote,
        put?.sources.quote,
      ])
    ).toEqual([
      [100, null, null],
      // Only the put is known.
      [105, undefined, null],
    ]);
    expect(chain.expiries.map(({ date }) => date)).toEqual([
      EXPIRY,
      "2027-01-15",
    ]);
    expect(chain.expiriesSources).toEqual(["quantdata", "ibkr"]);
    expect(chain.sources[1]).toEqual({
      message:
        "Listed contracts only: no closing or off-hours quotes from IBKR",
      source: "ibkr",
      status: "used",
    });
  });

  it("puts them before a live quote that is still in the cache just after the close", () => {
    const live = { ask: 1.8, bid: 1.7, right: "call", strike: 100 } as const;
    const chain = closed({
      closing: closing([{ ...live, ask: 1.9, bid: 1.8 }]),
      ibkr: {
        data: {
          asOf: "2026-11-04T20:59:50Z",
          expiries: [EXPIRY],
          expiry: EXPIRY,
          quotes: [live],
          spot: 104,
          warning: null,
        },
        status: "ok",
      },
    });
    expect(chain.rows[0]?.call).toMatchObject({
      bid: 1.8,
      sources: { quote: "closing" },
    });
  });

  it("shows no older bid for a contract that had none at the close", () => {
    const chain = closed({
      closing: closing([{ ask: 0.05, bid: null, right: "call", strike: 100 }]),
      stored: { ...snapshotOf([CALL]), beforeYahoo: true },
    });
    expect(chain.rows[0]?.call).toMatchObject({
      ask: 0.05,
      bid: null,
      // Today's delta does not fit a past price.
      greeks: { lambda: null },
      sources: { quote: "closing" },
    });
  });

  it("tags quotes from outside the session as such, never as closing quotes", () => {
    const quotes = [
      { ask: 1.9, bid: 1.8, right: "call", strike: 100 } as const,
    ];
    const offHoursAt = "2026-11-05T14:00:00Z";
    const chain = closed({
      closing: { ...closing(quotes), offHoursAt },
      stored: { ...snapshotOf([CALL]), beforeYahoo: true },
    });
    const call = chain.rows.find(({ strike }) => strike === 100)?.call;
    expect(call).toMatchObject({
      ask: 1.9,
      bid: 1.8,
      sources: { quote: "offHours" },
    });
    expect(call?.greeks?.lambda ?? null).toBeNull();
    expect(chain.sources[1]).toEqual({
      message:
        "Quotes from outside the regular stock session, not closing quotes",
      source: "ibkr",
      status: "used",
    });
    expect(chain.notes[0]).toContain("IBKR off-hours quotes for 1");
    const info = closingQuotesInfo(
      DAY,
      {
        data: { complete: false, expiry: EXPIRY, offHoursAt, quotes },
        status: "ok",
      },
      chain
    );
    expect(info).toMatchObject({ pending: false, quoteCount: 1 });
    expect(info.message).toContain(
      "1 contracts show the bid and ask that IBKR gave at 2026-11-05 09:00 New York time, outside the regular stock session. They are not closing quotes."
    );
  });

  it("keeps the IBKR status of the live read when no closing quote is shown", () => {
    expect(closed({ closing: closing([]) }).sources[1]).toEqual({
      message: "asked only in the session",
      source: "ibkr",
      status: "off",
    });
  });
});

describe("closingQuotesInfo", () => {
  const chain = mergeOptionsChain(
    {
      ...reads(),
      closing: {
        quotes: [{ ask: 1.9, bid: 1.8, right: "call", strike: 100 }],
        sessionDate: "2026-11-04",
      },
    },
    EXPIRY,
    NOW
  );
  const none = mergeOptionsChain(reads(), EXPIRY, NOW);
  const data = { complete: true, expiry: EXPIRY, quotes: [] };

  it.each([
    [null, none, true, 0, "are loading"],
    [{ status: "busy" }, none, true, 0, "are loading"],
    [
      { message: "IBKR request failed", status: "failed" },
      none,
      false,
      0,
      "did not arrive: IBKR request failed.",
    ],
    [{ data, status: "ok" }, none, false, 0, "sent no closing quotes"],
    [
      { data, status: "ok" },
      chain,
      false,
      1,
      "1 contracts show IBKR's closing bid and ask of the 2026-11-04 session. They are not live quotes.",
    ],
  ] as const)(
    "says what the read %j gave",
    (read, shown, pending, quoteCount, text) => {
      const info = closingQuotesInfo("2026-11-04", read, shown);
      expect(OptionsClosingQuotesSchema.parse(info)).toEqual(info);
      expect(info).toMatchObject({
        pending,
        quoteCount,
        sessionDate: "2026-11-04",
      });
      expect(info.message).toContain("The US regular session is over.");
      expect(info.message).toContain(text);
    }
  );
});

describe("mergeOptionsChain with stored quotes", () => {
  it("puts stored IBKR quotes before Yahoo's, and Yahoo fills the rest", () => {
    const quoted = { ask: 2.4, bid: 2.2 };
    const input = reads({
      yahoo: {
        data: yahoo([yahooRow(quoted), yahooRow({ ...quoted, strike: 110 })]),
        status: "ok",
      },
    });
    const calls = (beforeYahoo: boolean) =>
      mergeOptionsChain(
        { ...input, stored: { ...snapshotOf([CALL]), beforeYahoo } },
        EXPIRY,
        NOW
      ).rows.map(({ call }) => [call?.bid, call?.sources.quote]);
    expect(calls(true)).toEqual([
      [1.3, "stored"],
      [2.2, "yahoo"],
    ]);
    expect(calls(false)).toEqual([
      [2.2, "yahoo"],
      [2.2, "yahoo"],
    ]);
  });

  it("adds the stored contracts beside IBKR's, but not beside Yahoo's full list", () => {
    const strikes = (overrides: Partial<OptionsChainReads>) =>
      mergeOptionsChain(
        {
          ...reads(),
          stored: snapshotOf([CALL, { ...CALL, strike: 110 }]),
          ...overrides,
        },
        EXPIRY,
        NOW
      ).rows.map(({ call, strike }) => [strike, call?.sources.quote]);
    expect(strikes({})).toEqual([
      [100, "stored"],
      [110, "stored"],
    ]);
    // IBKR answers for the strikes nearest the price only.
    expect(
      strikes({
        closing: {
          quotes: [{ ...CALL, strike: 105 }],
          sessionDate: "2026-11-04",
        },
      })
    ).toEqual([
      [100, "stored"],
      [105, "closing"],
      [110, "stored"],
    ]);
    expect(
      strikes({ yahoo: { data: yahoo([yahooRow()]), status: "ok" } })
    ).toEqual([[100, "stored"]]);
  });

  it("fills missing bid and ask of listed contracts, tags them and keeps lambda empty", () => {
    const chain = mergeOptionsChain(
      {
        ...reads({
          yahoo: {
            data: yahoo([yahooRow({ iv: null, last: null })]),
            status: "ok",
          },
        }),
        stored: snapshotOf([CALL, { ...CALL, strike: 110 }]),
      },
      EXPIRY,
      NOW
    );
    expect(OptionsChainOutputSchema.parse(chain)).toEqual(chain);
    const atm = chain.rows.find((row) => row.strike === 100);
    expect(atm?.call).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      greeks: { lambda: null },
      sources: { iv: "quantdata", quote: "stored" },
    });
    expect(atm?.put).toMatchObject({
      ask: null,
      bid: null,
      sources: { quote: null },
    });
    // A strike that only the stored chain has is not added.
    expect(chain.rows.map((row) => row.strike)).toEqual([100]);
    expect(chain.notes[0]).toContain(
      "Bid and ask: stored snapshot for 1 (of 2 contracts)."
    );
  });

  it("prefers IBKR, then a Yahoo pair with an ask, over a stored pair", () => {
    const live = { ask: 2.2, bid: 2.1, right: "put", strike: 100 } as const;
    const chain = mergeOptionsChain(
      {
        ...reads({
          ibkr: {
            data: {
              asOf: "2026-11-05T01:29:58Z",
              expiries: [EXPIRY],
              expiry: EXPIRY,
              quotes: [live],
              spot: 104,
              warning: null,
            },
            status: "ok",
          },
          yahoo: {
            data: yahoo([
              yahooRow(),
              yahooRow({ ask: 0.9, strike: 105 }),
              yahooRow({ strike: 110 }),
            ]),
            status: "ok",
          },
        }),
        stored: snapshotOf([CALL, PUT, { ...CALL, strike: 105 }]),
      },
      EXPIRY,
      NOW
    );
    const quote = (strike: number, right: "call" | "put") => {
      const contract = chain.rows.find((row) => row.strike === strike)?.[right];
      return [contract?.bid, contract?.ask, contract?.sources.quote];
    };
    // Yahoo's 0 and 0 gives way; without a stored quote it stays.
    expect(quote(100, "call")).toEqual([1.3, 1.4, "stored"]);
    expect(quote(100, "put")).toEqual([2.1, 2.2, "ibkr"]);
    expect(quote(105, "call")).toEqual([0, 0.9, "yahoo"]);
    expect(quote(110, "call")).toEqual([0, 0, "yahoo"]);
  });

  it("ignores a stored chain of another expiry", () => {
    const chain = mergeOptionsChain(
      { ...reads(), stored: { ...snapshotOf([CALL]), expiry: "2027-12-17" } },
      EXPIRY,
      NOW
    );
    expect(chain.rows[0]?.call?.sources.quote).toBeNull();
  });
});

describe.each(["closing", "offHours", "stored"] as const)(
  "readers that need a current price, with %s quotes",
  (source) => {
    // The past strike 104 is nearer the spot (104) than the only one with an IV (100).
    const past = snapshotOf([
      CALL,
      PUT,
      { ...CALL, strike: 104 },
      { ...PUT, strike: 104 },
    ]);
    const chain = mergeOptionsChain(
      {
        ...reads(),
        ...(source === "stored"
          ? { stored: past }
          : {
              closing: {
                offHoursAt:
                  source === "offHours" ? "2026-11-05T14:00:00Z" : undefined,
                quotes: past.quotes,
                sessionDate: "2026-11-04",
              },
            }),
      },
      EXPIRY,
      NOW
    );

    it("expected move uses IV, never a past straddle", () => {
      expect(pastQuoteCount(chain, source)).toBe(4);
      const { band } = computeOptionsExpectedMove(chain, NOW);
      expect(band).toMatchObject({
        atmStrike: 100,
        basis: "atm_iv_model",
        straddlePrice: null,
      });
      const without = mergeOptionsChain(reads(), EXPIRY, NOW);
      expect(band).toEqual(computeOptionsExpectedMove(without, NOW).band);
    });

    it("the spread is not priced from past quotes", () => {
      const spread = buildOptionsSpread(
        chain,
        {
          expiry: EXPIRY,
          longStrike: 100,
          right: "call",
          shortStrike: 105,
          symbol: "DEMO",
        },
        { readFailure: "no closes in test" }
      );
      expect(spread).toMatchObject({
        quotes: null,
        quotesUnavailable: `Only ${source === "offHours" ? "an off-hours" : `a ${source}`} bid and ask for the 100 call`,
      });
    });
  }
);

describe("stored model prices", () => {
  it("uses the spot and time of the snapshot, so a later move is not a gap", () => {
    // American prices at 30 % volatility and a spot of 100, 44 days before expiry.
    const quotes = STRIKES.flatMap((strike) => {
      const tree = priceCrr(100, strike, 44 / 365, 0.04, 0, 0.3, 200);
      return (["call", "put"] as const).map((right) => {
        const mid = right === "call" ? tree.americanCall : tree.americanPut;
        return { ask: mid + 0.01, bid: mid - 0.01, right, strike };
      });
    });
    const snapshot = snapshotOf(quotes);
    // The spot shown with the chain is 104.
    const chain = mergeOptionsChain(
      { ...reads({}, STRIKES), stored: snapshot },
      EXPIRY,
      NOW
    );
    const live = chainModelPrices(chain, null, NOW);
    expect(live).toEqual({ delayed: new Map(), live: new Map() });
    const priced = withModelPrices(chain, live, {
      stored: pastModelPrices(chain, snapshot),
    });
    const gaps = priced.rows.flatMap(({ call, put }) =>
      [call, put].flatMap((item) => (item?.model ? [item.model.gap ?? 9] : []))
    );
    expect(gaps).toHaveLength(2 * (STRIKES.length - 2));
    for (const gap of gaps) expect(Math.abs(gap)).toBeLessThan(0.05);
    expect(withModelPrices(chain, live)).toEqual(chain);
  });
});
