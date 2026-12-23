import { BASKET_MEMBER_SYMBOL_PATTERN } from "../contracts/baskets.ts";
import {
  IBKR_SCANNER_PRESET_INFO,
  type IbkrScannerItem,
  type IbkrScannerOutput,
} from "../contracts/ibkr-scanner.ts";
import type { PickListImportInput } from "../contracts/pick-lists.ts";
import type { ValuationScanSector } from "../contracts/valuation-scan.ts";

// Themes and pick list of one IBKR scan (ibkrMonitor.scanner). Pure: the caller reads the scan and
// the sectors (valuationScan.sectors) and sends the result to pickLists.import. Discovery only: a
// scan rank is not a signal, and a saved list has no order path.

export const IBKR_SCANNER_SOURCE = {
  source: "ibkr-scanner",
  sourceLabel: "IBKR market scanner",
} as const;

/**
 * The sector and industry of each name: the stored valuation scan first, so one sector has one
 * name and maps to its sector ETF; the text IBKR sent only for a name the scan does not have.
 */
export const withScanSectors = (
  items: readonly IbkrScannerItem[],
  sectors: readonly ValuationScanSector[]
): IbkrScannerItem[] => {
  const bySymbol = new Map(sectors.map((row) => [row.symbol, row]));
  return items.map((item) => {
    const stored = bySymbol.get(item.symbol);
    return {
      ...item,
      industry: stored?.industry ?? item.industry,
      sector: stored?.sector ?? item.sector,
    };
  });
};

export type IbkrScannerTheme = Readonly<{
  /** null: neither IBKR nor the stored valuation scan has a sector (for example an ETF). */
  sector: string | null;
  /** Names of the sector, best rank first. */
  symbols: readonly string[];
}>;

/** The scan's names per sector: most names first, then by name; names without a sector last. */
export const scannerThemes = (
  items: readonly IbkrScannerItem[]
): IbkrScannerTheme[] => {
  const groups = new Map<string | null, string[]>();
  for (const { sector, symbol } of items.toSorted(
    (left, right) => left.rank - right.rank
  ))
    groups.set(sector, [...(groups.get(sector) ?? []), symbol]);
  return [...groups]
    .map(([sector, symbols]) => ({ sector, symbols }))
    .toSorted((left, right) => {
      if (left.sector === null) return 1;
      if (right.sector === null) return -1;
      return (
        right.symbols.length - left.symbols.length ||
        left.sector.localeCompare(right.sector)
      );
    });
};

const NY_DATE = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

export type IbkrScannerPickList = Readonly<{
  /** pickLists.import input; null when the scan has no name that a pick list can hold. */
  input: PickListImportInput | null;
  /** Names whose symbol form a pick list does not take. */
  skipped: readonly string[];
}>;

/**
 * One scan as a pick-list snapshot, dated with the New York day of the scan. Each preset is one
 * list, so a second save on the same day replaces that day's snapshot. A scan that did not run
 * gives no list.
 */
export const scannerPickList = (
  scan: IbkrScannerOutput,
  items: readonly IbkrScannerItem[] = scan.items
): IbkrScannerPickList => {
  const { label } = IBKR_SCANNER_PRESET_INFO[scan.preset];
  const listed = (item: IbkrScannerItem) =>
    BASKET_MEMBER_SYMBOL_PATTERN.test(item.symbol);
  const members = items.filter(listed).map((item) => ({
    rank: item.rank,
    ...(item.sector === null ? {} : { sector: item.sector }),
    symbol: item.symbol,
    thesis: `IBKR scan "${label}" (${scan.scanCode}), rank ${item.rank} at ${scan.asOf}; price above ${scan.filters.minPrice} USD, volume above ${scan.filters.minVolume.toLocaleString("en-US")}. Discovery only.`,
  }));
  return {
    input:
      scan.error !== null || members.length === 0
        ? null
        : {
            asOf: NY_DATE.format(new Date(scan.asOf)),
            list: { name: `IBKR scan: ${label}`, slug: scan.preset },
            members,
            method: "adapter",
            ...IBKR_SCANNER_SOURCE,
          },
    skipped: items.filter((item) => !listed(item)).map((item) => item.symbol),
  };
};
