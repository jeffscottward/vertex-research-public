import { describe, expect, it } from "vitest";

import {
  computeOrderflowProfiles,
  DEFAULT_ORDERFLOW_PROFILES,
  hasActiveOrderflowProfile,
  ORDERFLOW_PROFILE_KEYS,
  ORDERFLOW_PROFILE_META,
  orderflowProfilesFigures,
  orderflowProfilesObjectLabels,
  orderflowProfilesOverlayData,
  orderflowProfilesStorageKey,
  parseOrderflowProfiles,
  sameOrderflowProfilesOverlay,
  toggleOrderflowProfile,
  validOrderflowProfilesOverlay,
} from "./orderflow-profiles-overlay.ts";
import type { ChartPalette, DisplayCandle } from "./types.ts";

const PALETTE: ChartPalette = {
  accent: "#d4af37",
  background: "#0b0d12",
  falling: "#ef4444",
  fontFamily: "Public Sans",
  foreground: "#f4f4f5",
  grid: "#27272a",
  info: "#38bdf8",
  king: "#eab308",
  orange: "#f97316",
  purple: "#a855f7",
  rising: "#22c55e",
  warning: "#f59e0b",
};

const makeCandle = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume?: number
): DisplayCandle => ({
  close,
  high,
  id: `bar-${index}`,
  low,
  open,
  timestamp: 1_700_000_000_000 + index * 86_400_000,
  ...(volume === undefined ? {} : { volume }),
});

// Two dense value clusters (100-104 and 112-116) separated by a thin, fast impulsive move
// through 106-110 with heavy buyer close -> produces HVN, LVN, Single Print & Delta Outlier.
const structuredCandles = (): readonly DisplayCandle[] => [
  // Lower balance cluster (6 bars around 100-103)
  makeCandle(0, 100.5, 102.5, 100.0, 101.8, 1200),
  makeCandle(1, 101.8, 103.0, 100.4, 100.9, 1400),
  makeCandle(2, 101.0, 102.8, 100.2, 102.2, 1300),
  makeCandle(3, 102.1, 103.2, 100.6, 101.1, 1500),
  makeCandle(4, 101.2, 102.9, 100.5, 102.4, 1450),
  makeCandle(5, 102.3, 103.5, 101.0, 102.6, 1600),
  // Fast impulsive breakout (1 single print bar through 104-110 with strong buyer delta)
  makeCandle(6, 103.6, 111.0, 103.6, 110.9, 450),
  // Upper balance cluster (5 bars around 112-116, mix of sellers & buyers)
  makeCandle(7, 112.0, 115.0, 111.5, 114.4, 1300),
  makeCandle(8, 114.2, 115.8, 112.0, 112.4, 1350),
  makeCandle(9, 112.5, 115.2, 111.8, 114.6, 1250),
  makeCandle(10, 114.5, 116.0, 112.2, 112.7, 1400),
  makeCandle(11, 112.8, 115.5, 112.0, 113.5, 1300),
];

describe("orderflow-profiles-overlay helpers", () => {
  it("exposes metadata, toggles, and storage helpers", () => {
    expect(ORDERFLOW_PROFILE_KEYS).toEqual([
      "volumeProfile",
      "deltaProfile",
      "tpoProfile",
    ]);
    expect(ORDERFLOW_PROFILE_META.volumeProfile.axisTag).toBe("WHERE");
    expect(ORDERFLOW_PROFILE_META.deltaProfile.axisTag).toBe("WHO");
    expect(ORDERFLOW_PROFILE_META.tpoProfile.axisTag).toBe("HOW LONG");
    expect(hasActiveOrderflowProfile(DEFAULT_ORDERFLOW_PROFILES)).toBe(true);
    expect(
      hasActiveOrderflowProfile({
        deltaProfile: false,
        tpoProfile: false,
        volumeProfile: false,
      })
    ).toBe(false);

    const toggled = toggleOrderflowProfile(
      DEFAULT_ORDERFLOW_PROFILES,
      "deltaProfile"
    );
    expect(toggled).toEqual({
      deltaProfile: false,
      tpoProfile: true,
      volumeProfile: true,
    });

    expect(orderflowProfilesStorageKey(" spy ")).toBe(
      "vx.chart.orderflow-profiles.v1:SPY"
    );
    expect(orderflowProfilesStorageKey("   ")).toBe(
      "vx.chart.orderflow-profiles.v1:DEFAULT"
    );
  });

  it("parses stored toggle JSON with safe fallbacks", () => {
    expect(parseOrderflowProfiles(null)).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    expect(parseOrderflowProfiles("  ")).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    expect(parseOrderflowProfiles("{broken")).toEqual(
      DEFAULT_ORDERFLOW_PROFILES
    );
    expect(parseOrderflowProfiles("null")).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    expect(parseOrderflowProfiles("42")).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    expect(
      parseOrderflowProfiles(
        JSON.stringify({
          deltaProfile: false,
          tpoProfile: "nope",
          volumeProfile: false,
        })
      )
    ).toEqual({
      deltaProfile: false,
      tpoProfile: true,
      volumeProfile: false,
    });
    expect(
      parseOrderflowProfiles(
        JSON.stringify({
          deltaProfile: 1,
          tpoProfile: false,
          volumeProfile: 0,
        })
      )
    ).toEqual({
      deltaProfile: true,
      tpoProfile: false,
      volumeProfile: true,
    });
  });
});

