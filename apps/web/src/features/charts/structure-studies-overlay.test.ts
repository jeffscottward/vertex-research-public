import { describe, expect, it } from "vitest";
import type { FootprintAxis } from "./footprint-overlay.ts";
import {
  computeStructureStudies,
  DEFAULT_STRUCTURE_STUDIES,
  hasActiveStructureStudy,
  mostRelevant,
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

/** Seeded random walk: open and finished zones of every kind. */
const randomCandles = (count: number): DisplayCandle[] => {
  let state = 7;
  const random = () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  let price = 100;
  return makeCandles(count).map((candle) => {
    const open = price;
    price += (random() + random() + random() - 1.5) * 1.6;
    return {
      ...candle,
      close: price,
      high: Math.max(open, price) + random() * 0.6,
      low: Math.min(open, price) - random() * 0.6,
      open,
    };
  });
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
    const overlay = { badgeRow: 0, model: fullModel, selection: ALL_ON };
    expect(validStructureStudiesOverlay(overlay)).toBe(true);
    expect(
      validStructureStudiesOverlay({
        ...overlay,
        selection: DEFAULT_STRUCTURE_STUDIES,
      })
    ).toBe(false);
    expect(validStructureStudiesOverlay({ ...overlay, badgeRow: -1 })).toBe(
      false
    );
    expect(sameStructureStudiesOverlay(overlay, overlay)).toBe(true);
    expect(sameStructureStudiesOverlay(overlay, null)).toBe(false);
    expect(sameStructureStudiesOverlay(null, overlay)).toBe(false);
    expect(
      sameStructureStudiesOverlay(overlay, {
        ...overlay,
        selection: { ...ALL_ON },
      })
    ).toBe(true);
    expect(
      sameStructureStudiesOverlay(overlay, { ...overlay, badgeRow: 1 })
    ).toBe(false);
    // One corrected interior bar gives a new model, so the overlay is drawn again.
    const corrected = candles.map((c, i) =>
      i === 20 ? { ...c, high: c.high + 9 } : c
    );
    const correctedModel = computeStructureStudies(corrected, ALL_ON);
    if (correctedModel === null) throw new Error("Expected a corrected model");
    expect(
      sameStructureStudiesOverlay(overlay, {
        ...overlay,
        model: correctedModel,
      })
    ).toBe(false);
  });

  it("formats object tree labels and data window rows across populated and empty states", () => {
    expect(structureStudiesObjectLabels(null, ALL_ON)).toEqual([]);
    expect(structureStudiesDataWindowRows(null, ALL_ON)).toEqual([]);

    const emptyModel: StructureStudiesModel = {
      barCount: 20,
      harmonicFib: {
        confluenceZones: [],
        patterns: [],
        tradingAuthority: false,
      },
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
            cdBc: 1.571,
            d: { barIndex: 26, price: 104, timestamp: 5000 },
            direction: "bullish",
            failedIndex: null,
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
            cdBc: 2.6,
            d: { barIndex: 44, price: 118, timestamp: 9000 },
            direction: "bearish",
            failedIndex: 47,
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
            filledIndex: null,
            midpoint: 108.5,
            startIndex: 11,
            status: "open",
            timestamp: 2000,
          },
          {
            direction: "bearish",
            gapSize: 2,
            high: 118,
            id: "fvg-bear-20",
            low: 116,
            filledIndex: 30,
            midpoint: 117,
            startIndex: 19,
            status: "filled",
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
            brokenIndex: null,
            invalidatedIndex: null,
            low: 100,
            status: "fresh",
            testedIndex: null,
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
            brokenIndex: null,
            invalidatedIndex: null,
            low: 117,
            status: "fresh",
            testedIndex: null,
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
            brokenIndex: 34,
            invalidatedIndex: null,
            low: 107,
            status: "breaker",
            testedIndex: 30,
            timestamp: 3500,
          },
          {
            barIndex: 26,
            bodyBottom: 91,
            bodyTop: 92,
            brokenIndex: 36,
            direction: "bearish",
            displacementIndex: 27,
            high: 93,
            id: "ob-bear-26",
            invalidatedIndex: 40,
            low: 90,
            status: "invalidated",
            testedIndex: null,
            timestamp: 3600,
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
      { badgeRow: 0, model: richModel, selection: ALL_ON },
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
    const wideLabels = wideFigures
      .filter((f) => f.type === "text")
      .map((f) => f.attrs.text);
    // A broken bullish block acts as resistance, a broken bearish one as support.
    for (const label of ["OB+", "OB-", "EQL", "Bat failed"])
      expect(wideLabels).toContain(label);
    // The broken bullish block (107 to 111) turns to resistance, the broken
    // bearish one (90 to 93) to support.
    const labelY = (text: string) =>
      wideFigures
        .filter((f) => f.type === "text")
        .find((f) => f.attrs.text === text)?.attrs.y;
    expect(labelY("BRK-")).toBe(400 - 2 * 109);
    expect(labelY("BRK+")).toBe(400 - 2 * 91.5);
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
      { badgeRow: 0, model: richModel, selection: ALL_ON },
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
        l.includes("Bear Bat failed")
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
      { badgeRow: 0, model: distModel, selection: ALL_ON },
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
        badgeRow: 0,
        model: {
          barCount: 20,
          harmonicFib: null,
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
        badgeRow: 0,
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

  it("keeps the best-ranked items, then the newest, best first", () => {
    const items = ["old-open", "done-1", "done-2", "new-open", "done-3"];
    const rank = (item: string) => (item.includes("open") ? 0 : 1);
    expect(mostRelevant(items, rank, 3)).toEqual([
      "new-open",
      "old-open",
      "done-3",
    ]);
    expect(mostRelevant(items, rank, 1)).toEqual(["new-open"]);
    expect(mostRelevant([], rank, 3)).toEqual([]);
  });

  it("draws nothing for levels that start after the visible bars, or end before them", () => {
    const candles = randomCandles(300);
    const model = computeStructureStudies(candles, ALL_ON);
    if (model === null) throw new Error("Expected a structure model");
    expect(model.harmonicFib?.confluenceZones.length).toBeGreaterThan(0);
    expect(model.smcObFvg?.orderBlocks.length).toBeGreaterThan(0);
    const data = structureStudiesOverlayData(
      { badgeRow: 0, model, selection: ALL_ON },
      PALETTE,
      2
    );
    const bounding = { height: 420, width: 900 };
    const anchored = (offset: number) =>
      structureStudiesFigures(data, bounding, axis(10, offset), axis(-6, 900))
        .filter((figure) => figure.type === "text")
        .filter((figure) => figure.attrs.align !== "center")
        .map((figure) => figure.attrs.text)
        .filter((text) => !text.startsWith("MTF"));
    // Latest bars on screen: open levels and their pinned labels are visible.
    expect(anchored(-2100).some((text) => text.startsWith("Fib"))).toBe(true);
    // Every bar lies right of the plot, so no pinned label may remain.
    expect(anchored(1000)).toEqual([]);
    // Every bar lies left of the plot: only levels that are still open reach it.
    const { smcObFvg } = model;
    const passed = structureStudiesFigures(
      structureStudiesOverlayData(
        {
          badgeRow: 0,
          model,
          selection: { ...DEFAULT_STRUCTURE_STUDIES, smcObFvg: true },
        },
        PALETTE,
        2
      ),
      bounding,
      axis(10, -4000),
      axis(-2, 400)
    );
    const shownBlocks = mostRelevant(
      smcObFvg?.orderBlocks ?? [],
      (ob) =>
        ob.status === "invalidated" ? 2 : ob.status === "breaker" ? 1 : 0,
      6
    );
    const shownGaps = mostRelevant(
      smcObFvg?.fairValueGaps ?? [],
      (gap) => (gap.filledIndex === null ? 0 : 1),
      8
    );
    const ended = [
      ...shownBlocks.map((ob) => ob.invalidatedIndex),
      ...shownGaps.map((gap) => gap.filledIndex),
    ].filter((index) => index !== null).length;
    expect(ended).toBeGreaterThan(0);
    expect(passed.filter((figure) => figure.type === "rect")).toHaveLength(
      shownBlocks.length + shownGaps.length - ended
    );
  });

  it("keeps a Wyckoff event on screen after its box has scrolled out", () => {
    const model: StructureStudiesModel = {
      barCount: 30,
      harmonicFib: null,
      liquiditySweep: null,
      mtfStructure: null,
      multiOscDiv: null,
      smcObFvg: null,
      wyckoff: {
        events: [{ barIndex: 20, kind: "LPS", price: 110, timestamp: 0 }],
        phase: "E",
        range: {
          endIndex: 17,
          midpoint: 107,
          resistance: 114,
          startIndex: 4,
          support: 100,
        },
        schematic: "accumulation",
        tradingAuthority: false,
      },
    };
    const figures = structureStudiesFigures(
      structureStudiesOverlayData(
        {
          badgeRow: 0,
          model,
          selection: { ...DEFAULT_STRUCTURE_STUDIES, wyckoff: true },
        },
        PALETTE,
        2
      ),
      { height: 420, width: 960 },
      axis(10, -175),
      axis(-2, 400)
    );
    expect(figures.some((figure) => figure.type === "rect")).toBe(false);
    expect(
      figures.some(
        (figure) =>
          figure.type === "text" &&
          figure.attrs.text === "LPS" &&
          figure.attrs.x === 25
      )
    ).toBe(true);
  });

  it("never draws one label over another", () => {
    const candles = randomCandles(250);
    const model = computeStructureStudies(candles, ALL_ON);
    if (model === null) throw new Error("Expected a structure model");
    const boxes = structureStudiesFigures(
      structureStudiesOverlayData(
        { badgeRow: 0, model, selection: ALL_ON },
        PALETTE,
        2
      ),
      { height: 420, width: 960 },
      axis(8, -1100),
      axis(-6, 900)
    )
      .filter((figure) => figure.type === "text")
      .map(({ attrs }) => {
        const width = attrs.text.length * 5.8 + 10;
        const left =
          attrs.align === "left"
            ? attrs.x
            : attrs.align === "right"
              ? attrs.x - width
              : attrs.x - width / 2;
        return { left, right: left + width, text: attrs.text, y: attrs.y };
      });
    expect(boxes.length).toBeGreaterThan(15);
    const overlaps = boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter(
          (b) =>
            Math.abs(a.y - b.y) < 15 && a.left < b.right && b.left < a.right
        )
        .map((b) => `${a.text} / ${b.text}`)
    );
    expect(overlaps).toEqual([]);
  });

  it("moves the summary badge below the badges that are already shown", () => {
    const selection = { ...DEFAULT_STRUCTURE_STUDIES, mtfStructure: true };
    const model = computeStructureStudies(makeCandles(60), selection);
    if (model === null) throw new Error("Expected a structure model");
    const badgeY = (badgeRow: number) =>
      structureStudiesFigures(
        structureStudiesOverlayData({ badgeRow, model, selection }, PALETTE, 2),
        { height: 420, width: 960 },
        axis(10),
        axis(-2, 400)
      )
        .filter((figure) => figure.type === "text")
        .find((figure) => figure.attrs.text.startsWith("MTF 1h"))?.attrs.y;
    expect((badgeY(2) ?? 0) - (badgeY(0) ?? 0)).toBe(44);
  });

  it("stacks labels of one bar and drops right-edge labels that would overlap", () => {
    const point = { barIndex: 10, price: 100, timestamp: 0 };
    const sweep = {
      ...point,
      closePrice: 101,
      direction: "bullish",
      equalLevel: false,
      levelPrice: 101,
      poolId: "p",
      quality: "standard",
      wickPrice: 100,
    } as const;
    const zone = {
      confluenceCount: 2,
      high: 101,
      low: 100,
      ratios: ["0.618"],
      startIndex: 1,
    };
    const model: StructureStudiesModel = {
      barCount: 20,
      harmonicFib: {
        confluenceZones: [
          { ...zone, id: "a", price: 100 },
          { ...zone, id: "b", price: 101 },
          { ...zone, id: "c", price: 140 },
        ],
        patterns: [],
        tradingAuthority: false,
      },
      liquiditySweep: {
        pools: [],
        sweeps: [
          { ...sweep, id: "s1" },
          { ...sweep, id: "s2" },
        ],
        tradingAuthority: false,
        unsweptBuySideCount: 0,
        unsweptSellSideCount: 0,
      },
      mtfStructure: null,
      multiOscDiv: null,
      smcObFvg: null,
      wyckoff: null,
    };
    const labels = structureStudiesFigures(
      structureStudiesOverlayData(
        { badgeRow: 0, model, selection: ALL_ON },
        PALETTE,
        2
      ),
      { height: 420, width: 960 },
      axis(10),
      axis(-2, 400)
    ).filter((figure) => figure.type === "text");
    const ys = (text: string) =>
      labels
        .filter((figure) => figure.attrs.text.startsWith(text))
        .map((figure) => figure.attrs.y);
    expect(ys("SWP")).toEqual([213, 228]);
    // Zones at 100 and 101 are 2 px apart: only the first one is labelled.
    expect(ys("Fib")).toEqual([200, 120]);
  });
});
