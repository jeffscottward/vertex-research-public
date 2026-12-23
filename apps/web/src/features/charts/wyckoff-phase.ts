import {
  allFiniteCandles,
  atrAt,
  atrValues,
  itemAt,
  medianBarRange,
  positiveVolume,
  type StructureBar,
} from "./structure-primitives.ts";

// Study #7: Wyckoff Phase Mapper (quants.md #7).
// Maps Accumulation / Distribution trading ranges, schematic events
// (SC/BC, AR, ST, Spring/UTAD, SOS/SOW, LPS/LPSY), and Phase A–E.
// Display & research only: never trading authority or order inputs.

export type WyckoffSchematic = "accumulation" | "distribution" | "none";
export type WyckoffPhase = "A" | "B" | "C" | "D" | "E" | "none";
export type WyckoffEventKind =
  | "SC"
  | "BC"
  | "AR"
  | "ST"
  | "Spring"
  | "UTAD"
  | "SOS"
  | "SOW"
  | "LPS"
  | "LPSY";

export type WyckoffEvent = Readonly<{
  kind: WyckoffEventKind;
  barIndex: number;
  timestamp: number;
  price: number;
}>;

export type WyckoffTradingRange = Readonly<{
  startIndex: number;
  endIndex: number;
  support: number;
  resistance: number;
  midpoint: number;
}>;

export type WyckoffPhaseResult = Readonly<{
  tradingAuthority: false;
  schematic: WyckoffSchematic;
  phase: WyckoffPhase;
  range: WyckoffTradingRange | null;
  events: readonly WyckoffEvent[];
}>;

export type WyckoffOptions = Readonly<{
  maxLookbackBars?: number;
}>;

const emptyResult = (): WyckoffPhaseResult => ({
  events: [],
  phase: "none",
  range: null,
  schematic: "none",
  tradingAuthority: false,
});

const findExtremeIndex = (
  candles: readonly StructureBar[],
  start: number,
  end: number,
  kind: "high" | "low"
): number => {
  let bestIndex = start;
  let bestPrice =
    kind === "high" ? itemAt(candles, start).high : itemAt(candles, start).low;
  for (let i = start + 1; i <= end; i += 1) {
    const bar = itemAt(candles, i);
    const val = kind === "high" ? bar.high : bar.low;
    if (kind === "high" ? val > bestPrice : val < bestPrice) {
      bestPrice = val;
      bestIndex = i;
    }
  }
  return bestIndex;
};

const eventAt = (
  candles: readonly StructureBar[],
  kind: WyckoffEventKind,
  barIndex: number,
  useHigh: boolean
): WyckoffEvent => {
  const bar = itemAt(candles, barIndex);
  return {
    barIndex,
    kind,
    price: useHigh ? bar.high : bar.low,
    timestamp: bar.timestamp,
  };
};

const determinePhase = (
  candles: readonly StructureBar[],
  schematic: "accumulation" | "distribution",
  range: WyckoffTradingRange,
  hasSt: boolean,
  hasPhaseC: boolean,
  breakoutIndex: number | null
): WyckoffPhase => {
  if (breakoutIndex !== null) {
    const lastBar = itemAt(candles, candles.length - 1);
    const holdsBreakoutSide =
      schematic === "accumulation"
        ? lastBar.close >= range.midpoint
        : lastBar.close <= range.midpoint;
    if (holdsBreakoutSide) {
      const tailCount = candles.length - 1 - breakoutIndex;
      if (tailCount >= 2) {
        const prevBar = itemAt(candles, candles.length - 2);
        const sustained =
          schematic === "accumulation"
            ? lastBar.close > range.resistance &&
              prevBar.close > range.resistance
            : lastBar.close < range.support && prevBar.close < range.support;
        if (sustained) return "E";
      }
      return "D";
    }
  }
  if (hasPhaseC) return "C";
  if (hasSt) return "B";
  return "A";
};

const mapAccumulation = (
  candles: readonly StructureBar[],
  windowStart: number,
  scIndex: number
): WyckoffPhaseResult => {
  const lastIndex = candles.length - 1;
  const arSearchEnd = Math.min(
    lastIndex,
    scIndex + Math.max(4, Math.floor((lastIndex - scIndex) * 0.45))
  );
  const arIndex = findExtremeIndex(candles, scIndex + 1, arSearchEnd, "high");
  const support = itemAt(candles, scIndex).low;
  const resistance = itemAt(candles, arIndex).high;
  const height = resistance - support;
  if (height <= 0) return emptyResult();
  const events: WyckoffEvent[] = [
    eventAt(candles, "SC", scIndex, false),
    eventAt(candles, "AR", arIndex, true),
  ];

  const scVol = positiveVolume(itemAt(candles, scIndex).volume);
  let stIndex: number | null = null;
  let springIndex: number | null = null;
  let sosIndex: number | null = null;
  let lpsIndex: number | null = null;

  for (let i = arIndex + 1; i <= lastIndex; i += 1) {
    const bar = itemAt(candles, i);
    if (
      springIndex === null &&
      sosIndex === null &&
      bar.low < support &&
      bar.close >= support
    ) {
      springIndex = i;
      events.push(eventAt(candles, "Spring", i, false));
      continue;
    }
    if (
      stIndex === null &&
      sosIndex === null &&
      bar.low >= support &&
      bar.low <= support + height * 0.25 &&
      bar.close >= support &&
      (scVol === 0 || positiveVolume(bar.volume) <= scVol * 1.15)
    ) {
      stIndex = i;
      events.push(eventAt(candles, "ST", i, false));
      continue;
    }
    if (sosIndex === null && bar.close > resistance) {
      sosIndex = i;
      events.push(eventAt(candles, "SOS", i, true));
      continue;
    }
    if (
      sosIndex !== null &&
      lpsIndex === null &&
      bar.low <= resistance + height * 0.15 &&
      bar.low >= support + height * 0.5 &&
      bar.close >= bar.open
    ) {
      lpsIndex = i;
      events.push(eventAt(candles, "LPS", i, false));
    }
  }

  const range: WyckoffTradingRange = {
    endIndex: lastIndex,
    midpoint: (support + resistance) / 2,
    resistance,
    startIndex: Math.max(windowStart, scIndex),
    support,
  };
  const phase = determinePhase(
    candles,
    "accumulation",
    range,
    stIndex !== null,
    springIndex !== null,
    sosIndex
  );
  return {
    events,
    phase,
    range,
    schematic: "accumulation",
    tradingAuthority: false,
  };
};

