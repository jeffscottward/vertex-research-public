import type { LiveDomReadings } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  bookIndicatorsLine,
  buildLiveDomReadingCards,
  type OrderFlowReadingCard,
} from "./order-flow-readings-view-model.ts";

const KNOWN: LiveDomReadings = {
  cancelToFill: { reason: "no_order_events", state: "unavailable" },
  cvd: { bought: 1998, sold: 841, state: "known", unsigned: 0, value: 1157 },
  ofi: { state: "known", value: -34 },
  pressureGradient: { reachTicks: 5, state: "known", value: 0.134 },
  vamp: { offsetTicks: 0.0667, state: "known", value: 6012.391_667 },
};
const FRAME = {
  capturedAt: "2026-12-27T15:00:00.000Z",
  minTick: 0.25,
  since: null,
  windowSeconds: 900,
};
const RESET_SECONDS = Date.parse(FRAME.capturedAt) / 1000;

const cardsOf = (
  over: Partial<LiveDomReadings> = {},
  frame: Parameters<typeof buildLiveDomReadingCards>[1] = FRAME,
  cadence: Parameters<typeof buildLiveDomReadingCards>[2] = 500
) =>
  new Map(
    buildLiveDomReadingCards({ ...KNOWN, ...over }, frame, cadence).map(
      (card) => [card.id, card] as const
    )
  );

describe("buildLiveDomReadingCards", () => {
  it("writes the five cards in a fixed order", () => {
    expect(buildLiveDomReadingCards(KNOWN, FRAME, 500)).toEqual([
      {
        detail: "15m window: 1,998 bought, 841 sold",
        id: "cvd",
        label: "CVD",
        sign: 1,
        state: "known",
        value: "+1,157",
      },
      {
        detail: "0.07 ticks above mid",
        id: "vamp",
        label: "VAMP",
        sign: 0,
        state: "known",
        value: "6012.392",
      },
      {
        detail: "Net size change at the best prices, sampled every 500 ms",
        id: "ofi",
        label: "OFI (10 s)",
        sign: -1,
        state: "known",
        value: "-34",
      },
      {
        detail: "More bids near the price, 5 ticks each side",
        id: "pressureGradient",
        label: "Pressure gradient",
        sign: 1,
        state: "known",
        value: "+0.13",
      },
      {
        detail:
          "Needs order-by-order data. This feed sends only totals per price.",
        id: "cancelToFill",
        label: "Cancel-to-fill",
        sign: 0,
        state: "unavailable",
        value: "Unavailable",
      },
    ]);
  });

  it("names the reset, the cadence, and the other side of each reading", () => {
    const cards = cardsOf(
      {
        cvd: { bought: 5, sold: 2, state: "known", unsigned: 40, value: 3 },
        pressureGradient: { reachTicks: 1, state: "known", value: -0.5 },
        vamp: { offsetTicks: -0.5, state: "known", value: 6012.25 },
      },
      { ...FRAME, since: RESET_SECONDS - 900 },
      2000
    );
    expect(cards.get("cvd")?.detail).toBe(
      "Since reset: 5 bought, 2 sold, 40 without a side"
    );
    expect(cards.get("ofi")?.detail).toContain("sampled every 2 s");
    expect(cards.get("vamp")?.detail).toBe("0.50 ticks below mid");
    expect(cards.get("pressureGradient")).toMatchObject({
      detail: "More asks near the price, 1 tick each side",
      sign: -1,
      value: "-0.50",
    });
  });

  it("names the window again when the reset is older than the window", () => {
    const cards = cardsOf({}, { ...FRAME, since: RESET_SECONDS - 901 });
    expect(cards.get("cvd")?.detail).toBe("15m window: 1,998 bought, 841 sold");
  });

  it("shows a measured zero as 0, without a sign or a minus", () => {
    const cards = cardsOf({
      cvd: { bought: 0, sold: 0, state: "known", unsigned: 0, value: 0 },
      ofi: { state: "known", value: 0 },
      pressureGradient: { reachTicks: 5, state: "known", value: -0.004 },
      vamp: { offsetTicks: -0.001, state: "known", value: 6012.375 },
    });
    expect(cards.get("cvd")).toMatchObject({ sign: 0, value: "0" });
    expect(cards.get("ofi")).toMatchObject({ sign: 0, value: "0" });
    expect(cards.get("vamp")?.detail).toBe("at mid");
    expect(cards.get("pressureGradient")).toMatchObject({
      detail: "Balanced, 5 ticks each side",
      sign: 0,
      value: "0.00",
    });
  });

  it("writes Unknown and the reason, never a number", () => {
    const cards = cardsOf({
      cvd: { reason: "volume_prices", state: "unknown" },
      ofi: { coveredSeconds: 4.7, reason: "ofi_collecting", state: "unknown" },
      pressureGradient: { reason: "book_one_sided", state: "unknown" },
      vamp: { reason: "book_stale", state: "unknown" },
    });
    const text = (id: OrderFlowReadingCard["id"]) => [
      cards.get(id)?.value,
      cards.get(id)?.detail,
    ];
    expect(text("cvd")).toEqual([
      "Unknown",
      "Limit of 200 traded prices reached: total can be incomplete",
    ]);
    expect(text("ofi")).toEqual(["Unknown", "Collecting: 4 of 10 s"]);
    expect(text("pressureGradient")).toEqual(["Unknown", "Book is one-sided"]);
    expect(text("vamp")).toEqual([
      "Unknown",
      "No book update for more than 10 s",
    ]);
  });
});

describe("bookIndicatorsLine", () => {
  const book = {
    asks: [[100.02, 10]] as const,
    bids: [[100.01, 40]] as const,
    decimals: 3,
    minTick: 0.01,
    stale: false,
  };

  it("writes both readings of one snapshot", () => {
    expect(bookIndicatorsLine(book)).toBe(
      "At this snapshot: VAMP 100.018 (0.30 ticks above mid) · pressure gradient +0.60 (more bids near the price, 1 tick each side)"
    );
  });

  it("writes Unknown with the reason for a stale cache or an unreadable book", () => {
    const unknown = (reason: string) =>
      `VAMP and pressure gradient: Unknown (${reason})`;
    expect(bookIndicatorsLine({ ...book, stale: true })).toBe(
      unknown("Cached snapshot is stale")
    );
    expect(bookIndicatorsLine({ ...book, bids: [] })).toBe(
      unknown("Book is one-sided")
    );
    expect(bookIndicatorsLine({ ...book, minTick: null })).toBe(
      unknown("Tick size is missing")
    );
  });
});
