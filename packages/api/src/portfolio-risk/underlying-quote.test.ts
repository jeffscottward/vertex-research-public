import { describe, expect, it } from "vitest";

import {
  isCurrentAt,
  nextDividend,
  underlyingQuoteFromYahoo,
  underlyingQuoteUrl,
} from "./underlying-quote.ts";

const seconds = (iso: string): number => Date.parse(iso) / 1000;

const chart = (
  quotedAt: string,
  dividends?: Record<string, { amount: number; date: number }>
) => ({
  chart: {
    result: [
      {
        ...(dividends === undefined ? {} : { events: { dividends } }),
        meta: {
          regularMarketPrice: 101.5,
          regularMarketTime: seconds(quotedAt),
        },
      },
    ],
  },
});

// Tuesday 2026-12-22; New York is UTC-5.
const OPEN = new Date("2026-12-22T15:00:00Z");

describe("underlyingQuoteUrl", () => {
  it("writes share classes the way Yahoo does", () => {
    expect(underlyingQuoteUrl("BRK B")).toContain("/chart/BRK-B?");
    expect(underlyingQuoteUrl("BRK.B")).toContain("/chart/BRK-B?");
    expect(underlyingQuoteUrl("SPY")).toContain("events=div");
  });
});

describe("underlyingQuoteFromYahoo", () => {
  it("reads the price and the dividends, oldest first, one per date", () => {
    const quote = underlyingQuoteFromYahoo(
      chart("2026-12-22T14:55:00Z", {
        a: { amount: 0.5, date: seconds("2026-06-19T13:30:00Z") },
        b: { amount: 0.6, date: seconds("2026-09-18T13:30:00Z") },
        c: { amount: 0.1, date: seconds("2026-09-18T13:30:00Z") },
      }),
      OPEN
    );
    expect(quote?.price).toBe(101.5);
    expect(quote?.dividends.map((row) => row.exDate)).toEqual([
      "2026-06-19",
      "2026-09-18",
    ]);
    expect(quote?.dividends[1]?.amount).toBeCloseTo(0.7, 9);
  });

  it("gives an empty list for a name that pays no dividend", () => {
    expect(
      underlyingQuoteFromYahoo(chart("2026-12-22T14:59:00Z"), OPEN)
    ).toEqual({ dividends: [], price: 101.5 });
  });

  it("refuses a quote that is not current", () => {
    expect(
      underlyingQuoteFromYahoo(chart("2026-12-22T14:54:59Z"), OPEN)
    ).toBeNull();
  });

  it("refuses a document that is not a chart or has no price", () => {
    expect(underlyingQuoteFromYahoo({}, OPEN)).toBeNull();
    expect(
      underlyingQuoteFromYahoo({ chart: { result: [] } }, OPEN)
    ).toBeNull();
    expect(
      underlyingQuoteFromYahoo({ chart: { result: [{ meta: {} }] } }, OPEN)
    ).toBeNull();
  });
});

describe("isCurrentAt", () => {
  const current = (at: string, now: string) =>
    isCurrentAt(new Date(at), new Date(now));

  it("allows five minutes during the session and one minute of clock error", () => {
    expect(current("2026-12-22T14:55:00Z", "2026-12-22T15:00:00Z")).toBe(true);
    expect(current("2026-12-22T14:54:59Z", "2026-12-22T15:00:00Z")).toBe(false);
    expect(current("2026-12-22T15:01:00Z", "2026-12-22T15:00:00Z")).toBe(true);
    expect(current("2026-12-22T15:01:01Z", "2026-12-22T15:00:00Z")).toBe(false);
    expect(current("not a time", "2026-12-22T15:00:00Z")).toBe(false);
  });

  it("needs the last close outside the session", () => {
    // Before the open, after the close, and on a Saturday.
    expect(current("2026-12-21T20:30:00Z", "2026-12-22T14:29:00Z")).toBe(true);
    expect(current("2026-12-21T20:29:00Z", "2026-12-22T14:29:00Z")).toBe(false);
    expect(current("2026-12-22T21:00:00Z", "2026-12-23T01:00:00Z")).toBe(true);
    expect(current("2026-12-22T15:00:00Z", "2026-12-22T22:00:00Z")).toBe(false);
    expect(current("2026-12-21T21:00:00Z", "2026-12-23T01:00:00Z")).toBe(false);
    expect(current("2026-12-18T21:00:00Z", "2026-12-19T17:00:00Z")).toBe(true);
    expect(current("2026-12-19T16:00:00Z", "2026-12-19T17:00:00Z")).toBe(true);
    // The early close of 24 December is at 13:00 New York.
    expect(current("2026-12-24T18:00:00Z", "2026-12-24T18:30:00Z")).toBe(true);
    expect(current("2026-12-24T17:29:00Z", "2026-12-24T18:30:00Z")).toBe(false);
  });
});

