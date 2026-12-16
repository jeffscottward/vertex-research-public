import { describe, expect, it } from "vitest";

import {
  DAY_TRADING_API_ERRORS,
  DAY_TRADING_RESEARCH_NOTE,
  DAY_TRADING_SYMBOLS,
  DAY_TRADING_VERSION,
  DAY_TRADING_WINDOWS,
  DayTradingSnapshotInputSchema,
  dayTradingContract,
} from "./day-trading.ts";

describe("dayTradingContract", () => {
  it("exposes GET /day-trading/snapshot with minimal auth and validation errors", () => {
    const meta = dayTradingContract.snapshot["~orpc"];
    expect(meta.route).toMatchObject({
      method: "GET",
      operationId: "dayTrading.snapshot",
      path: "/day-trading/snapshot",
    });
    expect(Object.keys(meta.errorMap).sort()).toEqual([
      "BAD_REQUEST",
      "FORBIDDEN",
      "UNAUTHORIZED",
    ]);
    expect(DAY_TRADING_API_ERRORS.FORBIDDEN.status).toBe(403);
    expect(DAY_TRADING_VERSION).toBe("day-trading-snapshot.v1");
    expect(DAY_TRADING_SYMBOLS).toEqual(["SPY", "ES", "QQQ", "NQ"]);
    expect(DAY_TRADING_WINDOWS).toEqual([15, 60, 240, 390]);
    expect(DAY_TRADING_RESEARCH_NOTE).toContain("defined-risk options only");
  });

  it("applies defaults and coerces query-string minutes within [15, 390]", () => {
    expect(DayTradingSnapshotInputSchema.parse({})).toEqual({
      minutes: 60,
      symbol: "SPY",
    });
    expect(
      DayTradingSnapshotInputSchema.parse({ minutes: "240", symbol: "NQ" })
    ).toEqual({
      minutes: 240,
      symbol: "NQ",
    });
  });

  it("rejects out-of-range minutes, invalid symbols, and unknown keys", () => {
    expect(() =>
      DayTradingSnapshotInputSchema.parse({ minutes: 14, symbol: "SPY" })
    ).toThrow();
    expect(() =>
      DayTradingSnapshotInputSchema.parse({ minutes: 391, symbol: "SPY" })
    ).toThrow();
    expect(() =>
      DayTradingSnapshotInputSchema.parse({ symbol: "AAPL" })
    ).toThrow();
    expect(() =>
      DayTradingSnapshotInputSchema.parse({ extra: true, symbol: "SPY" })
    ).toThrow();
  });
});
