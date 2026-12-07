import { describe, expect, it } from "vitest";

import {
  LseCsvParseError,
  ohlcvBarsToColumns,
  parseLseOhlcvCsv,
  parseLseTabularCsv,
  parseLseTimestampMs,
} from "./lse-data-csv.ts";

describe("lse-data-csv", () => {
  it("parses RFC 4180 CSV with BOM, CRLF, quoted commas, escaped quotes, embedded newlines, booleans, numbers, nulls, and long cells", () => {
    const longText = "x".repeat(1200);
    const csv = [
      "\uFEFFsymbol,name,active,inactive,price,note,huge",
      `AAPL,"Apple, ""Inc""\nCupertino",true,false,210.5,,${longText}`,
      "",
    ].join("\r\n");

    const parsed = parseLseTabularCsv(csv, 10);
    expect(parsed.truncated).toBe(false);
    expect(parsed.columns).toEqual([
      "symbol",
      "name",
      "active",
      "inactive",
      "price",
      "note",
      "huge",
    ]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toEqual({
      active: true,
      huge: "x".repeat(1024),
      inactive: false,
      name: 'Apple, "Inc"\nCupertino',
      note: null,
      price: 210.5,
      symbol: "AAPL",
    });
  });

  it("handles header-only CSV, trailing blank lines, and enforces row truncation and early stop", () => {
    const headerOnly = parseLseTabularCsv("a,b\n\n", 10);
    expect(headerOnly).toEqual({
      columns: ["a", "b"],
      rows: [],
      truncated: false,
    });

    const many = "a,b\n1,2\n3,4\n5,6\n7,8\n9,10\n11,12\n";
    const truncated = parseLseTabularCsv(many, 2);
    expect(truncated.truncated).toBe(true);
    expect(truncated.rows).toEqual([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
  });

  it("handles huge numeric overflow cells as strings without crashing", () => {
    const parsed = parseLseTabularCsv("val\n1e500", 5);
    expect(parsed.rows).toEqual([{ val: "1e500" }]);
  });

  it("rejects empty CSV, unclosed quotes, empty/duplicate/too-many headers, and ragged rows", () => {
    expect(() => parseLseTabularCsv("   ", 10)).toThrow(LseCsvParseError);
    expect(() => parseLseTabularCsv('a,b\n"unclosed,2', 10)).toThrow(
      /unclosed quoted/u
    );
    expect(() => parseLseTabularCsv("a,\n1,2", 10)).toThrow(/1-64 characters/u);
    expect(() => parseLseTabularCsv(`${"a".repeat(65)}\n1`, 10)).toThrow(
      /1-64 characters/u
    );
    expect(() => parseLseTabularCsv("__proto__,b\n1,2", 10)).toThrow(
      /forbidden property/u
    );
    expect(() => parseLseTabularCsv("a,a\n1,2", 10)).toThrow(/duplicate/u);
    expect(() => parseLseTabularCsv("a,b\n1", 10)).toThrow(/expected 2/u);

    const tooManyCols = Array.from({ length: 65 }, (_, i) => `c${i}`).join(",");
    expect(() => parseLseTabularCsv(`${tooManyCols}\n`, 10)).toThrow(
      /maximum 64/u
    );
  });

  it("normalizes date-only, space UTC, ISO, epoch seconds, and epoch ms timestamps", () => {
    expect(parseLseTimestampMs("2026-10-01")).toBe(Date.UTC(2026, 9, 1));
    expect(parseLseTimestampMs("2026-10-01 14:30:00")).toBe(
      Date.UTC(2026, 9, 1, 14, 30, 0)
    );
    expect(parseLseTimestampMs("2026-10-01T14:30:00Z")).toBe(
      Date.UTC(2026, 9, 1, 14, 30, 0)
    );
    expect(parseLseTimestampMs("1700000000")).toBe(1_700_000_000_000);
    expect(() => parseLseTimestampMs("1e25")).toThrow(/safe range/u);
    expect(parseLseTimestampMs("1700000000000")).toBe(1_700_000_000_000);

    expect(() => parseLseTimestampMs("")).toThrow(/Missing OHLCV timestamp/u);
    expect(() => parseLseTimestampMs("1e500")).toThrow(/Non-finite/u);
    expect(() => parseLseTimestampMs("not-a-date")).toThrow(/Invalid OHLCV/u);
  });

  it("parses valid OHLCV bars (with and without volume) and converts to BarColumns", () => {
    const csv = [
      "Date,Open,High,Low,Close,Volume",
      "2026-10-01,100,105,99,104,1000",
      "2026-10-02,104,108,103,107,",
      "2026-10-03,107,109,106,108,500",
    ].join("\n");

    const parsed = parseLseOhlcvCsv(csv, 2);
    expect(parsed.truncated).toBe(true);
    expect(parsed.bars).toHaveLength(2);
    expect(parsed.bars[1]?.volume).toBe(0);

    const noVol = parseLseOhlcvCsv(
      "timestamp,o,h,l,c\n2026-10-01,10,12,9,11\n2026-10-02,11,13,10,12",
      10
    );
    expect(noVol.truncated).toBe(false);
    expect(noVol.bars[0]?.volume).toBe(0);

    const cols = ohlcvBarsToColumns(noVol.bars);
    expect(cols.c.length).toBe(2);
    expect(cols.o[0]).toBe(10);
    expect(cols.c[1]).toBe(12);
    expect(cols.v?.[0]).toBe(0);
  });

  it("rejects malformed OHLCV schemas, non-ascending timestamps, non-positive prices, negative volumes, and inconsistent high/low", () => {
    expect(() => parseLseOhlcvCsv("date,close\n2026-10-01,100", 10)).toThrow(
      /missing required/u
    );
    expect(() =>
      parseLseOhlcvCsv(
        "date,open,high,low,close\n2026-10-02,10,12,9,11\n2026-10-01,10,12,9,11",
        10
      )
    ).toThrow(/strictly ascending/u);
    expect(() =>
      parseLseOhlcvCsv("date,open,high,low,close\n2026-10-01,0,12,9,11", 10)
    ).toThrow(/strictly positive/u);
    expect(() =>
      parseLseOhlcvCsv(
        "date,open,high,low,close,volume\n2026-10-01,10,12,9,11,-1",
        10
      )
    ).toThrow(/non-negative/u);
    expect(() =>
      parseLseOhlcvCsv("date,open,high,low,close\n2026-10-01,10,10.5,9,11", 10)
    ).toThrow(/inconsistent/u);
    expect(() =>
      parseLseOhlcvCsv("date,open,high,low,close\n2026-10-01,abc,12,9,11", 10)
    ).toThrow(/Invalid OHLCV open/u);
    expect(() =>
      parseLseOhlcvCsv("date,open,high,low,close\n2026-10-01,1e500,12,9,11", 10)
    ).toThrow(/Non-finite OHLCV open/u);
  });

  it("treats PostgreSQL COPY \\N sentinels as null in tabular CSV and zero volume in OHLCV", () => {
    const tabular = parseLseTabularCsv(
      "symbol,rsi,note\nAAPL,\\N,warmup\nMSFT,55.2,\\N\n",
      10
    );
    expect(tabular.rows).toEqual([
      { note: "warmup", rsi: null, symbol: "AAPL" },
      { note: null, rsi: 55.2, symbol: "MSFT" },
    ]);

    const ohlcv = parseLseOhlcvCsv(
      "time,open,high,low,close,volume\n2026-10-01 04:02:00,1.08,1.09,1.07,1.085,\\N\n",
      10
    );
    expect(ohlcv.bars).toEqual([
      {
        close: 1.085,
        high: 1.09,
        low: 1.07,
        open: 1.08,
        timestampMs: Date.parse("2026-10-01T04:02:00Z"),
        volume: 0,
      },
    ]);
  });
});