describe("nextDividend", () => {
  const paid = (...rows: readonly (readonly [string, number])[]) =>
    rows.map(([exDate, amount]) => ({ amount, exDate }));

  it("takes the shortest gap, seven days early, and the largest recent amount", () => {
    expect(
      nextDividend(
        paid(
          ["2025-09-19", 0.9],
          ["2025-12-19", 0.7],
          ["2026-03-20", 0.8],
          ["2026-06-18", 0.6],
          ["2026-09-18", 0.6]
        ),
        "2026-11-02"
      )
    ).toEqual({
      // 90 days after 18 September is 17 December.
      earliestExDate: "2026-12-10",
      kind: "expected",
      largestAmount: 0.9,
      usualAmount: 0.8,
    });
  });

  // Yahoo history up to December 2026; `real` is the ex-date that followed.
  it.each([
    {
      history: paid(
        ["2025-03-14", 0.51],
        ["2025-06-13", 0.51],
        ["2025-09-15", 0.51],
        ["2025-12-01", 0.51],
        ["2026-03-13", 0.53],
        ["2026-06-15", 0.53],
        ["2026-09-15", 0.53]
      ),
      name: "KO, quarterly with one short gap",
      real: "2026-12-01",
      today: "2026-11-30",
    },
    {
      history: paid(
        ["2024-08-16", 0.513],
        ["2025-03-31", 1.099],
        ["2025-08-18", 0.584],
        ["2026-03-30", 1.275]
      ),
      name: "NVO, uneven half years",
      real: "2026-08-17",
      today: "2026-08-14",
    },
    {
      history: paid(
        ["2025-12-01", 0.325],
        ["2025-12-18", 0.326],
        ["2026-10-01", 0.312],
        ["2026-11-02", 0.343],
        ["2026-12-01", 0.325]
      ),
      name: "a monthly fund with an early December dividend",
      real: "2026-12-18",
      today: "2026-12-17",
    },
  ])("is not late for $name", ({ history, real, today }) => {
    const next = nextDividend(history, today);
    expect(next.kind).toBe("expected");
    expect(next.kind === "expected" && next.earliestExDate <= real).toBe(true);
  });

  it("keeps an unusual dividend apart from the usual amount", () => {
    expect(
      nextDividend(
        paid(
          ["2026-05-01", 1.3],
          ["2026-07-31", 1.47],
          ["2026-10-30", 1.47],
          ["2026-11-24", 30]
        ),
        "2026-12-22"
      )
    ).toMatchObject({
      earliestExDate: "2026-12-22",
      largestAmount: 30,
      usualAmount: 1.47,
    });
  });

  it("gives no estimate ten days after the longest gap", () => {
    // 91 days after 18 September is 18 December.
    const quarterly = paid(["2026-06-19", 0.5], ["2026-09-18", 0.5]);
    expect(nextDividend(quarterly, "2026-12-28")).toMatchObject({
      earliestExDate: "2026-12-28",
      kind: "expected",
    });
    expect(nextDividend(quarterly, "2026-12-29")).toEqual({
      kind: "no-estimate",
    });
  });

  it("separates no dividend from one dividend", () => {
    expect(nextDividend([], "2026-12-22")).toEqual({ kind: "none" });
    expect(nextDividend(paid(["2026-09-18", 1]), "2026-12-22")).toEqual({
      kind: "no-estimate",
    });
  });
});
