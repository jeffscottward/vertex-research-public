import type { OpenbbShortsOutput } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import type { AnchoredVwapSummary } from "../../features/charts/anchored-vwap.ts";
import {
  ANCHOR_MODE_OPTIONS,
  buildAnchoredVwapView,
  FINRA_DISCLOSURE,
} from "./anchored-vwap-view-model.ts";

const baseSummary = (
  overrides: Partial<AnchoredVwapSummary> = {}
): AnchoredVwapSummary => ({
  anchorDate: "2026-01-02",
  anchorIndex: 0,
  avwap: 100.25,
  close: 102.5,
  distancePct: 2.24,
  line: [100.25],
  partialYear: false,
  position: "above",
  reclaimed: false,
  status: "ok",
  ...overrides,
});

const shortsOutput = (
  rows: OpenbbShortsOutput["shortInterest"]
): OpenbbShortsOutput => ({
  from: "2025-11-01",
  ftd: [],
  otcWeekly: [],
  shortInterest: rows,
  shortVolume: [],
  symbol: "BYND",
});

describe("buildAnchoredVwapView", () => {
  it("formats reclaimed, above, below, and at-AVWAP states with FINRA short interest", () => {
    expect(ANCHOR_MODE_OPTIONS.map((o) => o.value)).toEqual([
      "ytd",
      "swingLow",
      "swingHigh",
      "custom",
    ]);

    const reclaimed = buildAnchoredVwapView({
      mode: "ytd",
      priceDigits: 2,
      shortsState: {
        data: shortsOutput([
          {
            avgDailyVolume: 2_000_000,
            daysToCover: 4.1,
            previousShortInterest: 10_000_000,
            settlementDate: "2026-01-15",
            shortInterest: 12_340_000,
            symbol: "BYND",
          },
          {
            avgDailyVolume: 2_500_000,
            daysToCover: 5.25,
            previousShortInterest: 12_340_000,
            settlementDate: "2026-02-15",
            shortInterest: 14_500_000,
            symbol: "BYND",
          },
        ]),
        type: "ready",
      },
      summary: baseSummary({ partialYear: true, reclaimed: true }),
      symbol: "BYND",
    });
    expect(reclaimed.badgeText).toBe("Reclaimed AVWAP");
    expect(reclaimed.badgeTone).toBe("success");
    expect(reclaimed.avwapText).toBe("$100.25");
    expect(reclaimed.distanceText).toBe("+2.24%");
    expect(reclaimed.anchorLabel).toBe("YTD (2026-01-02)");
    expect(reclaimed.overlayNote).toBeNull();
    expect(reclaimed.partialYearNote).toContain("partial YTD");
    expect(reclaimed.finraText).toBe(
      "FINRA short interest: 14.50M shs (5.25d DTC) · 2026-02-15"
    );
    expect(reclaimed.finraDisclosure).toBe(FINRA_DISCLOSURE);

    const above = buildAnchoredVwapView({
      mode: "swingLow",
      priceDigits: 2,
      shortsState: {
        data: shortsOutput([
          {
            avgDailyVolume: null,
            daysToCover: null,
            previousShortInterest: null,
            settlementDate: "2026-02-15",
            shortInterest: 12_500,
            symbol: "AAA",
          },
        ]),
        type: "ready",
      },
      summary: baseSummary({ anchorDate: null, position: "above" }),
      symbol: "AAA",
    });
    expect(above.badgeText).toBe("Above AVWAP");
    expect(above.badgeTone).toBe("info");
    expect(above.anchorLabel).toBe("Swing Low");
    expect(above.overlayNote).toContain("YTD AVWAP");
    expect(above.finraText).toContain("12.5K shs (DTC not reported)");

    const below = buildAnchoredVwapView({
      mode: "swingHigh",
      priceDigits: 2,
      shortsState: {
        data: shortsOutput([
          {
            avgDailyVolume: null,
            daysToCover: 1.5,
            previousShortInterest: null,
            settlementDate: "2026-02-15",
            shortInterest: 500,
            symbol: "AAA",
          },
        ]),
        type: "ready",
      },
      summary: baseSummary({ distancePct: -1.5, position: "below" }),
      symbol: "AAA",
    });
    expect(below.badgeText).toBe("Below AVWAP");
    expect(below.badgeTone).toBe("warning");
    expect(below.distanceText).toBe("-1.50%");
    expect(below.finraText).toContain("500 shs (1.50d DTC)");

    const atVwap = buildAnchoredVwapView({
      mode: "custom",
      priceDigits: 2,
      shortsState: { data: shortsOutput([]), type: "ready" },
      summary: baseSummary({ distancePct: null, position: "at" }),
      symbol: "AAA",
    });
    expect(atVwap.badgeText).toBe("At AVWAP");
    expect(atVwap.distanceText).toBe("Not computed");
    expect(atVwap.finraText).toBe(
      "No FINRA short-interest record stored for AAA"
    );
    expect(atVwap.finraDisclosure).toBeNull();
  });

  it("handles non-equity, loading, error, no_bars, anchor_not_in_range, and no_volume states", () => {
    const nonEq = buildAnchoredVwapView({
      mode: "ytd",
      priceDigits: 2,
      shortsState: { type: "non-equity" },
      summary: baseSummary({ status: "no_bars" }),
      symbol: "ES",
    });
    expect(nonEq.badgeText).toBe("No bars loaded");
    expect(nonEq.finraText).toBe(
      "FINRA short interest: not applicable (non-equity)"
    );

    const outOfRange = buildAnchoredVwapView({
      mode: "custom",
      priceDigits: 2,
      shortsState: { type: "loading" },
      summary: baseSummary({ status: "anchor_not_in_range" }),
      symbol: "SPY",
    });
    expect(outOfRange.badgeText).toBe("Anchor outside loaded bars");
    expect(outOfRange.badgeTone).toBe("warning");
    expect(outOfRange.finraText).toBe("Loading FINRA short interest…");

    const noVol = buildAnchoredVwapView({
      mode: "ytd",
      priceDigits: 2,
      shortsState: { message: "gateway timeout", type: "error" },
      summary: baseSummary({ avwap: null, status: "no_volume" }),
      symbol: "SPY",
    });
    expect(noVol.badgeText).toBe("No positive volume from anchor");
    expect(noVol.finraText).toBe(
      "FINRA short interest failed to load (gateway timeout)"
    );
  });
});
