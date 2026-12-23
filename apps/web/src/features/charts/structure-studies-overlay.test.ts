import { describe, expect, it } from "vitest";
import type { FootprintAxis } from "./footprint-overlay.ts";
import {
  computeStructureStudies,
  DEFAULT_STRUCTURE_STUDIES,
  hasActiveStructureStudy,
  parseStructureStudies,
  STRUCTURE_STUDY_KEYS,
  STRUCTURE_STUDY_META,
  type StructureStudiesModel,
  type StructureStudiesSelection,
  sameStructureStudiesOverlay,
  structureStudiesDataWindowRows,
  structureStudiesFigures,
  structureStudiesObjectLabels,
  structureStudiesOverlayData,
  structureStudiesStorageKey,
  structureStudiesSummary,
  toggleStructureStudy,
  validStructureStudiesOverlay,
} from "./structure-studies-overlay.ts";
import type { ChartPalette, DisplayCandle } from "./types.ts";

const PALETTE: ChartPalette = {
  accent: "#d4af37",
  background: "#0b0d12",
  falling: "#ef4444",
  fontFamily: "Public Sans, sans-serif",
  foreground: "#f8fafc",
  grid: "#1e293b",
  info: "#38bdf8",
  king: "#f59e0b",
  purple: "#a855f7",
  rising: "#22c55e",
};

const ALL_ON: StructureStudiesSelection = {
  harmonicFib: true,
  liquiditySweep: true,
  mtfStructure: true,
  multiOscDiv: true,
  smcObFvg: true,
  wyckoff: true,
};

const axis = (scale: number, offset = 0): FootprintAxis => ({
  convertFromPixel: (px) => (px - offset) / scale,
  convertToPixel: (val) => val * scale + offset,
});

const makeCandles = (count = 60): DisplayCandle[] => {
  const out: DisplayCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = 100 + Math.sin(i * 0.35) * 14 + i * 0.25;
    const open = i === 0 ? base : (out[i - 1]?.close ?? base);
    const close = Number(base.toFixed(2));
    out.push({
      close,
      high: Math.max(open, close) + 2.5,
      id: `st-${i}`,
      low: Math.min(open, close) - 2.5,
      open,
      timestamp: 1_700_000_000_000 + i * 300_000,
      volume: 1000 + (i % 5) * 300,
    });
  }
  return out;
};

