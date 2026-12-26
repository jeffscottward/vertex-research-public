import type { BacktestCombo, ComboEdge } from "@darkfactory/api";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { labCombo } from "../../lab/fixtures/backtest-lab.ts";
import {
  ComboAlignmentNote,
  ComboEdgeTable,
} from "./portfolio-combos-edge.tsx";

const combo = labCombo({
  deposit: 1000,
  slots: [
    { runId: "lab-run-1", weight: 0.5 },
    { runId: "lab-run-2", weight: 0.5 },
  ],
});
const withEdge = (
  edge: ComboEdge | undefined,
  overrides: Partial<BacktestCombo> = {}
): BacktestCombo => {
  const { edge: _dropped, ...slot } = combo
    .slots[0] as BacktestCombo["slots"][number];
  return {
    ...combo,
    ...overrides,
    slots: [edge === undefined ? slot : { ...slot, edge }],
  };
};
const textOf = (value: BacktestCombo): string =>
  renderToStaticMarkup(<ComboEdgeTable combo={value} />)
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ");
const unknown: ComboEdge = {
  benchmark: null,
  combined: null,
  reason: "no-benchmark",
  verdict: "insufficient",
  worstMarket: null,
};

describe("ComboEdgeTable", () => {
  it("shows beta, both alphas, the worst market periods and the result", () => {
    const text = textOf(combo);
    expect(text).toContain("Passes screen 0.18 6.40% (t 3.4)");
    expect(text).toContain("782 returns, 15.0 years 5.80% (t 3.1)");
    expect(text).toContain("-0.60% SPY -4.30%, 79 periods");
    expect(text).toContain("No edge");
    expect(text).toContain("does not authorize a trade");
  });

  it("states why a result is missing", () => {
    for (const [reason, wording] of [
      ["no-benchmark", "No market prices."],
      ["different-dates", "Runs stored different days."],
      ["too-short", "Fewer than 60 shared returns or 3 shared years."],
      ["flat", "A series never moves."],
    ] as const) {
      const text = textOf(withEdge({ ...unknown, reason }));
      expect(text).toContain("Not enough data");
      expect(text).toContain(wording);
      expect(text).toContain("Not computed");
    }
    expect(
      textOf(
        withEdge(unknown, {
          benchmark: { reason: "Daily series down", symbol: "SPY" },
        })
      )
    ).toContain("Daily series down");
  });

  it("handles a run without other runs and an exact fit", () => {
    const text = textOf(
      withEdge({
        ...unknown,
        benchmark: {
          alphaPerYear: 0.01,
          beta: 1,
          observations: 100,
          tStat: null,
          years: 4,
        },
        reason: null,
        verdict: "unproven",
      })
    );
    expect(text).toContain("Unproven");
    expect(text).toContain("1.00% (exact fit)");
    expect(text).toContain("No other run");
  });

  it("shows nothing for an answer without the edge test", () => {
    const { benchmark: _dropped, ...old } = combo;
    expect(renderToStaticMarkup(<ComboEdgeTable combo={old} />)).toBe("");
    expect(textOf(withEdge(undefined))).not.toContain("Passes screen");
  });
});

describe("ComboAlignmentNote", () => {
  it("names the method and the fewest returns", () => {
    const observations = [
      [300, 185],
      [185, 400],
    ];
    expect(
      renderToStaticMarkup(
        <ComboAlignmentNote
          combo={{ ...combo, correlationObservations: observations }}
        />
      )
    ).toContain(
      "the days that both runs stored. Fewest returns behind a cell: 185."
    );
    expect(
      renderToStaticMarkup(
        <ComboAlignmentNote combo={{ ...combo, alignment: "month-end" }} />
      )
    ).toContain("month-end values");
  });

  it("shows nothing for an answer of an older server", () => {
    const { alignment: _first, ...noAlignment } = combo;
    const { correlationObservations: _second, ...noCounts } = combo;
    for (const old of [noAlignment, noCounts])
      expect(renderToStaticMarkup(<ComboAlignmentNote combo={old} />)).toBe("");
  });
});
