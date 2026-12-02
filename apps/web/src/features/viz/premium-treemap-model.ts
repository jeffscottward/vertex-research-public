// What: Pure squarified treemap layout model for O24 Premium by ticker map.
// Sizes each ticker tile proportionally by total option premium and colors bullish (green)
// vs bearish (red) with opacity scaled by directional conviction, matching mocks/O24.svg.

import type { SmartMoneyRankingRow } from "@darkfactory/api";

import { formatCompactUsd } from "./chart-palette.ts";

export const TREEMAP_WIDTH = 560;
export const TREEMAP_HEIGHT = 260;
const PAD = 6;
const TILE_GAP = 3;
const MAX_TILES = 18;

export type TreemapTile = Readonly<{
  bearishLabel: string;
  bullishLabel: string;
  bullishPct: number;
  direction: "bullish" | "bearish";
  height: number;
  netLabel: string;
  opacity: number;
  premium: number;
  premiumLabel: string;
  showPremium: boolean;
  showTicker: boolean;
  ticker: string;
  width: number;
  x: number;
  y: number;
}>;

export type PremiumTreemapModel = Readonly<{
  omittedCount: number;
  tiles: readonly TreemapTile[];
  totalPremiumLabel: string;
}>;

interface Rect {
  readonly height: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

interface WeightedRow {
  readonly area: number;
  readonly row: SmartMoneyRankingRow;
}

const worstAspectRatio = (
  areas: readonly number[],
  shortSide: number
): number => {
  const sum = areas.reduce((acc, value) => acc + value, 0);
  const maxArea = Math.max(...areas);
  const minArea = Math.min(...areas);
  const sideSq = shortSide * shortSide;
  const sumSq = sum * sum;
  return Math.max((sideSq * maxArea) / sumSq, sumSq / (sideSq * minArea));
};

const layoutStrip = (
  items: readonly WeightedRow[],
  rect: Rect,
  horizontal: boolean
): Readonly<{
  placed: Array<{ rect: Rect; row: SmartMoneyRankingRow }>;
  remaining: Rect;
}> => {
  const sum = items.reduce((acc, item) => acc + item.area, 0);
  const placed: Array<{ rect: Rect; row: SmartMoneyRankingRow }> = [];
  if (horizontal) {
    // Strip along the left edge (vertical stack of tiles)
    const stripW = sum / rect.height;
    let cursorY = rect.y;
    for (const item of items) {
      const h = item.area / stripW;
      placed.push({
        rect: { height: h, width: stripW, x: rect.x, y: cursorY },
        row: item.row,
      });
      cursorY += h;
    }
    return {
      placed,
      remaining: {
        height: rect.height,
        width: Math.max(0, rect.width - stripW),
        x: rect.x + stripW,
        y: rect.y,
      },
    };
  }
  // Strip along the top edge (horizontal row of tiles)
  const stripH = sum / rect.width;
  let cursorX = rect.x;
  for (const item of items) {
    const w = item.area / stripH;
    placed.push({
      rect: { height: stripH, width: w, x: cursorX, y: rect.y },
      row: item.row,
    });
    cursorX += w;
  }
  return {
    placed,
    remaining: {
      height: Math.max(0, rect.height - stripH),
      width: rect.width,
      x: rect.x,
      y: rect.y + stripH,
    },
  };
};

const squarify = (
  items: readonly WeightedRow[],
  bounds: Rect
): Array<{ rect: Rect; row: SmartMoneyRankingRow }> => {
  const output: Array<{ rect: Rect; row: SmartMoneyRankingRow }> = [];
  let remaining = bounds;
  let index = 0;

  while (index < items.length) {
    const horizontal = remaining.width >= remaining.height;
    const shortSide = horizontal ? remaining.height : remaining.width;
    const strip: WeightedRow[] = [items[index] as WeightedRow];
    index += 1;

    while (index < items.length) {
      const next = items[index] as WeightedRow;
      const currentWorst = worstAspectRatio(
        strip.map((item) => item.area),
        shortSide
      );
      const nextWorst = worstAspectRatio(
        [...strip.map((item) => item.area), next.area],
        shortSide
      );
      if (nextWorst <= currentWorst) {
        strip.push(next);
        index += 1;
      } else {
        break;
      }
    }

    const laidOut = layoutStrip(strip, remaining, horizontal);
    output.push(...laidOut.placed);
    remaining = laidOut.remaining;
  }

  return output;
};

export const toPremiumTreemapModel = (
  rows: readonly SmartMoneyRankingRow[]
): PremiumTreemapModel | null => {
  const positive = rows
    .filter((row) => Number.isFinite(row.premium) && row.premium > 0)
    .sort((a, b) => b.premium - a.premium || a.ticker.localeCompare(b.ticker));
  if (positive.length === 0) return null;

  const shown = positive.slice(0, MAX_TILES);
  const omittedCount = positive.length - shown.length;
  const totalShownPremium = shown.reduce((sum, row) => sum + row.premium, 0);
  const totalAllPremium = positive.reduce((sum, row) => sum + row.premium, 0);

  const innerW = TREEMAP_WIDTH - PAD * 2;
  const innerH = TREEMAP_HEIGHT - PAD * 2;
  const totalArea = innerW * innerH;

  const weighted: WeightedRow[] = shown.map((row) => ({
    area: (row.premium / totalShownPremium) * totalArea,
    row,
  }));

  const laidOut = squarify(weighted, {
    height: innerH,
    width: innerW,
    x: PAD,
    y: PAD,
  });

  const tiles: TreemapTile[] = laidOut.map(({ rect, row }) => {
    const x = Number((rect.x + TILE_GAP / 2).toFixed(1));
    const y = Number((rect.y + TILE_GAP / 2).toFixed(1));
    const width = Number(Math.max(4, rect.width - TILE_GAP).toFixed(1));
    const height = Number(Math.max(4, rect.height - TILE_GAP).toFixed(1));
    const conviction = Math.min(1, Math.abs(row.netPremium) / row.premium);
    const directionalTotal = row.bullishPremium + row.bearishPremium;
    const bullishPct =
      directionalTotal > 0
        ? Math.round((row.bullishPremium / directionalTotal) * 100)
        : 50;
    const direction: "bullish" | "bearish" =
      row.netPremium >= 0 ? "bullish" : "bearish";

    return {
      bearishLabel: formatCompactUsd(row.bearishPremium),
      bullishLabel: formatCompactUsd(row.bullishPremium),
      bullishPct,
      direction,
      height,
      netLabel: `${row.netPremium >= 0 ? "+" : ""}${formatCompactUsd(row.netPremium)}`,
      opacity: Number((0.42 + conviction * 0.23).toFixed(2)),
      premium: row.premium,
      premiumLabel: formatCompactUsd(row.premium),
      showPremium: width >= 54 && height >= 36,
      showTicker: width >= 38 && height >= 20,
      ticker: row.ticker,
      width,
      x,
      y,
    };
  });

  return {
    omittedCount,
    tiles,
    totalPremiumLabel: formatCompactUsd(totalAllPremium),
  };
};
