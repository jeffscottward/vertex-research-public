import { afterEach, describe, expect, it } from "vitest";

import {
  clearOrderQuotesForTesting,
  lastOrderQuote,
  rememberOrderQuotes,
} from "./server/order-quote-book.ts";

const AT = new Date("2026-12-22T15:00:00.000Z");
const before = (seconds: number) => new Date(AT.getTime() - seconds * 1000);
const quote = (strike: number, bid: number, quoteAt: Date) => ({
  ask: bid + 0.1,
  bid,
  expiry: "2027-01-15",
  quoteAt,
  right: "put" as const,
  source: "ibkr-chain" as const,
  strike,
  symbol: "BRK B",
});
const bidOf = (strike: number) =>
  lastOrderQuote(
    { expiry: "20270115", right: "P", strike, symbol: "BRK.B" },
    AT
  )?.bid ?? null;

afterEach(clearOrderQuotesForTesting);

describe("order quote book", () => {
  it("finds a contract in every written form and keeps the newest quote", () => {
    rememberOrderQuotes([quote(400, 1, before(20))]);
    rememberOrderQuotes([quote(400, 2, before(10))]);
    rememberOrderQuotes([quote(400, 3, before(15))]);
    rememberOrderQuotes([quote(400, 4, new Date(Number.NaN))]);
    expect(bidOf(400)).toBe(2);
    expect(bidOf(405)).toBeNull();
  });

  it("drops the contracts that were read longest ago above 5,000", () => {
    rememberOrderQuotes([quote(1, 1, before(30)), quote(2, 2, before(30))]);
    // Read again: strike 1 is now newer than strike 2.
    rememberOrderQuotes([quote(1, 1, before(20))]);
    rememberOrderQuotes(
      Array.from({ length: 4999 }, (_, index) =>
        quote(index + 10, 5, before(10))
      )
    );
    expect(bidOf(1)).toBe(1);
    expect(bidOf(2)).toBeNull();
    expect(bidOf(5008)).toBe(5);
  });
});
