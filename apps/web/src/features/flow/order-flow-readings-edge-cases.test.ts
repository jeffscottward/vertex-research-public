import type { LiveDomReadings } from "@darkfactory/api";
import { describe, expect, it } from "vitest";
import {
  bookIndicatorsLine,
  buildLiveDomReadingCards,
} from "./order-flow-readings-view-model.ts";

const BAD_TEXT = /NaN|Infinity|∞|undefined|null/;
const FRAME = {
  capturedAt: "2026-12-27T15:00:00.000Z",
  minTick: 0.25,
  since: null,
  tapeCoveredSince: null,
  windowSeconds: 900,
};

const line = (
  overrides: Partial<Parameters<typeof bookIndicatorsLine>[0]> = {}
) =>
  bookIndicatorsLine({
    asks: [[5000.25, 5]],
    bids: [[5000, 10]],
    decimals: 2,
    minTick: 0.25,
    stale: false,
    ...overrides,
  });

const known = (value: number): LiveDomReadings => ({
  cancelToFill: { reason: "no_order_events", state: "no_data" },
  cvd: {
    unsigned: 0,
    bought: Math.max(value, 0),
    sold: Math.max(-value, 0),
    state: "known",
    value,
  },
  ofi: { state: "known", value },
  pressureGradient: {
    reachTicks: 10,
    state: "known",
    value: Math.max(-1, Math.min(1, value)),
  },
  vamp: { offsetTicks: 0, state: "known", value: 5000.125 },
});

describe("order flow reading text edge cases", () => {
  it("prints finite text for odd ticks, noisy prices and wide gaps", () => {
    expect(line()).toMatch(/5,?000\.17/);
    for (const text of [
      line({ asks: [[0.4, 1]], bids: [[0.1 + 0.2, 1]], minTick: 0.1 }),
      line({ asks: [[100.01, 1e9]], bids: [[100, 1]], minTick: 0.01 }),
      line({ asks: [[9000, 1]], bids: [[1, 1]] }),
    ]) {
      expect(text).not.toMatch(BAD_TEXT);
    }
  });

  it("names a state and its cause for unusable books", () => {
    for (const text of [
      line({ asks: [], bids: [] }),
      line({ asks: [] }),
      line({ asks: [[4999, 5]] }),
      line({ minTick: null }),
      line({ minTick: Number.NaN }),
      line({ stale: true }),
    ]) {
      expect(text).toMatch(/^No VAMP or pressure gradient: .+ \(.+\)$/);
      expect(text).not.toMatch(BAD_TEXT);
    }
  });

  it("keeps signs, true zeros and huge values readable on cards", () => {
    for (const value of [0, 1, -1, 1e15, -1e15]) {
      const cards = buildLiveDomReadingCards(known(value), FRAME, 500);
      expect(cards.map((card) => card.id).sort()).toEqual([
        "cancelToFill",
        "cvd",
        "ofi",
        "pressureGradient",
        "vamp",
      ]);
      for (const card of cards) {
        expect(`${card.value} ${card.detail}`).not.toMatch(BAD_TEXT);
        const unavailable = card.id === "cancelToFill";
        expect(card.state).toBe(unavailable ? "no_data" : "known");
        const signed = !(unavailable || card.id === "vamp");
        expect(card.sign).toBe(signed ? Math.sign(value) : 0);
        if (signed && value === 0) expect(card.value).toMatch(/^0(\.0+)?$/);
      }
    }
  });

  it("never shows a number as the value of an unknown card", () => {
    const stale = { reason: "book_stale", state: "no_value" } as const;
    const cards = buildLiveDomReadingCards(
      {
        cancelToFill: { reason: "no_order_events", state: "no_data" },
        cvd: { reason: "no_trades", state: "no_value" },
        ofi: { coveredSeconds: 0, reason: "ofi_collecting", state: "no_value" },
        pressureGradient: stale,
        vamp: stale,
      },
      FRAME,
      2000
    );
    for (const card of cards) {
      expect(card.state).not.toBe("known");
      expect(card.value).not.toMatch(/\d/);
      expect(card.detail).not.toBe("");
      expect(card.sign).toBe(0);
      expect(card.detail).not.toMatch(BAD_TEXT);
    }
  });
});
