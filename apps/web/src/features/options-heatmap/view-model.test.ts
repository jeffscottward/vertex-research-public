import type {
  GreekHeatmapMetricData,
  GreekHeatmapOutput,
} from "@darkfactory/api";
import { describe, expect, it } from "vitest";
import {
  buildHeatmapGridView,
  cellBackground,
  filterGreekHeatmapByScope,
  formatDistancePct,
  formatExpiryShort,
  formatExposure,
  formatExposureFull,
  formatPrice,
  formatStrike,
  GREEK_HEATMAP_EXPIRY_SCOPE_LABELS,
  GREEK_HEATMAP_EXPIRY_SCOPES,
  GREEK_HEATMAP_TABS,
  nextTabIndex,
} from "./view-model.ts";

const baseMetric = (
  overrides: Partial<GreekHeatmapMetricData> = {}
): GreekHeatmapMetricData => ({
  expiryTotals: [1_500_000, -500_000],
  grandTotal: 1_000_000,
  marks: {
    callWall: 610,
    flip: 602.5,
    kingStrike: 610,
    putWall: 595,
  },
  message: null,
  rows: [
    { strike: 610, total: 2_400_000, values: [2_000_000, 400_000] },
    { strike: 605, total: 300_000, values: [300_000, null] },
    { strike: 600, total: -100_000, values: [-50_000, -50_000] },
    { strike: 595, total: -1_600_000, values: [-750_000, -850_000] },
  ],
  status: "ok",
  ...overrides,
});

const sampleOutput = (
  overrides: Partial<GreekHeatmapOutput> = {}
): GreekHeatmapOutput => ({
  expiries: [
    { dte: 1, expiry: "2026-11-23" },
    { dte: 28, expiry: "2026-12-20" },
  ],
  message: null,
  metrics: {
    charm: baseMetric({
      marks: { callWall: 605, flip: null, kingStrike: 605, putWall: 595 },
    }),
    dex: baseMetric({
      marks: { callWall: 610, flip: null, kingStrike: 610, putWall: null },
    }),
    gex: baseMetric(),
    lambda: baseMetric({
      expiryTotals: [8.4, -3.2],
      grandTotal: 4.1,
      marks: { callWall: 610, flip: null, kingStrike: 610, putWall: 595 },
      rows: [
        { strike: 610, total: 14.2, values: [16.4, 12.0] },
        { strike: 605, total: 8.5, values: [8.5, null] },
        { strike: 600, total: -1.5, values: [-1.0, -2.0] },
        { strike: 595, total: -9.6, values: [-11.2, -8.0] },
      ],
    }),
    vex: baseMetric({
      marks: { callWall: 610, flip: null, kingStrike: 610, putWall: 595 },
    }),
    volumeGex: baseMetric({
      marks: { callWall: 605, flip: 600, kingStrike: 605, putWall: 595 },
    }),
  },
  notes: ["Research view only."],
  rateLimited: false,
  receivedAt: "2026-11-22T15:00:00.000Z",
  retryAfterSeconds: null,
  source: "quantdata",
  spot: 604.2,
  status: "ok",
  symbol: "SPY",
  ...overrides,
});

