import { describe, expect, it } from "vitest";

import {
  IBKR_SCANNER_PRESET_INFO,
  IBKR_SCANNER_PRESETS,
  type IbkrScannerItem,
  type IbkrScannerOutput,
} from "../contracts/ibkr-scanner.ts";
import { PickListImportInputSchema } from "../contracts/pick-lists.ts";
import {
  scannerPickList,
  scannerThemes,
  withScanSectors,
} from "./ibkr-scanner-list.ts";

const item = (
  rank: number,
  symbol: string,
  sector: string | null = null
): IbkrScannerItem => ({
  exchange: "NASDAQ",
  industry: null,
  rank,
  sector,
  symbol,
});

const scan = (
  overrides: Partial<IbkrScannerOutput> = {}
): IbkrScannerOutput => ({
  asOf: "2026-12-23T01:30:00.000Z",
  error: null,
  filters: { minPrice: 10, minVolume: 500_000, rows: 50 },
  items: [item(1, "AAA", "Technology"), item(2, "BRK.B")],
  preset: "top-momentum",
  receivedAt: "2026-12-23T01:30:01.000Z",
  scanCode: "TOP_PERC_GAIN",
  ...overrides,
});

describe("withScanSectors", () => {
  it("prefers the stored sector, keeps the IBKR one without it, and leaves an unknown name empty", () => {
    const rows = withScanSectors(
      [
        item(1, "AAA", "Financial"),
        item(2, "BBB", "Energy"),
        item(3, "CCC", "Energy"),
        item(4, "ETF"),
      ],
      [
        { industry: "Banks", sector: "Finance", symbol: "AAA" },
        { industry: null, sector: null, symbol: "BBB" },
      ]
    );
    expect(rows.map((row) => [row.sector, row.industry])).toEqual([
      ["Finance", "Banks"],
      ["Energy", null],
      ["Energy", null],
      [null, null],
    ]);
  });
});

describe("scannerThemes", () => {
  it("orders by count, then name, with rank order inside and unknown sectors last", () => {
    expect(
      scannerThemes([
        item(6, "X1"),
        item(5, "E1", "Energy"),
        item(4, "T2", "Technology"),
        item(3, "X2"),
        item(2, "T1", "Technology"),
        item(1, "B1", "Basic Materials"),
        item(7, "X3"),
      ])
    ).toEqual([
      { sector: "Technology", symbols: ["T1", "T2"] },
      { sector: "Basic Materials", symbols: ["B1"] },
      { sector: "Energy", symbols: ["E1"] },
      { sector: null, symbols: ["X2", "X1", "X3"] },
    ]);
    // The unknown group stays last when it comes first in the scan.
    expect(
      scannerThemes([item(1, "X"), item(2, "E", "Energy")]).map(
        (theme) => theme.sector
      )
    ).toEqual(["Energy", null]);
    expect(scannerThemes([])).toEqual([]);
  });
});

describe("scannerPickList", () => {
  it("dates the list with the New York day and states the scan in the thesis", () => {
    const { input, skipped } = scannerPickList(scan());
    expect(skipped).toEqual([]);
    expect(input).toEqual({
      // 01:30 UTC on the 23rd is still the 22nd in New York.
      asOf: "2026-12-22",
      list: { name: "IBKR scan: Largest gains", slug: "top-momentum" },
      members: [
        {
          rank: 1,
          sector: "Technology",
          symbol: "AAA",
          thesis:
            'IBKR scan "Largest gains" (TOP_PERC_GAIN), rank 1 at 2026-12-23T01:30:00.000Z; price above 10 USD, volume above 500,000. Discovery only.',
        },
        {
          rank: 2,
          symbol: "BRK.B",
          thesis: expect.stringContaining("rank 2"),
        },
      ],
      method: "adapter",
      source: "ibkr-scanner",
      sourceLabel: "IBKR market scanner",
    });
  });

  it("gives a valid pickLists.import input for every preset", () => {
    for (const preset of IBKR_SCANNER_PRESETS) {
      const { scanCode } = IBKR_SCANNER_PRESET_INFO[preset];
      const { input } = scannerPickList(scan({ preset, scanCode }));
      expect(PickListImportInputSchema.safeParse(input).success, preset).toBe(
        true
      );
    }
  });

  it("uses the given rows and names the symbols a pick list does not take", () => {
    const { input, skipped } = scannerPickList(scan(), [
      item(1, "AAA", "Energy"),
      item(2, "ABCDEFGHIJK"),
    ]);
    expect(input?.members.map((member) => member.sector)).toEqual(["Energy"]);
    expect(skipped).toEqual(["ABCDEFGHIJK"]);
  });

  it("gives no list for a scan that did not run or has no usable name", () => {
    expect(
      scannerPickList(scan({ error: "IBKR bridge is disconnected" })).input
    ).toBeNull();
    expect(scannerPickList(scan({ items: [] })).input).toBeNull();
  });
});
