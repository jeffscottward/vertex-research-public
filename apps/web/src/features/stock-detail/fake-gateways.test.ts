import {
  FinvizIndustriesOutputSchema,
  FinvizListOutputSchema,
  FinvizStockOutputSchema,
  MarketBarsOutputSchema,
  OptionsChainExpiriesOutputSchema,
  OptionsChainOutputSchema,
  OptionsExpectedMoveOutputSchema,
} from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  createFakeFinvizGateway,
  createFakeMarketDataGateway,
  createFakeOptionsChainGateway,
  FAKE_NOW,
  fakeSpot,
} from "./fake-gateways.ts";

describe("fake Finviz gateway", () => {
  it("returns contract-valid made-up data", async () => {
    const output = await createFakeFinvizGateway().stock({ symbol: "ACME" });
    expect(FinvizStockOutputSchema.parse(output)).toEqual(output);
    for (const id of ["upgrades", "channel_up"] as const) {
      const list = await createFakeFinvizGateway().list({ list: id });
      expect(FinvizListOutputSchema.parse(list)).toEqual(list);
    }
    const industries = await createFakeFinvizGateway().industries();
    expect(FinvizIndustriesOutputSchema.parse(industries)).toEqual(industries);
  });
});

describe("fake options chain gateway", () => {
  const gateway = createFakeOptionsChainGateway();

  it("returns contract-valid, deterministic dummy chains", async () => {
    const listed = OptionsChainExpiriesOutputSchema.parse(
      await gateway.expiries({ symbol: "nvda" })
    );
    expect(listed.symbol).toBe("NVDA");
    expect(listed.spot).toBe(fakeSpot("NVDA"));
    expect(listed.expiries[0]).toEqual({ date: "2026-11-06", dte: 2 });
    expect(listed.expiries.map((item) => item.date)).toContain("2026-12-18");
    const nearest = OptionsChainOutputSchema.parse(
      await gateway.chain({ symbol: "NVDA" })
    );
    expect(nearest.expiry).toBe("2026-11-06");
    expect(nearest.rows).toHaveLength(41);
    expect(nearest.notes[0]).toContain("DUMMY DATA");
    // The merged shape: source statuses, and IBKR quotes and Quant Data flow near the spot.
    expect(nearest).toMatchObject({
      expiriesSources: ["quantdata", "ibkr", "yahoo"],
      // A Quant Data spot has no quote time, as on the server.
      quoteTime: null,
      spotSource: "quantdata",
    });
    expect(listed.quoteTime).toBeNull();
    // Quant Data first, then IBKR, then Yahoo, then Nasdaq OI fallback.
    expect(nearest.sources.map((item) => [item.source, item.status])).toEqual([
      ["quantdata", "used"],
      ["ibkr", "used"],
      ["yahoo", "used"],
      ["nasdaq", "off"],
    ]);
    expect(listed.sources).toEqual(nearest.sources);
    expect(nearest.rows[20]?.call).toMatchObject({
      sources: {
        delta: "model",
        iv: "yahoo",
        openInterest: "quantdata",
        quote: "ibkr",
      },
    });
    expect(nearest.rows[20]?.put?.flow?.trades).toBeGreaterThan(0);
    expect(nearest.rows[0]?.call).toMatchObject({
      flow: null,
      sources: { openInterest: "yahoo", quote: "yahoo" },
    });
    expect(
      nearest.rows.filter((row) => (row.call?.flow ?? null) !== null)
    ).toHaveLength(13);
    const again = await gateway.chain({ symbol: "NVDA" });
    expect(again).toEqual(nearest);
    const later = await gateway.chain({ expiry: "2026-12-18", symbol: "NVDA" });
    expect(later.dte).toBe(44);
    expect(later.rows[20]?.call?.greeks?.delta).toBeGreaterThan(0.4);
  });

  it("shows an evening without Yahoo quotes for the symbol STORED", async () => {
    const nearest = OptionsChainOutputSchema.parse(
      await gateway.chain({ symbol: "STORED" })
    );
    expect(nearest.storedQuotes?.quoteCount).toBe(0);
    expect(nearest.rows[20]?.call).toMatchObject({
      ask: null,
      sources: { quote: null },
    });
    expect(nearest.rows[20]?.call).not.toHaveProperty("model");
    const monthly = OptionsChainOutputSchema.parse(
      await gateway.chain({ expiry: "2026-12-18", symbol: "STORED" })
    );
    expect(monthly.storedQuotes?.quoteCount).toBe(82);
    expect(monthly.rows[20]?.put).toMatchObject({
      model: { price: expect.any(Number) },
      sources: { quote: "stored" },
    });
  });

  it("gives closing quotes for the symbol CLOSED once they are asked for", async () => {
    const input = { expiry: "2026-12-18", symbol: "CLOSED" } as const;
    const first = OptionsChainOutputSchema.parse(
      await gateway.chain({ ...input, quoteFallback: "stored" })
    );
    expect(first.closingQuotes).toMatchObject({ pending: true, quoteCount: 0 });
    expect(first.rows[20]?.call?.sources.quote).toBe("stored");
    const closed = OptionsChainOutputSchema.parse(
      await gateway.chain({ ...input, quoteFallback: "closing" })
    );
    expect(closed.closingQuotes).toMatchObject({
      pending: false,
      quoteCount: 26,
      sessionDate: "2026-11-03",
    });
    expect(closed.rows[20]?.call).toMatchObject({
      bid: expect.any(Number),
      sources: { quote: "closing" },
    });
    expect(closed.rows[0]?.call?.sources.quote).toBe("stored");
    const nearest = await gateway.chain({
      quoteFallback: "closing",
      symbol: "CLOSED",
    });
    expect(
      nearest.rows.some(
        ({ call }) =>
          call?.sources.quote === "closing" &&
          call.bid === null &&
          call.ask !== null
      )
    ).toBe(true);
  });

  it("uses small strike steps for cheap symbols and fails on request", async () => {
    const cheap = createFakeOptionsChainGateway({
      now: new Date("2026-11-06T12:00:00Z"),
    });
    for (const symbol of ["A", "AB", "ABC", "ABCD", "ZZ"]) {
      const chain = await cheap.chain({ symbol });
      const [first, second] = chain.rows;
      expect((second?.strike ?? 0) - (first?.strike ?? 0)).toBeGreaterThan(0);
    }
    await expect(gateway.chain({ symbol: "FAIL" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    await expect(gateway.expiries({ symbol: "noopt" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      gateway.chain({ expiry: "2030-01-01", symbol: "NVDA" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const custom = createFakeOptionsChainGateway({
      now: FAKE_NOW,
      spotFor: () => 580,
    });
    const em = OptionsExpectedMoveOutputSchema.parse(
      await custom.expectedMove({ symbol: "SPY" })
    );
    expect(em.spot).toBe(580);
    expect(em.band).not.toBeNull();
    expect(em.band?.atmStrike).toBe(580);
  });
});

describe("fake market data gateway", () => {
  it("returns contract-valid dummy bars ending at the fake spot", async () => {
    const gateway = createFakeMarketDataGateway();
    const daily = MarketBarsOutputSchema.parse(
      await gateway.bars({ symbol: "spy" })
    );
    expect(daily.bars).toHaveLength(252);
    expect(daily.bars.at(-1)?.c).toBe(fakeSpot("SPY"));
    expect(daily.request).toMatchObject({ barSize: "1 day", duration: "1 Y" });
    expect(daily.fetchedAt).toBe(FAKE_NOW.toISOString());
    const intraday = await gateway.bars({
      barSize: "5 mins",
      duration: "1 W",
      symbol: "SPY",
      useRTH: false,
      whatToShow: "MIDPOINT",
    });
    expect(intraday.bars).toHaveLength(390);
    expect(intraday.request).toMatchObject({
      useRTH: false,
      whatToShow: "MIDPOINT",
    });
    await expect(gateway.bars({ symbol: "FAIL" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
  });
});