describe("greek heatmap formatting helpers", () => {
  it("formats compact and full signed exposure values across scales", () => {
    expect(formatExposure(null)).toBe("");
    expect(formatExposure(0)).toBe("$0");
    expect(formatExposure(0.2)).toBe("$0");
    expect(formatExposure(420)).toBe("+$420");
    expect(formatExposure(-420)).toBe("−$420");
    expect(formatExposure(15_400)).toBe("+$15K");
    expect(formatExposure(-450_000)).toBe("−$450K");
    expect(formatExposure(4_250_000)).toBe("+$4.3M");
    expect(formatExposure(-1_850_000_000)).toBe("−$1.85B");
    // The unit is chosen after rounding: no "$1000", "$1000K" or "$1000.0M".
    expect(formatExposure(999.4)).toBe("+$999");
    expect(formatExposure(999.6)).toBe("+$1K");
    expect(formatExposure(999_499)).toBe("+$999K");
    expect(formatExposure(999_600)).toBe("+$1.0M");
    expect(formatExposure(999_949_999)).toBe("+$999.9M");
    expect(formatExposure(-999_960_000)).toBe("−$1.00B");

    expect(formatExposureFull(0)).toBe("$0");
    expect(formatExposureFull(125_400)).toBe("+$125,400");
    expect(formatExposureFull(-125_400)).toBe("−$125,400");

    expect(formatExposure(null, "lambda")).toBe("");
    expect(formatExposure(0.02, "lambda")).toBe("0.0×");
    expect(formatExposure(12.44, "lambda")).toBe("+12.4×");
    expect(formatExposure(-8.16, "lambda")).toBe("−8.2×");
    expect(formatExposureFull(0, "lambda")).toBe("0.00× (% per 1% spot)");
    expect(formatExposureFull(12.446, "lambda")).toBe(
      "+12.45× (% per 1% spot)"
    );
    expect(formatExposureFull(-8.12, "lambda")).toBe("−8.12× (% per 1% spot)");
  });

  it("formats strikes, prices, short expiry dates and spot distances", () => {
    expect(formatStrike(610)).toBe("610");
    expect(formatStrike(610.5)).toBe("610.50");
    expect(formatPrice(604.2)).toBe("$604.20");
    expect(formatExpiryShort("2026-11-23")).toBe("Nov 23");
    expect(formatDistancePct(610, null)).toBeNull();
    expect(formatDistancePct(610, 0)).toBeNull();
    expect(formatDistancePct(604.2, 604.2)).toBe("at spot");
    expect(formatDistancePct(610, 600)).toBe("+1.7%");
    expect(formatDistancePct(590, 600)).toBe("−1.7%");
  });

  it("computes diverging semantic backgrounds with theme tokens", () => {
    expect(cellBackground(null, 100)).toBeUndefined();
    expect(cellBackground(0, 100)).toBeUndefined();
    expect(cellBackground(100, 0)).toBeUndefined();
    expect(cellBackground(100, 100)).toBe(
      "color-mix(in srgb, var(--vx-viz-bull) 40%, transparent)"
    );
    expect(cellBackground(-100, 100)).toBe(
      "color-mix(in srgb, var(--vx-viz-purple) 40%, transparent)"
    );
    expect(cellBackground(100, 100, "gex", "swatch")).toBe(
      "color-mix(in srgb, var(--vx-viz-bull) 74%, transparent)"
    );
    expect(cellBackground(50, 100, "vex")).toContain("var(--vx-viz-cyan)");
    expect(cellBackground(-50, 100, "vex")).toContain("var(--vx-viz-orange)");
    expect(cellBackground(50, 100, "charm")).toContain("var(--vx-viz-gold)");
    expect(cellBackground(-50, 100, "dex")).toContain("var(--vx-viz-bear)");
  });

  it("computes WAI-ARIA tab keyboard navigation indices", () => {
    expect(GREEK_HEATMAP_TABS).toHaveLength(6);
    expect(GREEK_HEATMAP_TABS.map((tab) => tab.id)).toContain("lambda");
    expect(nextTabIndex(0, "ArrowRight", 6)).toBe(1);
    expect(nextTabIndex(5, "ArrowRight", 6)).toBe(0);
    expect(nextTabIndex(0, "ArrowLeft", 6)).toBe(5);
    expect(nextTabIndex(2, "Home", 6)).toBe(0);
    expect(nextTabIndex(2, "End", 6)).toBe(5);
    expect(nextTabIndex(2, "Enter", 6)).toBeNull();
  });
});