describe("structure-studies-overlay", () => {
  it("manages selection, toggles, summary, storage key, and JSON parsing", () => {
    expect(STRUCTURE_STUDY_KEYS).toHaveLength(6);
    expect(STRUCTURE_STUDY_META.mtfStructure.shortLabel).toBe("MTF");
    expect(hasActiveStructureStudy(DEFAULT_STRUCTURE_STUDIES)).toBe(false);
    expect(structureStudiesSummary(DEFAULT_STRUCTURE_STUDIES)).toBe("None");

    const one = toggleStructureStudy(DEFAULT_STRUCTURE_STUDIES, "mtfStructure");
    expect(hasActiveStructureStudy(one)).toBe(true);
    expect(structureStudiesSummary(one)).toBe("MTF");
    expect(structureStudiesSummary(toggleStructureStudy(one, "smcObFvg"))).toBe(
      "MTF, SMC"
    );

    expect(structureStudiesStorageKey("  nvda ")).toBe(
      "vertex:charts:structure-studies:v1:NVDA"
    );
    expect(structureStudiesStorageKey("   ")).toBe(
      "vertex:charts:structure-studies:v1:DEFAULT"
    );

    expect(parseStructureStudies(null)).toEqual(DEFAULT_STRUCTURE_STUDIES);
    expect(parseStructureStudies("   ")).toEqual(DEFAULT_STRUCTURE_STUDIES);
    expect(parseStructureStudies("{bad json")).toEqual(
      DEFAULT_STRUCTURE_STUDIES
    );
    expect(parseStructureStudies("null")).toEqual(DEFAULT_STRUCTURE_STUDIES);
    expect(parseStructureStudies('"str"')).toEqual(DEFAULT_STRUCTURE_STUDIES);
    expect(
      parseStructureStudies(JSON.stringify({ mtfStructure: true, smcObFvg: 1 }))
    ).toEqual({
      ...DEFAULT_STRUCTURE_STUDIES,
      mtfStructure: true,
    });
  });

  it("computes only selected detectors and validates/compares overlays", () => {
    const candles = makeCandles(50);
    expect(
      computeStructureStudies(candles, DEFAULT_STRUCTURE_STUDIES)
    ).toBeNull();
    expect(computeStructureStudies([], ALL_ON)).toBeNull();

    const singleSel = toggleStructureStudy(
      DEFAULT_STRUCTURE_STUDIES,
      "smcObFvg"
    );
    const singleModel = computeStructureStudies(candles, singleSel);
    expect(singleModel?.smcObFvg).not.toBeNull();
    expect(singleModel?.mtfStructure).toBeNull();
    expect(singleModel?.wyckoff).toBeNull();
    const mtfOnly = computeStructureStudies(
      candles,
      toggleStructureStudy(DEFAULT_STRUCTURE_STUDIES, "mtfStructure")
    );
    expect(mtfOnly?.mtfStructure).not.toBeNull();
    expect(mtfOnly?.smcObFvg).toBeNull();

    const fullModel = computeStructureStudies(candles, ALL_ON);
    expect(fullModel).not.toBeNull();
    if (fullModel === null) return;
    const overlay = { model: fullModel, selection: ALL_ON };
    expect(validStructureStudiesOverlay(overlay)).toBe(true);
    expect(
      validStructureStudiesOverlay({
        model: fullModel,
        selection: DEFAULT_STRUCTURE_STUDIES,
      })
    ).toBe(false);
    expect(sameStructureStudiesOverlay(overlay, overlay)).toBe(true);
    expect(sameStructureStudiesOverlay(overlay, null)).toBe(false);
    expect(sameStructureStudiesOverlay(null, overlay)).toBe(false);
    expect(
      sameStructureStudiesOverlay(overlay, {
        model: { ...fullModel },
        selection: { ...ALL_ON },
      })
    ).toBe(true);
    expect(
      sameStructureStudiesOverlay(overlay, {
        model: { ...fullModel, barCount: 10 },
        selection: ALL_ON,
      })
    ).toBe(false);
    // Symbol switch / live-bar update with same barCount and lastTimestamp changes fingerprint
    const shiftedCandles = candles.map((c) => ({
      ...c,
      close: c.close + 50,
      high: c.high + 50,
      low: c.low + 50,
      open: c.open + 50,
    }));
    const shiftedModel = computeStructureStudies(shiftedCandles, ALL_ON);
    expect(shiftedModel).not.toBeNull();
    if (shiftedModel !== null) {
      expect(
        sameStructureStudiesOverlay(overlay, {
          model: shiftedModel,
          selection: ALL_ON,
        })
      ).toBe(false);
    }
    // Volume-less bars (e.g. forex) still produce a valid fingerprint
    const noVolCandle: DisplayCandle = {
      close: 1.1,
      high: 1.12,
      id: "fx-0",
      low: 1.08,
      open: 1.09,
      timestamp: 1_700_000_000_000,
    };
    const fxModel = computeStructureStudies([noVolCandle], ALL_ON);
    expect(fxModel?.fingerprint).toContain(":0");
  });

  it("formats object tree labels and data window rows across populated and empty states", () => {
    expect(structureStudiesObjectLabels(null, ALL_ON)).toEqual([]);
    expect(structureStudiesDataWindowRows(null, ALL_ON)).toEqual([]);

    const emptyModel: StructureStudiesModel = {
      barCount: 20,
      fingerprint: "empty-20",
      harmonicFib: {
        confluenceZones: [],
        patterns: [],
        tradingAuthority: false,
      },
      lastTimestamp: 1_700_000_000_000,
      liquiditySweep: {
        pools: [],
        sweeps: [],
        tradingAuthority: false,
        unsweptBuySideCount: 1,
        unsweptSellSideCount: 2,
      },
      mtfStructure: {
        alignment: "insufficient",
        confluenceScore: 0,
        htf: {
          bias: "ranging",
          breaks: [],
          label: "1h",
          lastBreakKind: null,
          swings: [],
          tier: "htf",
        },
        ltf: {
          bias: "ranging",
          breaks: [],
          label: "5m",
          lastBreakKind: null,
          swings: [],
          tier: "ltf",
        },
        mtf: {
          bias: "ranging",
          breaks: [],
          label: "15m",
          lastBreakKind: null,
          swings: [],
          tier: "mtf",
        },
        tradingAuthority: false,
      },
      multiOscDiv: {
        divergences: [],
        multiConfluenceCount: 0,
        tradingAuthority: false,
        volumeOscillator: "CCI",
      },
      smcObFvg: {
        activeBearFvgCount: 0,
        activeBearObCount: 0,
        activeBullFvgCount: 1,
        activeBullObCount: 1,
        fairValueGaps: [],
        orderBlocks: [],
        tradingAuthority: false,
      },
      wyckoff: {
        events: [],
        phase: "none",
        range: null,
        schematic: "none",
        tradingAuthority: false,
      },
    };
    const emptyLabels = structureStudiesObjectLabels(emptyModel, ALL_ON);
    expect(emptyLabels).toHaveLength(6);
    expect(emptyLabels).toContain("Wyckoff · No TR");
    expect(emptyLabels).toContain("Harmonic · 0 Fib zones");
    const emptyRows = structureStudiesDataWindowRows(emptyModel, ALL_ON);
    expect(emptyRows).toHaveLength(6);
    expect(emptyRows.find((r) => r.label === "Wyckoff")?.value).toBe(
      "No range"
    );
    expect(emptyRows.find((r) => r.label === "Liq Sweeps")?.value).toBe(
      "1 BSL / 2 SSL"
    );
    expect(emptyRows.find((r) => r.label === "Osc Divergence")?.value).toBe(
      "0 (CCI)"
    );
  });

  it("renders KLineCharts figures for all 6 studies in wide and compact modes and handles bad inputs", () => {
    const xAxis = axis(10, 20);
    const yAxis = axis(-2, 400);

    // Invalid inputs return empty array
    expect(
      structureStudiesFigures(null, { height: 300, width: 800 }, xAxis, yAxis)
    ).toEqual([]);
    expect(
      structureStudiesFigures(
        { model: null, selection: ALL_ON },
        { height: 300, width: 800 },
        xAxis,
        yAxis
      )
    ).toEqual([]);

    const richModel: StructureStudiesModel = {
      barCount: 50,
      fingerprint: "rich-50",
      harmonicFib: {
        confluenceZones: [
          {
            confluenceCount: 2,
            high: 112,
            id: "fib-0",
            low: 111,
            price: 111.5,
            ratios: ["0.618", "1.272"],
            startIndex: 5,
          },
        ],
        patterns: [
          {
            a: { barIndex: 8, price: 120, timestamp: 2000 },
            abXa: 0.618,
            b: { barIndex: 14, price: 108, timestamp: 3000 },
            bcAb: 0.6,
            c: { barIndex: 20, price: 115, timestamp: 4000 },
            d: { barIndex: 26, price: 104, timestamp: 5000 },
            direction: "bullish",
            fitScore: 94,
            id: "harm-gartley-26",
            name: "Gartley",
            przHigh: 105,
            przLow: 103,
            x: { barIndex: 2, price: 100, timestamp: 1000 },
            xdXa: 0.786,
          },
          {
            a: { barIndex: 32, price: 102, timestamp: 6000 },
            abXa: 0.45,
            b: { barIndex: 36, price: 110, timestamp: 7000 },
            bcAb: 0.6,
            c: { barIndex: 40, price: 105, timestamp: 8000 },
            d: { barIndex: 44, price: 118, timestamp: 9000 },
            direction: "bearish",
            fitScore: 88,
            id: "harm-bat-44",
            name: "Bat",
            przHigh: 119,
            przLow: 117,
            x: { barIndex: 28, price: 120, timestamp: 5500 },
            xdXa: 0.886,
          },
        ],
        tradingAuthority: false,
      },
      lastTimestamp: 1_700_010_000_000,
      liquiditySweep: {
        pools: [
          {
            brokenIndex: null,
            equalLevel: true,
            id: "liq-bsl-0",
            lastTouchIndex: 12,
            price: 122,
            side: "buy_side",
            startIndex: 4,
            status: "swept",
            sweptIndex: 18,
            touches: 2,
          },
          {
            brokenIndex: null,
            equalLevel: true,
            id: "liq-ssl-1",
            lastTouchIndex: 16,
            price: 96,
            side: "sell_side",
            startIndex: 6,
            status: "unswept",
            sweptIndex: null,
            touches: 2,
          },
          {
            brokenIndex: 25,
            equalLevel: false,
            id: "liq-ssl-2",
            lastTouchIndex: 22,
            price: 98,
            side: "sell_side",
            startIndex: 22,
            status: "broken",
            sweptIndex: null,
            touches: 1,
          },
        ],
        sweeps: [
          {
            barIndex: 18,
            closePrice: 120,
            direction: "bearish",
            equalLevel: true,
            id: "swp-bear-18",
            levelPrice: 122,
            poolId: "liq-bsl-0",
            quality: "high",
            timestamp: 3000,
            wickPrice: 124,
          },
          {
            barIndex: 25,
            closePrice: 99,
            direction: "bullish",
            equalLevel: false,
            id: "swp-bull-25",
            levelPrice: 98,
            poolId: "liq-ssl-2",
            quality: "standard",
            timestamp: 4000,
            wickPrice: 97,
          },
        ],
        tradingAuthority: false,
        unsweptBuySideCount: 0,
        unsweptSellSideCount: 1,
      },
      mtfStructure: {
        alignment: "mixed",
        confluenceScore: 67,
        htf: {
          bias: "bullish",
          breaks: [
            {
              breakIndex: 30,
              direction: "bullish",
              kind: "BOS",
              pivotIndex: 10,
              price: 118,
              tier: "htf",
              timestamp: 5000,
            },
          ],
          label: "1h",
          lastBreakKind: "BOS",
          swings: [],
          tier: "htf",
        },
        ltf: {
          bias: "bearish",
          breaks: [
            {
              breakIndex: 34,
              direction: "bearish",
              kind: "CHoCH",
              pivotIndex: 24,
              price: 108,
              tier: "ltf",
              timestamp: 6000,
            },
            {
              breakIndex: 40,
              direction: "bearish",
              kind: "BOS",
              pivotIndex: 32,
              price: 104,
              tier: "ltf",
              timestamp: 7000,
            },
          ],
          label: "5m",
          lastBreakKind: "BOS",
          swings: [
            {
              barIndex: 10,
              kind: "high",
              label: "HH",
              price: 120,
              tier: "ltf",
              timestamp: 2000,
            },
            {
              barIndex: 16,
              kind: "low",
              label: "HL",
              price: 106,
              tier: "ltf",
              timestamp: 3000,
            },
            {
              barIndex: 22,
              kind: "high",
              label: "LH",
              price: 116,
              tier: "ltf",
              timestamp: 4000,
            },
            {
              barIndex: 28,
              kind: "low",
              label: "LL",
              price: 101,
              tier: "ltf",
              timestamp: 5000,
            },
          ],
          tier: "ltf",
        },
        mtf: {
          bias: "bullish",
          breaks: [],
          label: "15m",
          lastBreakKind: null,
          swings: [],
          tier: "mtf",
        },
        tradingAuthority: false,
      },
      multiOscDiv: {
        divergences: [
          {
            confirmations: 3,
            direction: "bullish",
            endIndex: 28,
            endPrice: 101,
            endTimestamp: 5000,
            id: "div-bull-reg-28",
            kind: "regular",
            oscillators: ["RSI", "MACD", "OBV"],
            startIndex: 14,
            startPrice: 104,
            startTimestamp: 2000,
            tier: "strong",
          },
          {
            confirmations: 2,
            direction: "bearish",
            endIndex: 42,
            endPrice: 116,
            endTimestamp: 7000,
            id: "div-bear-hid-42",
            kind: "hidden",
            oscillators: ["RSI", "Stoch"],
            startIndex: 22,
            startPrice: 118,
            startTimestamp: 4000,
            tier: "multi",
          },
        ],
        multiConfluenceCount: 2,
        tradingAuthority: false,
        volumeOscillator: "OBV",
      },
      smcObFvg: {
        activeBearFvgCount: 1,
        activeBearObCount: 1,
        activeBullFvgCount: 1,
        activeBullObCount: 1,
        fairValueGaps: [
          {
            direction: "bullish",
            gapSize: 3,
            high: 110,
            id: "fvg-bull-12",
            low: 107,
            midpoint: 108.5,
            mitigatedIndex: null,
            startIndex: 11,
            status: "unmitigated",
            timestamp: 2000,
          },
          {
            direction: "bearish",
            gapSize: 2,
            high: 118,
            id: "fvg-bear-20",
            low: 116,
            midpoint: 117,
            mitigatedIndex: 30,
            startIndex: 19,
            status: "mitigated",
            timestamp: 3000,
          },
        ],
        orderBlocks: [
          {
            barIndex: 8,
            bodyBottom: 101,
            bodyTop: 103,
            direction: "bullish",
            displacementIndex: 9,
            high: 104,
            id: "ob-bull-8",
            isBreaker: false,
            low: 100,
            mitigatedIndex: null,
            status: "unmitigated",
            timestamp: 1500,
          },
          {
            barIndex: 18,
            bodyBottom: 118,
            bodyTop: 120,
            direction: "bearish",
            displacementIndex: 19,
            high: 121,
            id: "ob-bear-18",
            isBreaker: false,
            low: 117,
            mitigatedIndex: null,
            status: "unmitigated",
            timestamp: 2500,
          },
          {
            barIndex: 24,
            bodyBottom: 108,
            bodyTop: 110,
            direction: "bullish",
            displacementIndex: 25,
            high: 111,
            id: "ob-bull-24",
            isBreaker: true,
            low: 107,
            mitigatedIndex: 34,
            status: "mitigated",
            timestamp: 3500,
          },
        ],
        tradingAuthority: false,
      },
      wyckoff: {
        events: [
          { barIndex: 4, kind: "SC", price: 96, timestamp: 1000 },
          { barIndex: 9, kind: "AR", price: 112, timestamp: 2000 },
          { barIndex: 18, kind: "Spring", price: 95, timestamp: 3000 },
          { barIndex: 28, kind: "SOS", price: 115, timestamp: 4000 },
        ],
        phase: "D",
        range: {
          endIndex: 49,
          midpoint: 104,
          resistance: 112,
          startIndex: 4,
          support: 96,
        },
        schematic: "accumulation",
        tradingAuthority: false,
      },
    };

    const labels = structureStudiesObjectLabels(richModel, ALL_ON);
    expect(labels).toHaveLength(6);
    expect(labels.some((l) => l.includes("Acc Phase D"))).toBe(true);
    expect(labels.some((l) => l.includes("Bull Gartley"))).toBe(true);

    const rows = structureStudiesDataWindowRows(richModel, ALL_ON);
    expect(rows).toHaveLength(6);
    expect(rows.find((r) => r.label === "Liq Sweeps")?.value).toContain("SSL↑");
    expect(rows.find((r) => r.label === "Osc Divergence")?.value).toContain(
      "Bear hidden 2/4"
    );

    // Wide render with minimal palette (covers optional palette fallbacks)
    const minPalette: ChartPalette = {
      accent: "#d4af37",
      background: "#0b0d12",
      falling: "#ef4444",
      foreground: "#f8fafc",
      grid: "#1e293b",
      rising: "#22c55e",
    };
    const wideData = structureStudiesOverlayData(
      { model: richModel, selection: ALL_ON },
      minPalette,
      2
    );
    const wideFigures = structureStudiesFigures(
      wideData,
      { height: 420, width: 960 },
      xAxis,
      yAxis
    );
    expect(wideFigures.some((f) => f.type === "rect")).toBe(true);
    expect(wideFigures.some((f) => f.type === "polygon")).toBe(true);
    expect(wideFigures.some((f) => f.type === "circle")).toBe(true);
    expect(wideFigures.some((f) => f.type === "line")).toBe(true);
    expect(wideFigures.some((f) => f.type === "text")).toBe(true);

    // Compact render (< 700px) with full palette + distribution Wyckoff + Bearish harmonic + Bearish sweep + Bullish div
    const { harmonicFib, liquiditySweep, multiOscDiv } = richModel;
    if (harmonicFib === null || liquiditySweep === null || multiOscDiv === null)
      throw new Error("Expected richModel fields");
    const distModel: StructureStudiesModel = {
      ...richModel,
      harmonicFib: {
        ...harmonicFib,
        patterns: harmonicFib.patterns.slice(1),
      },
      liquiditySweep: {
        ...liquiditySweep,
        sweeps: liquiditySweep.sweeps.slice(0, 1),
      },
      multiOscDiv: {
        ...multiOscDiv,
        divergences: multiOscDiv.divergences.slice(0, 1),
      },
      smcObFvg: null,
      wyckoff: {
        events: [
          { barIndex: 4, kind: "BC", price: 120, timestamp: 1000 },
          { barIndex: 9, kind: "AR", price: 104, timestamp: 2000 },
          { barIndex: 14, kind: "ST", price: 119, timestamp: 2500 },
          { barIndex: 18, kind: "UTAD", price: 122, timestamp: 3000 },
          { barIndex: 28, kind: "LPSY", price: 108, timestamp: 4000 },
        ],
        phase: "D",
        range: {
          endIndex: 49,
          midpoint: 112,
          resistance: 120,
          startIndex: 4,
          support: 104,
        },
        schematic: "distribution",
        tradingAuthority: false,
      },
    };
    // Also test compact SMC render and partial selection filtering
    const compactRich = structureStudiesOverlayData(
      { model: richModel, selection: ALL_ON },
      PALETTE,
      2
    );
    expect(
      structureStudiesFigures(
        compactRich,
        { height: 320, width: 375 },
        xAxis,
        yAxis
      ).length
    ).toBeGreaterThan(0);
    expect(
      structureStudiesObjectLabels(richModel, DEFAULT_STRUCTURE_STUDIES)
    ).toEqual([]);
    expect(
      structureStudiesDataWindowRows(richModel, DEFAULT_STRUCTURE_STUDIES)
    ).toEqual([]);
    expect(
      structureStudiesObjectLabels(distModel, ALL_ON).some((l) =>
        l.includes("Dist Phase D")
      )
    ).toBe(true);
    expect(
      structureStudiesObjectLabels(distModel, ALL_ON).some((l) =>
        l.includes("Bear Bat")
      )
    ).toBe(true);
    expect(
      structureStudiesDataWindowRows(distModel, ALL_ON).find(
        (r) => r.label === "Liq Sweeps"
      )?.value
    ).toContain("BSL↓");
    expect(
      structureStudiesDataWindowRows(distModel, ALL_ON).find(
        (r) => r.label === "Osc Divergence"
      )?.value
    ).toContain("Bull regular 3/4");

    const compactData = structureStudiesOverlayData(
      { model: distModel, selection: ALL_ON },
      PALETTE,
      2
    );
    const compactFigures = structureStudiesFigures(
      compactData,
      { height: 320, width: 375 },
      xAxis,
      yAxis
    );
    expect(compactFigures.length).toBeGreaterThan(0);

    // No-badge model (only SMC active)
    const smcOnly = structureStudiesOverlayData(
      {
        model: {
          barCount: 20,
          fingerprint: "smc-20",
          harmonicFib: null,
          lastTimestamp: 1000,
          liquiditySweep: null,
          mtfStructure: null,
          multiOscDiv: null,
          smcObFvg: richModel.smcObFvg,
          wyckoff: null,
        },
        selection: { ...DEFAULT_STRUCTURE_STUDIES, smcObFvg: true },
      },
      PALETTE,
      2
    );
    expect(
      structureStudiesFigures(
        smcOnly,
        { height: 300, width: 800 },
        xAxis,
        yAxis
      ).length
    ).toBeGreaterThan(0);
    // Zero-size and NaN bounding return empty
    expect(
      structureStudiesFigures(smcOnly, { height: 0, width: 800 }, xAxis, yAxis)
    ).toEqual([]);
    expect(
      structureStudiesFigures(
        smcOnly,
        { height: Number.NaN, width: 800 },
        xAxis,
        yAxis
      )
    ).toEqual([]);
    // Non-finite axis convertToPixel outputs are filtered out across all figure types
    const nanAxis: FootprintAxis = {
      convertFromPixel: () => Number.NaN,
      convertToPixel: () => Number.NaN,
    };
    const filtered = structureStudiesFigures(
      wideData,
      { height: 420, width: 960 },
      nanAxis,
      yAxis
    );
    // Only the finite right-aligned summary badge survives; zero NaN figures leak
    expect(filtered.every((f) => f.type === "text")).toBe(true);
    expect(
      structureStudiesFigures(
        { model: richModel, selection: null },
        { height: 420, width: 960 },
        xAxis,
        yAxis
      )
    ).toEqual([]);
    // Empty Wyckoff (range === null) renders cleanly without figures
    const emptyWyk = structureStudiesOverlayData(
      {
        model: {
          ...richModel,
          wyckoff: {
            events: [],
            phase: "none",
            range: null,
            schematic: "none",
            tradingAuthority: false,
          },
        },
        selection: { ...DEFAULT_STRUCTURE_STUDIES, wyckoff: true },
      },
      PALETTE,
      2
    );
    expect(
      structureStudiesFigures(
        emptyWyk,
        { height: 300, width: 800 },
        xAxis,
        yAxis
      )
    ).toEqual([]);
  });
});