const mapDistribution = (
  candles: readonly StructureBar[],
  windowStart: number,
  bcIndex: number
): WyckoffPhaseResult => {
  const lastIndex = candles.length - 1;
  const arSearchEnd = Math.min(
    lastIndex,
    bcIndex + Math.max(4, Math.floor((lastIndex - bcIndex) * 0.45))
  );
  const arIndex = findExtremeIndex(candles, bcIndex + 1, arSearchEnd, "low");
  const resistance = itemAt(candles, bcIndex).high;
  const support = itemAt(candles, arIndex).low;
  const height = resistance - support;
  if (height <= 0) return emptyResult();
  const events: WyckoffEvent[] = [
    eventAt(candles, "BC", bcIndex, true),
    eventAt(candles, "AR", arIndex, false),
  ];

  const bcVol = positiveVolume(itemAt(candles, bcIndex).volume);
  let stIndex: number | null = null;
  let utadIndex: number | null = null;
  let sowIndex: number | null = null;
  let lpsyIndex: number | null = null;

  for (let i = arIndex + 1; i <= lastIndex; i += 1) {
    const bar = itemAt(candles, i);
    if (
      utadIndex === null &&
      sowIndex === null &&
      bar.high > resistance &&
      bar.close <= resistance
    ) {
      utadIndex = i;
      events.push(eventAt(candles, "UTAD", i, true));
      continue;
    }
    if (
      stIndex === null &&
      sowIndex === null &&
      bar.high <= resistance &&
      bar.high >= resistance - height * 0.25 &&
      bar.close <= resistance &&
      (bcVol === 0 || positiveVolume(bar.volume) <= bcVol * 1.15)
    ) {
      stIndex = i;
      events.push(eventAt(candles, "ST", i, true));
      continue;
    }
    if (sowIndex === null && bar.close < support) {
      sowIndex = i;
      events.push(eventAt(candles, "SOW", i, false));
      continue;
    }
    if (
      sowIndex !== null &&
      lpsyIndex === null &&
      bar.high >= support - height * 0.15 &&
      bar.high <= resistance - height * 0.5 &&
      bar.close <= bar.open
    ) {
      lpsyIndex = i;
      events.push(eventAt(candles, "LPSY", i, true));
    }
  }

  const range: WyckoffTradingRange = {
    endIndex: lastIndex,
    midpoint: (support + resistance) / 2,
    resistance,
    startIndex: Math.max(windowStart, bcIndex),
    support,
  };
  const phase = determinePhase(
    candles,
    "distribution",
    range,
    stIndex !== null,
    utadIndex !== null,
    sowIndex
  );
  return {
    events,
    phase,
    range,
    schematic: "distribution",
    tradingAuthority: false,
  };
};

export const detectWyckoffPhase = (
  candles: readonly StructureBar[],
  options: WyckoffOptions = {}
): WyckoffPhaseResult => {
  if (!allFiniteCandles(candles) || candles.length < 16) return emptyResult();

  const maxLookback = Math.max(16, Math.trunc(options.maxLookbackBars ?? 160));
  const windowStart = Math.max(0, candles.length - maxLookback);
  const windowLen = candles.length - windowStart;
  const climaxEnd = windowStart + Math.floor(windowLen * 0.55);

  const atrSeries = atrValues(candles, 14);
  const fallbackRange = medianBarRange(candles);
  const scale = atrAt(atrSeries, climaxEnd, fallbackRange);
  if (scale <= 0) return emptyResult();

  const startClose = itemAt(candles, windowStart).close;
  const scIndex = findExtremeIndex(candles, windowStart + 1, climaxEnd, "low");
  const bcIndex = findExtremeIndex(candles, windowStart + 1, climaxEnd, "high");
  const dropIntoSc = startClose - itemAt(candles, scIndex).low;
  const rallyIntoBc = itemAt(candles, bcIndex).high - startClose;

  if (dropIntoSc >= scale * 1.5 && dropIntoSc >= rallyIntoBc) {
    return mapAccumulation(candles, windowStart, scIndex);
  }
  if (rallyIntoBc >= scale * 1.5 && rallyIntoBc > dropIntoSc) {
    return mapDistribution(candles, windowStart, bcIndex);
  }
  return emptyResult();
};