describe("buildHeatmapGridView", () => {
  it("places king, call wall, put wall, spot divider and flip divider on the GEX ladder", () => {
    const view = buildHeatmapGridView(sampleOutput(), "gex");
    expect(view.tab.id).toBe("gex");
    expect(view.maxAbsCell).toBe(2_000_000);
    expect(view.flipLabel).toBe("Gamma flip");
    expect(view.flipIsReference).toBe(false);
    expect(view.flipLevel).toBe(602.5);
    expect(view.kingValue).toBe(2_400_000);
    expect(view.callWallValue).toBe(2_400_000);
    expect(view.putWallValue).toBe(-1_600_000);

    // 610: king + call wall
    expect(view.rows[0]).toMatchObject({
      barWidthPct: 100,
      flipPosition: null,
      isCallWall: true,
      isKing: true,
      isPutWall: false,
      spotPosition: null,
      strike: 610,
    });
    // 605: spot 604.2 sits between 605 and 600; flip 602.5 also sits between 605 and 600, ordered descending!
    expect(view.rows[1]).toMatchObject({
      dividers: [
        { kind: "spot", label: "Spot $604.20", price: 604.2 },
        { kind: "flip", label: "Gamma flip $602.50", price: 602.5 },
      ],
      flipPosition: "below",
      spotPosition: "below",
      strike: 605,
    });
    // 595: put wall
    expect(view.rows[3]).toMatchObject({
      isPutWall: true,
      strike: 595,
    });

    // Negative-gamma regime: flip (604.5) > spot (601.2) between 605 and 600 -> Flip renders above Spot.
    const flipAbove = buildHeatmapGridView(
      sampleOutput({
        metrics: {
          ...sampleOutput().metrics,
          gex: baseMetric({
            marks: {
              callWall: 610,
              flip: 604.5,
              kingStrike: 610,
              putWall: 595,
            },
          }),
        },
        spot: 601.2,
      }),
      "gex"
    );
    expect(flipAbove.rows[1]?.dividers.map((d) => d.kind)).toEqual([
      "flip",
      "spot",
    ]);

    // Epsilon boundary: level within 1e-6 above nextStrike gets only "at" on next row, never "below" on row above.
    const nearBoundary = buildHeatmapGridView(
      sampleOutput({ spot: 600 + 5e-7 }),
      "gex"
    );
    expect(nearBoundary.rows[1]?.spotPosition).toBeNull();
    expect(nearBoundary.rows[2]?.spotPosition).toBe("at");
  });

  it("uses GEX flip as reference on VEX/Charm/DEX and labels Vol-GEX flip on volumeGex", () => {
    const vexView = buildHeatmapGridView(sampleOutput(), "vex");
    expect(vexView.flipLabel).toBe("GEX flip (ref.)");
    expect(vexView.flipIsReference).toBe(true);
    expect(vexView.flipLevel).toBe(602.5);

    const volView = buildHeatmapGridView(sampleOutput(), "volumeGex");
    expect(volView.flipLabel).toBe("Vol-GEX flip");
    expect(volView.flipIsReference).toBe(false);
    expect(volView.flipLevel).toBe(600);
    // Flip 600 lands directly ON row strike 600.
    expect(volView.rows[2]?.flipPosition).toBe("at");
  });

  it("handles null marks, null totals, and missing spot/flip cleanly", () => {
    const emptyMarks = baseMetric({
      marks: { callWall: null, flip: null, kingStrike: null, putWall: null },
      rows: [{ strike: 600, total: null, values: [null, null] }],
    });
    const out = sampleOutput({
      metrics: {
        charm: emptyMarks,
        dex: emptyMarks,
        gex: emptyMarks,
        lambda: emptyMarks,
        vex: emptyMarks,
        volumeGex: emptyMarks,
      },
      spot: null,
    });
    const view = buildHeatmapGridView(out, "gex");
    expect(view.flipLevel).toBeNull();
    expect(view.flipLabel).toBe("Gamma flip");
    expect(view.kingValue).toBeNull();
    expect(view.callWallValue).toBeNull();
    expect(view.putWallValue).toBeNull();
    expect(view.rows[0]?.barWidthPct).toBe(0);
    expect(view.rows[0]?.spotPosition).toBeNull();
    expect(view.rows[0]?.flipPosition).toBeNull();

    // Mark strike not in displayed rows falls back to null value.
    const offGrid = buildHeatmapGridView(
      sampleOutput({
        metrics: {
          ...sampleOutput().metrics,
          gex: baseMetric({
            marks: { callWall: 700, flip: null, kingStrike: 700, putWall: 500 },
          }),
        },
      }),
      "gex"
    );
    expect(offGrid.kingValue).toBeNull();
    expect(offGrid.callWallValue).toBeNull();
    expect(offGrid.putWallValue).toBeNull();
  });

  it("filters Greek heatmap by cumulative expiry scopes, clears flip on narrowed scopes, and recomputes marks with tie-breaking", () => {
    expect(GREEK_HEATMAP_EXPIRY_SCOPES).toEqual(["all", "0dte", "7d", "35d"]);
    expect(GREEK_HEATMAP_EXPIRY_SCOPE_LABELS["7d"]).toBe("≤7D");

    const output = sampleOutput({
      expiries: [
        { dte: 0, expiry: "2026-11-18" },
        { dte: 5, expiry: "2026-11-23" },
        { dte: 28, expiry: "2026-12-16" },
      ],
      metrics: {
        charm: baseMetric({
          expiryTotals: [10],
          marks: { callWall: null, flip: 598, kingStrike: null, putWall: null },
          message: "No charm",
          rows: [],
          status: "empty",
        }),
        dex: baseMetric({
          expiryTotals: [null, null, null],
          rows: [
            { strike: 605, total: null, values: [null, null, null] },
            { strike: 595, total: 0, values: [0, 0, 0] },
          ],
        }),
        gex: baseMetric({
          expiryTotals: [500, 1000, -200],
          marks: { callWall: 605, flip: 598, kingStrike: 605, putWall: 595 },
          rows: [
            { strike: 610, total: 400, values: [100, 200, 100] },
            { strike: 605, total: 900, values: [200, 200, 500] },
            { strike: 595, total: -600, values: [-200, -200, -200] },
            { strike: 590, total: -400, values: [-100, -200, -100] },
          ],
        }),
        lambda: baseMetric({
          expiryTotals: [12, null, 8],
          grandTotal: 9.2,
          marks: { callWall: 605, flip: null, kingStrike: 605, putWall: 595 },
          rows: [
            { strike: 605, total: 11.4, values: [12, 8, null] },
            { strike: 595, total: -6.8, values: [-8, -4, null] },
            { strike: 590, total: null, values: [null, null, null] },
          ],
        }),
        vex: baseMetric({
          expiryTotals: [100, 100],
          // Intentionally shorter values array to exercise out-of-bounds fallback to null.
          rows: [{ strike: 600, total: 100, values: [100] }],
        }),
        volumeGex: baseMetric({
          expiryTotals: [100, 200, 300],
          marks: { callWall: 605, flip: 599, kingStrike: 605, putWall: 595 },
          rows: [
            { strike: 605, total: 300, values: [100, 100, 100] },
            { strike: 595, total: -300, values: [-100, -100, -100] },
          ],
        }),
      },
      spot: 600,
    });

    // "all" returns identity without recomputing.
    const all = filterGreekHeatmapByScope(output, "all");
    expect(all.data).toBe(output);
    expect(all.scopeNote).toBeNull();
    expect(all.isEmptyScope).toBe(false);

    // "0dte" keeps only index 0 and clears marks.flip across ALL 5 metrics (including gex & volumeGex).
    const zero = filterGreekHeatmapByScope(output, "0dte");
    expect(zero.isEmptyScope).toBe(false);
    expect(zero.data.expiries).toEqual([{ dte: 0, expiry: "2026-11-18" }]);
    expect(zero.data.metrics.gex.marks.flip).toBeNull();
    expect(zero.data.metrics.volumeGex.marks.flip).toBeNull();
    expect(zero.data.metrics.charm.marks.flip).toBeNull();
    expect(zero.data.metrics.gex.marks.callWall).toBe(605);
    expect(zero.data.metrics.gex.marks.putWall).toBe(595);
    // Tie-break on kingStrike: 605 (+200) and 595 (-200) are equidistant from spot 600 -> higher strike (605) wins.
    expect(zero.data.metrics.gex.marks.kingStrike).toBe(605);
    // Lambda preserves exact server expiryTotals and averages ratios (not naive sum) across kept expiries.
    expect(zero.data.metrics.lambda.expiryTotals).toEqual([12]);
    expect(zero.data.metrics.lambda.grandTotal).toBe(12);
    expect(zero.data.metrics.lambda.rows[0]?.total).toBe(12);
    expect(zero.data.metrics.lambda.rows[2]?.total).toBeNull();
    const week = filterGreekHeatmapByScope(output, "7d");
    expect(week.data.metrics.lambda.expiryTotals).toEqual([12, null]);
    expect(week.data.metrics.lambda.grandTotal).toBe(12);
    expect(week.data.metrics.lambda.rows[0]?.total).toBe(10);
    expect(week.scopeNote).toContain(
      "multi-expiry Lambda totals are unweighted averages of kept expiries"
    );
    expect(zero.scopeNote).toContain(
      "gamma flip is shown on All expiries only"
    );
    // Reference-flip fallback in buildHeatmapGridView must stay null for non-GEX metric too!
    const vexView = buildHeatmapGridView(zero.data, "vex");
    expect(vexView.flipLevel).toBeNull();

    // "7d" keeps dte 0 and 5.
    const seven = filterGreekHeatmapByScope(output, "7d");
    expect(seven.data.expiries).toHaveLength(2);
    expect(seven.data.metrics.gex.expiryTotals).toEqual([0, 0]);
    expect(seven.data.metrics.dex.grandTotal).toBe(0);

    // "35d" matches all 3 returned expiries -> reports "same as All".
    const thirtyFive = filterGreekHeatmapByScope(output, "35d");
    expect(thirtyFive.data.expiries).toHaveLength(3);
    expect(thirtyFive.scopeNote).toContain("same as All");
    expect(thirtyFive.data.metrics.lambda.grandTotal).toBe(9.2);
    expect(thirtyFive.data.metrics.lambda.rows[0]?.total).toBe(11.4);

    // Single-expiry pluralization + empty 0dte scope + tie-breaking with spot=null and unequal distance.
    const noZero = sampleOutput({
      expiries: [{ dte: 12, expiry: "2026-11-30" }],
      metrics: {
        ...output.metrics,
        gex: baseMetric({
          expiryTotals: [0],
          rows: [
            { strike: 615, total: 200, values: [200] },
            { strike: 605, total: 200, values: [200] },
            { strike: 585, total: -200, values: [-200] },
            { strike: 595, total: -200, values: [-200] },
          ],
        }),
      },
      spot: 600,
    });
    const emptyZero = filterGreekHeatmapByScope(noZero, "0dte");
    expect(emptyZero.isEmptyScope).toBe(true);
    expect(emptyZero.data.metrics.gex.status).toBe("empty");
    expect(emptyZero.scopeNote).toContain("No returned expiries");

    // 35d on single expiry: nearer spot (605 vs 615 -> 605; 595 vs 585 -> 595), singular "expiry".
    const single35 = filterGreekHeatmapByScope(noZero, "35d");
    expect(single35.scopeNote).toContain("1 returned expiry (same as All)");
    expect(single35.data.metrics.gex.marks.callWall).toBe(605);
    expect(single35.data.metrics.gex.marks.putWall).toBe(595);

    // Tie-break when spot is null: prefer higher for callWall/king, lower for putWall.
    const noSpot = filterGreekHeatmapByScope({ ...noZero, spot: null }, "35d");
    expect(noSpot.data.metrics.gex.marks.callWall).toBe(615);
    expect(noSpot.data.metrics.gex.marks.putWall).toBe(585);
  });
});
