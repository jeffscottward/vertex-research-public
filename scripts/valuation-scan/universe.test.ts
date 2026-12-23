import { describe, expect, it } from "vitest";

import {
  normaliseSymbol,
  parseAmount,
  parseNasdaqScreener,
  SYMBOL_PATTERN,
} from "./universe.ts";

const row = (overrides: Record<string, unknown>) => ({
  country: "United States",
  industry: "Metal Fabrications",
  lastsale: "$5.10",
  marketCap: "30000000.00",
  name: "Example Industries Common Stock",
  sector: "Industrials",
  symbol: "EXA",
  ...overrides,
});

describe("normaliseSymbol", () => {
  it("writes class shares with a dash, trimmed and in upper case", () => {
    expect(normaliseSymbol(" brk/b ")).toBe("BRK-B");
    expect(SYMBOL_PATTERN.test("BRK-B")).toBe(true);
    expect(SYMBOL_PATTERN.test("BF.B")).toBe(true);
    expect(SYMBOL_PATTERN.test("ABR^D")).toBe(false);
  });
});

describe("parseAmount", () => {
  it("reads dollar text and treats empty, NA and zero as unknown", () => {
    expect(parseAmount("$12.34")).toBe(12.34);
    expect(parseAmount("$1,234.5")).toBe(1234.5);
    expect(parseAmount("123456789.00")).toBe(123_456_789);
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("NA")).toBeNull();
    expect(parseAmount("0.00")).toBeNull();
    expect(parseAmount("-3")).toBeNull();
    expect(parseAmount(null)).toBeNull();
    expect(parseAmount(undefined)).toBeNull();
  });
});

describe("parseNasdaqScreener", () => {
  it("keeps one row per valid symbol with parsed price, market cap and text", () => {
    const universe = parseNasdaqScreener({
      data: {
        headers: { symbol: "Symbol" },
        rows: [
          row({}),
          row({ symbol: "BRK/B" }),
          row({ symbol: "ABR^D" }),
          row({ symbol: "TOOLONG" }),
          row({ lastsale: "$9.00", symbol: "exa" }),
          row({
            industry: null,
            lastsale: "NA",
            marketCap: "",
            name: "   ",
            sector: "x".repeat(90),
            symbol: "NONM",
          }),
          row({
            industry: "",
            marketCap: null,
            sector: undefined,
            symbol: "Q",
          }),
        ],
      },
    });
    expect(universe.universe).toBe(7);
    expect(universe.skipped).toBe(3);
    expect(universe.stocks).toEqual([
      {
        industry: "Metal Fabrications",
        marketCap: 30_000_000,
        name: "Example Industries Common Stock",
        price: 5.1,
        sector: "Industrials",
        symbol: "EXA",
      },
      expect.objectContaining({ symbol: "BRK-B" }),
      {
        industry: null,
        marketCap: null,
        name: "NONM",
        price: null,
        sector: "x".repeat(80),
        symbol: "NONM",
      },
      expect.objectContaining({
        industry: null,
        marketCap: null,
        sector: null,
        symbol: "Q",
      }),
    ]);
  });

  it("fails with the changed path when the shape changes", () => {
    expect(() =>
      parseNasdaqScreener({ data: { rows: [{ symbol: "EXA" }] } })
    ).toThrow(
      /^Nasdaq screener response changed shape \(data\.rows\.0\.lastsale: /u
    );
    expect(() => parseNasdaqScreener(null)).toThrow(
      /changed shape \(\(root\): /u
    );
  });
});
