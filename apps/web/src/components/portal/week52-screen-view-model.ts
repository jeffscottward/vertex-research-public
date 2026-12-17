import type {
  Week52ScreenOutput,
  Week52ScreenRow,
  Week52SortBy,
} from "@darkfactory/api";

// Pure view-model helpers for the 52-week high/low proximity screen on /rotation-matrix.
// Screens stored Postgres 1d market-bar series only. Display and research screening only.

export type Week52SortOption = Readonly<{
  label: string;
  value: Week52SortBy;
}>;

export const WEEK52_SORT_OPTIONS: readonly Week52SortOption[] = Object.freeze([
  { label: "Volume (desc)", value: "volume" },
  { label: "% above 52W low", value: "pctAboveLow" },
  { label: "Nearest 52W high", value: "pctBelowHigh" },
]);

export type Week52FormattedRow = Readonly<{
  asOf: string;
  avgVolume20Text: string;
  closeText: string;
  high52Text: string;
  latestVolumeText: string;
  low52Text: string;
  pctAboveLowText: string;
  pctBelowHighText: string;
  rangePositionText: string;
  symbol: string;
}>;

export const formatWeek52Volume = (volume: number | null): string => {
  if (volume === null) return "Not reported";
  if (volume >= 1_000_000_000) return `${(volume / 1_000_000_000).toFixed(2)}B`;
  if (volume >= 1_000_000) return `${(volume / 1_000_000).toFixed(2)}M`;
  if (volume >= 1000) return `${(volume / 1000).toFixed(1)}K`;
  return volume.toLocaleString("en-US");
};

export const formatWeek52Row = (row: Week52ScreenRow): Week52FormattedRow => ({
  asOf: row.asOf,
  avgVolume20Text: formatWeek52Volume(row.avgVolume20),
  closeText: `$${row.close.toFixed(2)}`,
  high52Text: `$${row.high52.toFixed(2)}`,
  latestVolumeText: formatWeek52Volume(row.latestVolume),
  low52Text: `$${row.low52.toFixed(2)}`,
  pctAboveLowText: `+${row.pctAboveLow.toFixed(1)}%`,
  pctBelowHighText: `-${row.pctBelowHigh.toFixed(1)}%`,
  rangePositionText:
    row.rangePositionPct === null
      ? "Flat range"
      : `${row.rangePositionPct.toFixed(0)}%`,
  symbol: row.symbol,
});

export const week52SummaryLine = (data: Week52ScreenOutput): string => {
  const skipped =
    data.skippedShortSeries > 0
      ? ` · ${data.skippedShortSeries} short/invalid skipped`
      : "";
  const asOf = data.asOf === null ? "no eligible dates" : `as of ${data.asOf}`;
  return `${data.matchedCount} of ${data.universeSize} stored Postgres 1d series matched${skipped} · ${asOf}`;
};

export const parseOptionalPct = (raw: string): number | undefined => {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return undefined;
  return parsed;
};

export const parseMinAboveLow = (raw: string, fallback = 70): number => {
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000) return fallback;
  return parsed;
};
