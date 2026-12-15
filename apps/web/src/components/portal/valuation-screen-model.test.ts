import type { ValuationScreenRow } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import { labValuationRow } from "../../lab/fixtures/lenses.ts";
import {
  compareRows,
  dataDates,
  formatCap,
  formatPercent,
  formatRatio,
  newYorkDate,
  peerView,
  ruleSummary,
  uniqueSymbols,
  type ValuationRowState,
} from "./valuation-screen-model.ts";

const base = labValuationRow("AAA");
const row = (overrides: Partial<ValuationScreenRow>): ValuationScreenRow => ({
  ...base,
  ...overrides,
});
const pass = base.rules.map((rule) => ({ ...rule, status: "pass" as const }));

describe("valuation screen formats", () => {
  it("prints ratios, percents and market caps", () => {
    expect(formatRatio(null)).toBe("no data");
    expect(formatRatio(1.234)).toBe("1.23");
    expect(formatPercent(null)).toBe("no data");
    expect(formatPercent(0.123)).toBe("12.3%");
    expect(formatPercent(0.123, true)).toBe("+12.3%");
    expect(formatPercent(-0.05, true)).toBe("-5.0%");
    expect(formatCap(null)).toBe("no data");
    expect(formatCap(4.8e9)).toBe("$4.8B");
    expect(formatCap(950e6)).toBe("$950M");
  });

  it("names the failed and unknown rules and the data notes", () => {
    expect(ruleSummary(row({ rules: pass }))).toBe("All four rules pass");
    expect(
      ruleSummary(
        row({ longTermDebt: 0, longTermDebtReported: false, rules: pass })
      )
    ).toBe("All four rules pass; no debt reported");
    const statuses = ["fail", "noData", "pass", "pass"] as const;
    expect(
      ruleSummary(
        row({
          longTermDebt: 0,
          longTermDebtReported: false,
          nonUsdFiler: true,
          rules: pass.map((rule, index) => ({
            ...rule,
            status: statuses[index] ?? "pass",
          })),
        })
      )
    ).toBe(
      "fails P/S < 2; no data for LT debt/equity < 0.5; reports mainly in another currency; no debt reported"
    );
  });

  it("lists the data dates it has", () => {
    expect(dataDates(row({}))).toBe(
      "price 2026-12-14, TTM to 2026-09-30, balance 2026-09-30"
    );
    expect(
      dataDates(row({ balanceDate: null, priceAsOf: null, ttmThrough: null }))
    ).toBe("");
  });

  it("keeps the first copy of each symbol in upper case", () => {
    expect(
      uniqueSymbols([
        ["ko", "PEP"],
        ["KO", "CAKE"],
      ])
    ).toEqual(["KO", "PEP", "CAKE"]);
  });

  it("gives the New York date", () => {
    expect(newYorkDate(new Date("2026-12-15T03:00:00Z"))).toBe("2026-12-14");
    expect(newYorkDate(new Date("2026-12-15T06:00:00Z"))).toBe("2026-12-15");
  });
});

describe("valuation screen peer order", () => {
  it("sorts full before wide, then return, unknown return last, then symbol", () => {
    const rows = [
      row({ list: "wide", return1y: 0.9, symbol: "W" }),
      row({ list: "full", return1y: null, symbol: "N" }),
      row({ list: "full", return1y: 0.1, symbol: "B" }),
      row({ list: "full", return1y: 0.1, symbol: "A" }),
      row({ list: "undecided", return1y: 0.5, symbol: "U" }),
      row({ list: "outside", return1y: 0.5, symbol: "O" }),
    ].sort(compareRows);
    expect(rows.map((item) => item.symbol)).toEqual([
      "A",
      "B",
      "N",
      "W",
      "O",
      "U",
    ]);
    const known = row({ list: "full", return1y: 0, symbol: "K" });
    const missing = row({ list: "full", return1y: null, symbol: "M" });
    expect(compareRows(missing, known)).toBeGreaterThan(0);
    expect(compareRows(known, missing)).toBeLessThan(0);
  });

  it("counts pending, failed and loaded rows and filters to full and wide", () => {
    const states = new Map<string, ValuationRowState>([
      ["F", { row: row({ list: "full", symbol: "F" }), type: "ready" }],
      ["O", { row: row({ list: "outside", symbol: "O" }), type: "ready" }],
      ["E", { message: "down", retryable: true, type: "error" }],
      ["L", { type: "loading" }],
    ]);
    const view = peerView(["F", "O", "E", "L", "X"], states, false);
    expect(view.counts).toEqual({ failed: 1, loaded: 2, pending: 2 });
    expect(view.ready.map((item) => item.symbol)).toEqual(["F"]);
    expect(view.failed).toEqual([["E", "down", true]]);
    expect(
      peerView(["F", "O"], states, true).ready.map((item) => item.symbol)
    ).toEqual(["F", "O"]);
  });
});
