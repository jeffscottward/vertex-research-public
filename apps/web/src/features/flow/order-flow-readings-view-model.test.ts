import type { LiveDomReadings } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  bookIndicatorsLine,
  buildLiveDomReadingCards,
  type OrderFlowReadingCard,
} from "./order-flow-readings-view-model.ts";

const KNOWN: LiveDomReadings = {
  cancelToFill: { reason: "no_order_events", state: "no_data" },
  cvd: { bought: 1998, sold: 841, state: "known", unsigned: 0, value: 1157 },
  ofi: { state: "known", value: -34 },
  pressureGradient: { reachTicks: 5, state: "known", value: 0.134 },
  vamp: { offsetTicks: 0.0667, state: "known", value: 6012.391_667 },
};
const FRAME = {
  capturedAt: "2026-12-27T15:00:00.000Z",
  minTick: 0.25,
  since: null,
  tapeCoveredSince: null,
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
        state: "no_data",
        value: "No order data",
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

  it("names the start of a trade feed that began inside the window", () => {
    const cvd = { reason: "volume_feed_start", state: "no_value" } as const;
    const detail = (tapeCoveredSince: string | null) =>
      cardsOf({ cvd }, { ...FRAME, tapeCoveredSince }).get("cvd");
    expect(detail("2026-12-27T14:50:00.000Z")).toMatchObject({
      detail: "Trade feed complete only since 09:50:00 ET, inside this window",
      state: "no_value",
      value: "Incomplete",
    });
    expect(detail(null)?.detail).toBe(
      "Trade feed may have started inside this window"
    );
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

  it("names the state and its cause, never a number", () => {
    const cards = cardsOf({
      cvd: { reason: "volume_prices", state: "no_value" },
      ofi: { coveredSeconds: 4.7, reason: "ofi_collecting", state: "no_value" },
      pressureGradient: { reason: "book_one_sided", state: "no_value" },
      vamp: { reason: "book_stale", state: "no_value" },
    });
    const text = (id: OrderFlowReadingCard["id"]) => [
      cards.get(id)?.value,
      cards.get(id)?.detail,
    ];
    expect(text("cvd")).toEqual([
      "Incomplete",
      "Limit of 200 traded prices reached: total can be incomplete",
    ]);
    expect(text("ofi")).toEqual(["Collecting", "4 of 10 s measured"]);
    expect(text("pressureGradient")).toEqual([
      "One-sided book",
      "Only bids or only asks arrived",
    ]);
    expect(text("vamp")).toEqual([
      "Old book",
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
      "At this snapshot: VAMP 100.018 (0.003 above mid) · pressure gradient +0.60 (more bids near the price, best prices only)"
    );
  });

  it("says at mid and below mid with the price difference", () => {
    expect(bookIndicatorsLine({ ...book, asks: [[100.02, 40]] })).toContain(
      "VAMP 100.015 (at mid)"
    );
    expect(bookIndicatorsLine({ ...book, asks: [[100.02, 160]] })).toContain(
      "VAMP 100.012 (0.003 below mid)"
    );
  });

  it("counts steps between the shown prices, not IBKR's smallest increment", () => {
    // A stock quoted in cents whose IBKR minTick is 0.0001.
    const cents = {
      asks: [
        [25.02, 10],
        [25.03, 20],
        [25.05, 40],
      ],
      bids: [
        [25.01, 40],
        [25, 60],
      ],
      decimals: 4,
      stale: false,
    } as const;
    const line = bookIndicatorsLine({
      ...cents,
      minTick: 0.0001,
      step: "shown_prices",
    });
    expect(line).toBe(bookIndicatorsLine({ ...cents, minTick: 0.01 }));
    // (40 + 60 / 2 - 10 - 20 / 2) / (40 + 30 + 10 + 10)
    expect(line).toContain(
      "pressure gradient +0.56 (more bids near the price, 2 × 0.01 each side)"
    );
  });

  it("names the state for a stale cache or an unreadable book", () => {
    const noValue = (state: string) => `No VAMP or pressure gradient: ${state}`;
    expect(bookIndicatorsLine({ ...book, stale: true })).toBe(
      noValue("stale snapshot (the cache holds an old snapshot)")
    );
    expect(bookIndicatorsLine({ ...book, bids: [] })).toBe(
      noValue("one-sided book (only bids or only asks arrived)")
    );
    expect(bookIndicatorsLine({ ...book, minTick: null })).toBe(
      noValue("no tick size (the feed sent no tick size)")
    );
  });
});