describe("computeOrderflowProfiles", () => {
  it("returns null on empty candles, inactive selection, or non-finite bounds", () => {
    expect(computeOrderflowProfiles([], DEFAULT_ORDERFLOW_PROFILES)).toBeNull();
    expect(
      computeOrderflowProfiles(structuredCandles(), {
        deltaProfile: false,
        tpoProfile: false,
        volumeProfile: false,
      })
    ).toBeNull();
    expect(
      computeOrderflowProfiles(
        [makeCandle(0, 100, Number.NaN, Number.NaN, 100, 10)],
        DEFAULT_ORDERFLOW_PROFILES
      )
    ).toBeNull();
  });

  it("computes aligned Volume Profile, Delta Profile, TPO Profile and confluence", () => {
    const model = computeOrderflowProfiles(
      structuredCandles(),
      DEFAULT_ORDERFLOW_PROFILES,
      16
    );
    expect(model).not.toBeNull();
    if (model === null) return;
    expect(model.hasVolume).toBe(true);
    expect(model.bins.length).toBeGreaterThanOrEqual(12);
    expect(model.poc).not.toBeNull();
    expect(model.vah).not.toBeNull();
    expect(model.val).not.toBeNull();
    expect(model.vah as number).toBeGreaterThanOrEqual(model.poc as number);
    expect(model.poc as number).toBeGreaterThanOrEqual(model.val as number);
    expect(model.bins.some((bin) => bin.isPoc)).toBe(true);
    expect(model.bins.some((bin) => bin.isHvn)).toBe(true);
    expect(model.bins.some((bin) => bin.isLvn)).toBe(true);
    expect(model.bins.some((bin) => bin.isDeltaOutlier)).toBe(true);
    expect(model.bins.some((bin) => bin.isSinglePrint)).toBe(true);
    expect(model.singlePrintCount).toBeGreaterThan(0);
    expect(model.maxAbsDelta).toBeGreaterThan(0);
    expect(model.maxTpoCount).toBeGreaterThan(1);
    expect(model.confluencePrices.length).toBeGreaterThan(0);
    expect(model.bins.some((bin) => bin.isConfluence)).toBe(true);
  });

  it("handles flat-price bars, zero-range bullish/bearish bars, and non-finite bars", () => {
    const flatBull = computeOrderflowProfiles(
      [
        makeCandle(0, 50, 50, 50, 50, 100),
        makeCandle(1, 50, Number.NaN, Number.NaN, 50, 50),
      ],
      DEFAULT_ORDERFLOW_PROFILES
    );
    expect(flatBull?.bins).toHaveLength(1);
    expect(flatBull?.bins[0]?.delta).toBe(100);

    const flatBear = computeOrderflowProfiles(
      [makeCandle(0, 51, 50, 50, 50, 100)],
      DEFAULT_ORDERFLOW_PROFILES
    );
    expect(flatBear?.bins[0]?.delta).toBe(-100);
  });

  it("degrades gracefully for volume-less instruments while keeping TPO active", () => {
    const noVolCandles = structuredCandles().map(
      ({ volume: _v, ...rest }) => rest
    );
    const model = computeOrderflowProfiles(
      noVolCandles,
      DEFAULT_ORDERFLOW_PROFILES
    );
    expect(model).not.toBeNull();
    if (model === null) return;
    expect(model.hasVolume).toBe(false);
    expect(model.poc).toBeNull();
    expect(model.vah).toBeNull();
    expect(model.val).toBeNull();
    expect(model.maxVolume).toBe(0);
    expect(model.maxTpoCount).toBeGreaterThan(0);
    expect(model.confluencePrices).toEqual([]);
  });

  it("uses thin-waist fallback when every interior bin has more than one bar and handles fallback confluence", () => {
    // 20 dense overlapping bars covering the full range so no interior bin has count === 1
    const dense: DisplayCandle[] = [];
    for (let i = 0; i < 20; i += 1) {
      dense.push(makeCandle(i, 100, 110, 100, i % 2 === 0 ? 109 : 101, 1000));
    }
    // Add heavy concentration at bottom and top plus a massive buyer delta spike at 105
    for (let i = 20; i < 30; i += 1) {
      dense.push(makeCandle(i, 100, 102, 100, 101, 5000));
      dense.push(makeCandle(i + 10, 108, 110, 108, 109, 5000));
    }
    dense.push(makeCandle(40, 104.5, 105.5, 104.5, 105.5, 1200));
    const model = computeOrderflowProfiles(
      dense,
      DEFAULT_ORDERFLOW_PROFILES,
      12
    );
    expect(model).not.toBeNull();
    expect(model?.bins.some((bin) => bin.isLvn)).toBe(true);
  });

  it("covers exact 3-way confluence when LVN + Delta Outlier + Single Print align on one bin", () => {
    // High-volume lower cluster (100-102), high-volume upper cluster (110-112),
    // and ONE single-print impulsive bar through 104-108 with massive one-sided buyer delta
    // while both clusters have balanced 50/50 delta (~0) so the single-print LVN is the delta outlier!
    const candles: DisplayCandle[] = [
      makeCandle(0, 100, 102, 100, 101, 4000),
      makeCandle(1, 102, 102, 100, 101, 4000),
      makeCandle(2, 100, 102, 100, 101, 4000),
      makeCandle(3, 110, 112, 110, 111, 4000),
      makeCandle(4, 112, 112, 110, 111, 4000),
      makeCandle(5, 110, 112, 110, 111, 4000),
      makeCandle(6, 103, 109, 103, 109, 1800),
    ];
    const model = computeOrderflowProfiles(
      candles,
      DEFAULT_ORDERFLOW_PROFILES,
      12
    );
    expect(model).not.toBeNull();
    const confluenceBins = model?.bins.filter((bin) => bin.isConfluence) ?? [];
    expect(confluenceBins.length).toBeGreaterThan(0);
    expect(
      confluenceBins.some(
        (bin) => bin.isLvn && bin.isDeltaOutlier && bin.isSinglePrint
      )
    ).toBe(true);
  });
});

