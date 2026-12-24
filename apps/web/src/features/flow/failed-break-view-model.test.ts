import { readFileSync } from "node:fs";
import type { FlowFailedBreaks } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  labFlowFailedBreaks,
  labFlowLiquidityHeatmap,
} from "../../lab/fixtures/flow.ts";
import {
  FAILED_BREAK_VERDICT,
  failedBreakMarks,
  failedBreakRows,
  failedBreakStatusLine,
  failedBreakVerdictLine,
  hasFailedBreaks,
} from "./failed-break-view-model.ts";
import { buildLiquidityHeatmapPlot } from "./liquidity-heatmap-view-model.ts";

const heatmap = labFlowLiquidityHeatmap("NQ", 60);
const plot = buildLiquidityHeatmapPlot(heatmap);
const breaks = labFlowFailedBreaks();
const [first, high, low] = breaks.signals as [
  FlowFailedBreaks["signals"][number],
  FlowFailedBreaks["signals"][number],
  FlowFailedBreaks["signals"][number],
];
const withSignals = (
  ...signals: FlowFailedBreaks["signals"]
): FlowFailedBreaks => ({ ...breaks, signals });

describe("failed-break view-model", () => {
  it("covers the pages that show the NQ future", () => {
    expect(
      ["SPY", "ES", "QQQ", "NQ"].map((symbol) =>
        hasFailedBreaks(symbol as "NQ")
      )
    ).toEqual([false, false, true, true]);
  });

  it("lists every signal newest first in words about price", () => {
    const rows = failedBreakRows(breaks);
    expect(rows.map((row) => [row.pattern, row.level, row.up])).toEqual([
      ["Back above low", "Session low", true],
      ["Back below high", "Previous day high + Session high", false],
      ["Back above low", "Session low", true],
    ]);
    expect(rows[0]).toMatchObject({
      close: "20,633.25",
      extreme: "20,630.75",
      levelPrice: "20,632.00",
      provisional: true,
      time: "3:45 PM EDT",
    });
    expect(JSON.stringify(rows)).not.toMatch(/\b(buy|sell|long|short)\b/iu);
  });

  it("draws a triangle at the close and the level line inside the window", () => {
    const marks = failedBreakMarks(
      heatmap,
      plot,
      withSignals(first, { ...low, provisional: false })
    );
    expect(marks).toHaveLength(1);
    const [mark] = marks;
    expect(mark).toMatchObject({ key: low.t, provisional: false, up: true });
    expect(mark?.label).toBe(
      "Back above low: Session low 20,632.00, extreme 20,630.75, closed 20,633.25 at 3:45 PM EDT"
    );
    const [tip, right] = (mark?.points ?? "")
      .split(" ")
      .map((point) => point.split(",").map(Number)) as [number[], number[]];
    expect(tip[1]).toBeLessThan(right[1] as number);
    expect(mark?.line?.x2).toBe(tip[0]);
    expect(mark?.line?.x1).toBeLessThan(mark?.line?.x2 as number);
    expect(mark?.line?.x1).toBeGreaterThan(plot.chartX);
  });

  it("points down for a swept high and cuts the line at the left edge", () => {
    const [mark] = failedBreakMarks(
      heatmap,
      plot,
      withSignals({ ...high, extremeAt: first.extremeAt, provisional: true })
    );
    expect(mark?.label).toContain("(provisional)");
    expect(mark?.line?.x1).toBe(plot.chartX);
    const [tip, right] = (mark?.points ?? "")
      .split(" ")
      .map((point) => point.split(",").map(Number)) as [number[], number[]];
    expect(tip[1]).toBeGreaterThan(right[1] as number);
  });

  it("draws nothing off the chart, for another symbol, or without a document", () => {
    const off = failedBreakMarks(
      heatmap,
      plot,
      withSignals({ ...high, close: 30_000 }, { ...high, level: 10_000 })
    );
    expect(off.map((mark) => mark.line)).toEqual([null]);
    const late = new Date(Date.parse(heatmap.axisEnd) + 60_000).toISOString();
    expect(
      failedBreakMarks(heatmap, plot, withSignals({ ...high, t: late }))
    ).toEqual([]);
    expect(
      failedBreakMarks(labFlowLiquidityHeatmap("ES", 60), plot, breaks)
    ).toEqual([]);
    expect(failedBreakMarks(heatmap, plot, null)).toEqual([]);
    expect(
      failedBreakMarks(labFlowLiquidityHeatmap("NQ", 390), plot, breaks)
    ).toEqual([]);
    expect(
      failedBreakMarks({ ...heatmap, priceMax: null }, plot, breaks)
    ).toEqual([]);
  });

  it("says which session is shown and what is missing", () => {
    expect(failedBreakStatusLine(breaks)).toBe(
      "Session 2026-10-30: 3 failed breaks up to 3:59 PM EDT. Provisional rows follow a missing or partly recorded minute. They can be wrong, and they can change if that minute is filled later."
    );
    expect(
      failedBreakStatusLine({
        ...withSignals(high),
        levelNotes: ["contract_roll"],
        minutes: { expected: 390, recorded: 300 },
        state: "partial",
      })
    ).toBe(
      "Session 2026-10-30: 1 failed break up to 3:59 PM EDT. Data is incomplete: 300 of 390 regular minutes stored. The futures contract changed, so levels of the old contract are not used."
    );
    // A short night alone never blames the regular minutes.
    expect(
      failedBreakStatusLine({
        ...withSignals(),
        levelNotes: ["night_incomplete"],
        minutes: { expected: 390, recorded: 390 },
        state: "partial",
      })
    ).toBe(
      "Session 2026-10-30: 0 failed breaks up to 3:59 PM EDT. The night has missing minutes, so the overnight high and low are not used."
    );
    // The shown session is complete, but the tape stopped before a later one.
    const later = { ...withSignals(), laterSession: "2026-11-02" };
    expect(failedBreakStatusLine({ ...later, state: "partial" })).toBe(
      "Session 2026-10-30: 0 failed breaks up to 3:59 PM EDT. No regular minutes are stored for the later session 2026-11-02."
    );
    expect(
      failedBreakStatusLine({ ...later, asOf: null, state: "partial" })
    ).toBe(
      "Session 2026-10-30: no NQ minutes are stored. No regular minutes are stored for the later session 2026-11-02."
    );
    expect(
      failedBreakStatusLine({ ...later, state: "not_a_full_session" })
    ).toMatch(
      /the rule does not run\. No regular minutes are stored for the later session 2026-11-02\.$/u
    );
    const none = { ...withSignals(), asOf: null };
    expect(failedBreakStatusLine({ ...none, state: "partial" })).toBe(
      "Session 2026-10-30: no NQ minutes are stored."
    );
    expect(
      failedBreakStatusLine({ ...none, session: null, state: "empty" })
    ).toBe("No NQ minutes are stored yet.");
    expect(
      failedBreakStatusLine({
        ...none,
        session: "2026-12-24",
        state: "not_a_full_session",
      })
    ).toContain("2026-12-24 is a holiday or a half-day.");
  });

  it("shows the study result only for the tested rules", () => {
    const line = failedBreakVerdictLine(breaks);
    expect(line).toBe(failedBreakVerdictLine(null));
    expect(line).toContain(`Study result: ${FAILED_BREAK_VERDICT.grade}.`);
    expect(line).toContain("A marker is not a trade signal.");
    expect(failedBreakVerdictLine({ rulesVersion: "v0" })).toContain(
      "No study result"
    );
  });

  it("has the numbers of the results table in the spec", () => {
    const spec = readFileSync(
      new URL(
        "../../../../../docs/specs/strategies/failed-break-reversion-nq.md",
        import.meta.url
      ),
      "utf8"
    );
    const row = spec
      .split("\n")
      .find((line) => line.startsWith("| Primary rule |"));
    const cell = ({
      high,
      low,
      mean,
      trades,
    }: (typeof FAILED_BREAK_VERDICT)["periods"][number]) =>
      `${trades} trades, ${mean.toFixed(2)} [${low.toFixed(2)}, ${high.toFixed(2)}]`.replaceAll(
        "-",
        "−"
      );
    expect(row).toBe(
      `| Primary rule | ${FAILED_BREAK_VERDICT.periods.map(cell).join(" | ")} | ${FAILED_BREAK_VERDICT.grade} |`
    );
  });
});
