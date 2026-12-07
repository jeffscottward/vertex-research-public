import { describe, expect, it } from "vitest";
import {
  countTapeSecondBubbles,
  TAPE_SECOND_BUBBLES_FAILURE_PREFIX,
  tapeSecondBubblesFailureNote,
} from "./flow-tape-second-bubbles.ts";
import type { SignedTrade } from "./flow-trade-signing.ts";

const trade = (
  t: number,
  price: number,
  size: number,
  side: SignedTrade["side"]
): SignedTrade => ({
  ask: price + 0.25,
  bid: price - 0.25,
  conditions: null,
  method: side === "unknown" ? "none" : "quote",
  price,
  side,
  size,
  t,
  venue: "CME",
});

describe("flow-tape-second-bubbles", () => {
  const since = Math.floor(Date.parse("2026-12-01T15:00:00.000Z") / 1000);
  const end = since + 120;

  it("aggregates buy, sell, and unknown contracts plus VWAP per second and omits uncovered quiet minutes", () => {
    const rows = countTapeSecondBubbles({
      contract: "  ESZ6  ",
      covered: [[since, since + 59]],
      end,
      signed: [
        trade(since + 5, 6000.0, 2, "buy"),
        trade(since + 5, 6000.5, 6, "buy"),
        trade(since + 5, 6000.25, 4, "sell"),
        trade(since + 10, 6001.0, 3, "unknown"),
        // Out of range / invalid prints are ignored cleanly
        trade(since - 1, 6000.0, 5, "buy"),
        trade(end, 6000.0, 5, "buy"),
        trade(Number.NaN, 6000.0, 5, "buy"),
        trade(since + 12, Number.NaN, 5, "buy"),
        trade(since + 12, 0, 5, "buy"),
        trade(since + 12, 6000.0, 0, "buy"),
        // Sub-0.5 fractional size that rounds to 0 contracts leaves vwapPrices[s] = 0
        trade(since + 20, 6002.0, 0.2, "buy"),
      ],
      since,
      symbol: "ES",
    });

    expect(rows).toHaveLength(1);
    const first = rows[0];
    expect(first?.contract).toBe("ESZ6");
    expect(first?.symbol).toBe("ES");
    expect(first?.minute).toEqual(new Date(since * 1000));
    expect(first?.covered).toBe("1".repeat(60));
    expect(first?.totalTrades).toBe(5);
    expect(first?.trades[5]).toBe(3);
    expect(first?.buyContracts[5]).toBe(8);
    expect(first?.sellContracts[5]).toBe(4);
    expect(first?.unknownContracts[5]).toBe(0);
    // VWAP = (6000*2 + 6000.5*6 + 6000.25*4) / 12 = 72004 / 12 = 6000.333333
    expect(first?.vwapPrices[5]).toBe(6000.333_333);
    expect(first?.trades[10]).toBe(1);
    expect(first?.unknownContracts[10]).toBe(3);
    expect(first?.vwapPrices[10]).toBe(6001);
    expect(first?.vwapPrices[20]).toBe(0);
    expect(first?.trades[0]).toBe(0);
    expect(first?.vwapPrices[0]).toBe(0);
  });

  it("falls back to symbol when contract is blank, truncates long contracts, and handles empty ranges", () => {
    const fallback = countTapeSecondBubbles({
      contract: "   ",
      covered: [[since, since + 5]],
      end: since + 60,
      signed: [],
      since,
      symbol: "NQ",
    });
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.contract).toBe("NQ");
    expect(fallback[0]?.covered).toBe(`${"1".repeat(6)}${"0".repeat(54)}`);
    expect(fallback[0]?.totalTrades).toBe(0);

    expect(
      countTapeSecondBubbles({
        contract: "X".repeat(30),
        covered: [],
        end: since,
        signed: [],
        since,
        symbol: "ES",
      })
    ).toEqual([]);
  });

  it("formats non-sensitive failure notes reusing tapeFailureNote", () => {
    const err = Object.assign(new Error("relation missing"), { code: "42P01" });
    expect(tapeSecondBubblesFailureNote(err)).toBe(
      `${TAPE_SECOND_BUBBLES_FAILURE_PREFIX} (Error 42P01)`
    );
  });
});
