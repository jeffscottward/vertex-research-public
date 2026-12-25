import { describe, expect, it } from "vitest";

import {
  isNonStock,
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

describe("isNonStock", () => {
  it("is true for warrants, units, rights, preferreds and notes", () => {
    for (const [symbol, name] of [
      ["ABC-WS", "ABC Corp"],
      ["ABC.W", "ABC Corp"],
      ["ABC-U", "ABC Corp"],
      ["ABC-R", "ABC Corp"],
      ["ABCDW", "ABCD Corp Warrant"],
      ["ABCDZ", "ABCD Corp Warrants expiring 2030"],
      ["ABCDU", "ABCD Acquisition Corp Units"],
      ["ABCDR", "ABCD Acquisition Corp Right"],
      ["ABCDP", "ABCD Corp Series A Preferred Stock"],
      ["ABCDL", "ABCD Corp 5.00% Notes due 2030"],
      ["ABCN", "ABC Inc. 5.25% Subordinated Notes"],
      ["ABCM", "ABC Inc. Senior Notes due 2029"],
      ["ABCB", "ABC LLC First Mortgage Bonds 4.875% Series"],
      ["ABCW", "ABC Corp. Warrant"],
      // Names from the Nasdaq screener of 2026-12-22.
      ["HOVNP", "Hovnanian Enterprises Inc Dep Shr Srs A Pfd"],
      ["FCNCP", "First Citizens BancShares Inc. Depositary Shares"],
      ["FRMEP", "First Merchants Corporation Depository Shares"],
      ["PSNYW", "Polestar Automotive Holding UK PLC Class C-1 ADS (ADW)"],
      ["CCZ", "Comcast Holdings ZONES"],
      ["SOMN", "Southern Company (The) 2025 Series A Corporate Units"],
      ["ZKPU", "Lafayette Digital Acquisition Corp. I Unit"],
      ["AIZN", "Assurant Inc. 5.25% Subordinated Notes due 2061"],
      ["ABCP", "ABC Inc. Series C Perpetual Preferred Stock"],
    ] as const)
      expect(isNonStock(symbol, name), symbol).toBe(true);
  });

  it("keeps common stocks, share classes and partnership units", () => {
    for (const [symbol, name] of [
      ["BRK-B", "Berkshire Hathaway Inc"],
      ["GOOGL", "Alphabet Inc. Class A Common Stock"],
      ["ABCDU", "ABCD United Common Stock"],
      ["ABCDR", "ABCD Resources Common Stock"],
      ["EPD", "Enterprise Products Partners L.P. Common Units"],
      ["ABCDE", "ABCDE Partners Common Units"],
      ["BNS", "Bank Nova Scotia Halifax Pfd 3 Ordinary Shares"],
      ["CRESY", "Cresud S.A.C.I.F. y A. American Depositary Shares"],
      [
        "BSBR",
        "Banco Santander Brasil SA American Depositary Shares each representing one unit",
      ],
      ["OBAI", "Our Bond Inc. Common Stock"],
      [
        "CIB",
        "Grupo Cibest S.A. American Depositary Shares each representing four Preferred Shares",
      ],
    ] as const)
      expect(isNonStock(symbol, name), symbol).toBe(false);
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
          row({ name: "Example Corp Warrant", symbol: "EXA/WS" }),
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
    expect(universe.universe).toBe(8);
    expect(universe.skipped).toBe(4);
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