describe("validation, equality, object labels, and figure generation", () => {
  it("validates overlays and compares equality", () => {
    const model = computeOrderflowProfiles(
      structuredCandles(),
      DEFAULT_ORDERFLOW_PROFILES
    );
    expect(model).not.toBeNull();
    if (model === null) return;
    const overlay = { model, selection: DEFAULT_ORDERFLOW_PROFILES };

    expect(validOrderflowProfilesOverlay(overlay)).toBe(true);
    expect(
      validOrderflowProfilesOverlay({
        model: { ...model, bins: [] },
        selection: DEFAULT_ORDERFLOW_PROFILES,
      })
    ).toBe(false);
    expect(
      validOrderflowProfilesOverlay({
        model,
        selection: {
          deltaProfile: false,
          tpoProfile: false,
          volumeProfile: false,
        },
      })
    ).toBe(false);

    expect(sameOrderflowProfilesOverlay(overlay, overlay)).toBe(true);
    expect(sameOrderflowProfilesOverlay(overlay, null)).toBe(false);
    expect(sameOrderflowProfilesOverlay(null, overlay)).toBe(false);
    expect(
      sameOrderflowProfilesOverlay(overlay, {
        model,
        selection: { ...DEFAULT_ORDERFLOW_PROFILES },
      })
    ).toBe(true);
    expect(
      sameOrderflowProfilesOverlay(overlay, {
        model,
        selection: toggleOrderflowProfile(
          DEFAULT_ORDERFLOW_PROFILES,
          "tpoProfile"
        ),
      })
    ).toBe(false);
  });

  it("formats Object Tree labels with and without volume", () => {
    expect(
      orderflowProfilesObjectLabels(null, DEFAULT_ORDERFLOW_PROFILES, 2)
    ).toEqual([]);

    const withVol = computeOrderflowProfiles(
      structuredCandles(),
      DEFAULT_ORDERFLOW_PROFILES
    );
    const labels = orderflowProfilesObjectLabels(
      withVol,
      DEFAULT_ORDERFLOW_PROFILES,
      2
    );
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain("Volume Profile (POC ");
    expect(labels[1]).toBe("Delta Profile (OHLCV est.)");
    expect(labels[2]).toContain("TPO Profile (POC ");

    const noVol = computeOrderflowProfiles(
      structuredCandles().map(({ volume: _v, ...rest }) => rest),
      DEFAULT_ORDERFLOW_PROFILES
    );
    const noVolLabels = orderflowProfilesObjectLabels(
      noVol,
      DEFAULT_ORDERFLOW_PROFILES,
      2
    );
    // Partial selections omit unselected labels
    expect(
      orderflowProfilesObjectLabels(
        withVol,
        { deltaProfile: false, tpoProfile: false, volumeProfile: true },
        2
      )
    ).toHaveLength(1);
    expect(
      orderflowProfilesObjectLabels(
        withVol,
        { deltaProfile: true, tpoProfile: false, volumeProfile: false },
        2
      )
    ).toEqual(["Delta Profile (OHLCV est.)"]);
    expect(noVolLabels[0]).toBe("Volume Profile (no volume)");
    expect(noVolLabels[1]).toBe("Delta Profile (no volume)");
    expect(noVolLabels[2]).toContain("TPO Profile (POC ");
  });

  it("generates crisp desktop and compact KLineCharts figures for all 3 profiles", () => {
    const model = computeOrderflowProfiles(
      structuredCandles(),
      DEFAULT_ORDERFLOW_PROFILES,
      14
    );
    expect(model).not.toBeNull();
    if (model === null) return;
    const overlay = { model, selection: DEFAULT_ORDERFLOW_PROFILES };
    const data = orderflowProfilesOverlayData(overlay, PALETTE, 2);
    const coords = model.bins.map((_, index) => ({
      x: 500,
      y: 380 - index * 20,
    }));

    // Guard cases return empty
    expect(
      orderflowProfilesFigures(coords, null, { height: 420, width: 1000 })
    ).toEqual([]);
    expect(
      orderflowProfilesFigures(coords, data, { height: 0, width: 1000 })
    ).toEqual([]);
    expect(
      orderflowProfilesFigures([], data, { height: 420, width: 1000 })
    ).toEqual([]);

    // Desktop wide viewport
    const desktop = orderflowProfilesFigures(coords, data, {
      height: 420,
      width: 1050,
    });
    expect(desktop.length).toBeGreaterThan(20);
    const texts = desktop
      .filter((fig) => fig.type === "text")
      .map((fig) => String(fig.attrs["text"]));
    expect(texts).toContain("VOL");
    expect(texts).toContain("DELTA");
    expect(texts).toContain("TPO");
    expect(texts.some((t) => t.startsWith("POC "))).toBe(true);
    expect(texts).toContain("VAH");
    expect(texts).toContain("VAL");
    expect(texts.some((t) => t.startsWith("LVN·Δ·TPO "))).toBe(true);

    // Compact mobile 375px viewport
    const mobile = orderflowProfilesFigures(coords, data, {
      height: 420,
      width: 320,
    });
    const mobileTexts = mobile
      .filter((fig) => fig.type === "text")
      .map((fig) => String(fig.attrs["text"]));
    // Compact mode still draws VP POC/VAH/VAL lines without text labels
    expect(mobile.filter((fig) => fig.type === "line").length).toBeGreaterThan(
      2
    );

    // VP-only (no TPO) + equal adjacent coordinates (rawStep === 0) + degenerate spine bounds
    const vpOnlyData = orderflowProfilesOverlayData(
      {
        model,
        selection: {
          deltaProfile: true,
          tpoProfile: false,
          volumeProfile: true,
        },
      },
      PALETTE,
      2
    );
    const flatCoords = model.bins.map(() => ({ x: 50, y: 120 }));
    expect(
      orderflowProfilesFigures(flatCoords, vpOnlyData, {
        height: 300,
        width: 900,
      }).length
    ).toBeGreaterThan(0);
    // All coords above headerY => bottomY <= topY skips spine line cleanly
    const aboveCoords = model.bins.map(() => ({ x: 50, y: 10 }));
    expect(
      orderflowProfilesFigures(aboveCoords, vpOnlyData, {
        height: 300,
        width: 900,
      }).filter((f) => f.type === "polygon")
    ).toHaveLength(0);
    expect(mobileTexts).toContain("VP");
    expect(mobileTexts).toContain("Δ");
    expect(mobileTexts).toContain("TPO");
    // Verbose POC / confluence pills stay hidden on compact panes so candles stay clear
    expect(mobileTexts.some((t) => t.startsWith("LVN·Δ·TPO "))).toBe(false);

    // Single-bin flat coordinate + out-of-bounds y skipped cleanly
    const singleModel = computeOrderflowProfiles(
      [makeCandle(0, 100, 100, 100, 100, 100)],
      { deltaProfile: false, tpoProfile: true, volumeProfile: false }
    );
    expect(singleModel).not.toBeNull();
    if (singleModel !== null) {
      const singleData = orderflowProfilesOverlayData(
        {
          model: singleModel,
          selection: {
            deltaProfile: false,
            tpoProfile: true,
            volumeProfile: false,
          },
        },
        {
          accent: "#fff",
          background: "#000",
          falling: "#f00",
          foreground: "#fff",
          grid: "#333",
          rising: "#0f0",
        },
        2
      );
      expect(
        orderflowProfilesFigures([{ x: 100, y: 150 }], singleData, {
          height: 300,
          width: 800,
        }).length
      ).toBeGreaterThan(0);
      // Out-of-bounds coordinate (above header or below canvas)
      expect(
        orderflowProfilesFigures([{ x: 100, y: 5 }], singleData, {
          height: 300,
          width: 800,
        }).filter((f) => f.type === "polygon")
      ).toHaveLength(0);
    }

    // No-volume with only VP+Delta selected draws nothing (activeColumns empty)
    const noVol = computeOrderflowProfiles(
      structuredCandles().map(({ volume: _v, ...rest }) => rest),
      { deltaProfile: true, tpoProfile: false, volumeProfile: true }
    );
    expect(noVol).not.toBeNull();
    if (noVol !== null) {
      const noVolData = orderflowProfilesOverlayData(
        {
          model: noVol,
          selection: {
            deltaProfile: true,
            tpoProfile: false,
            volumeProfile: true,
          },
        },
        PALETTE,
        2
      );
      expect(
        orderflowProfilesFigures(
          noVol.bins.map((_, i) => ({ x: 10, y: 100 + i * 10 })),
          noVolData,
          { height: 400, width: 800 }
        )
      ).toEqual([]);
    }
  });

  it("guards against arrays in stored JSON, NaN/inverted bars, NaN bins, and single-candle false positives", () => {
    // Stored JSON array falls back to defaults instead of being coerced.
    expect(parseOrderflowProfiles("[true, false, true]")).toEqual(
      DEFAULT_ORDERFLOW_PROFILES
    );

    // Non-finite close/open, inverted low > high, and non-finite requestedBins never poison bins.
    const dirtyCandles = [
      makeCandle(0, 100, 105, 95, Number.NaN, 1000),
      makeCandle(1, Number.NaN, 100, 100, 100, 500),
      makeCandle(2, 100, 90, 110, 95, 800), // inverted: low > high -> skipped
      makeCandle(3, 100, 104, 98, 103, 1200),
    ];
    const dirtyModel = computeOrderflowProfiles(
      dirtyCandles,
      DEFAULT_ORDERFLOW_PROFILES,
      Number.NaN
    );
    expect(dirtyModel).not.toBeNull();
    expect(
      dirtyModel !== null &&
        validOrderflowProfilesOverlay({
          model: dirtyModel,
          selection: DEFAULT_ORDERFLOW_PROFILES,
        })
    ).toBe(true);

    // Single non-flat candle (Bar Replay step 1): no false single prints, delta outliers, or confluence,
    // including volumes/closes where IEEE-754 mean rounding produces tiny non-zero variance.
    for (const [close, volume] of [
      [111, 5000],
      [111, 100_000],
      [109, 100],
    ] as const) {
      const oneBar = computeOrderflowProfiles(
        [makeCandle(0, 100, 112, 100, close, volume)],
        DEFAULT_ORDERFLOW_PROFILES
      );
      expect(oneBar).not.toBeNull();
      expect(oneBar?.singlePrintCount).toBe(0);
      expect(oneBar?.bins.some((b) => b.isSinglePrint)).toBe(false);
      expect(oneBar?.bins.some((b) => b.isDeltaOutlier)).toBe(false);
      expect(oneBar?.confluencePrices).toHaveLength(0);
    }
  });
  it("detects interior bin mutations in sameOrderflowProfilesOverlay and labels 2-way vs 3-way confluence accurately", () => {
    const model = computeOrderflowProfiles(
      structuredCandles(),
      DEFAULT_ORDERFLOW_PROFILES,
      20
    );
    expect(model).not.toBeNull();
    if (model === null) return;
    const base = { model, selection: DEFAULT_ORDERFLOW_PROFILES };
    // Mutate an interior bin volume/delta while keeping poc/vah/val/maxes identical.
    const mutatedBins = model.bins.map((bin, idx) =>
      idx === 1 ? { ...bin, delta: bin.delta + 1, volume: bin.volume + 1 } : bin
    );
    expect(
      sameOrderflowProfilesOverlay(base, {
        model: { ...model, bins: mutatedBins },
        selection: DEFAULT_ORDERFLOW_PROFILES,
      })
    ).toBe(false);

    // Verify accurate 2-way confluence labels (LVN·Δ and Δ·TPO) and overlapping VAH/VAL suppression.
    const syntheticBins = [
      {
        buyVolume: 90,
        delta: 80,
        inTpoValueArea: true,
        inValueArea: true,
        isConfluence: true,
        isDeltaOutlier: true,
        isHvn: false,
        isLvn: true,
        isPoc: false,
        isSinglePrint: false,
        isTpoPoc: false,
        price: 100,
        sellVolume: 10,
        tpoCount: 3,
        volume: 100,
      },
      {
        buyVolume: 10,
        delta: -80,
        inTpoValueArea: true,
        inValueArea: true,
        isConfluence: true,
        isDeltaOutlier: true,
        isHvn: false,
        isLvn: false,
        isPoc: true,
        isSinglePrint: true,
        isTpoPoc: true,
        price: 101,
        sellVolume: 90,
        tpoCount: 1,
        volume: 100,
      },
    ];
    const syntheticData = orderflowProfilesOverlayData(
      {
        model: {
          bins: syntheticBins,
          confluencePrices: [100, 101],
          hasVolume: true,
          maxAbsDelta: 80,
          maxTpoCount: 3,
          maxVolume: 100,
          poc: 101,
          priceStep: 1,
          singlePrintCount: 1,
          tpoPoc: 101,
          tpoVah: 101,
          tpoVal: 100,
          vah: 101,
          val: 100,
        },
        selection: DEFAULT_ORDERFLOW_PROFILES,
      },
      PALETTE,
      2
    );
    // Place the two bins 6px apart so VAL (y=126) is within 12px of POC (y=120) and suppressed.
    const figs = orderflowProfilesFigures(
      [
        { x: 100, y: 126 },
        { x: 100, y: 120 },
      ],
      syntheticData,
      { height: 400, width: 900 }
    );
    const texts = figs
      .filter((f) => f.type === "text")
      .map((f) => String(f.attrs["text"]));
    expect(texts).toContain("LVN·Δ 100.00");
    expect(texts).toContain("Δ·TPO 101.00");
    expect(texts).toContain("POC 101.00");
    expect(texts).not.toContain("VAH");
    expect(texts).not.toContain("VAL");
  });
});
