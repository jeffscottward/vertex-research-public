// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bookmapLiquidityColor,
  divergingCellBackground,
  GREEK_HEATMAP_PALETTES,
  resolveVertexVizPalette,
  VERTEX_VIZ_CANVAS_CLASS,
  VERTEX_VIZ_DARK_PALETTE,
  VERTEX_VIZ_LIGHT_PALETTE,
  VERTEX_VIZ_SURFACE_CLASS,
  VERTEX_VIZ_VAR_NAMES,
  VERTEX_VIZ_VARS,
} from "./vertex-viz-tokens.ts";

describe("vertex-viz-tokens", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("style");
  });

  it("exposes exact dark mock palette, light-mode equivalents, and CSS vars", () => {
    expect(VERTEX_VIZ_DARK_PALETTE.canvas).toBe("#141518");
    expect(VERTEX_VIZ_DARK_PALETTE.grid).toBe("#2a2c31");
    expect(VERTEX_VIZ_DARK_PALETTE.ink).toBe("#dbdee1");
    expect(VERTEX_VIZ_DARK_PALETTE.muted).toBe("#9aa0a8");
    expect(VERTEX_VIZ_DARK_PALETTE.bull).toBe("#22c55e");
    expect(VERTEX_VIZ_DARK_PALETTE.purple).toBe("#a855f7");
    expect(VERTEX_VIZ_DARK_PALETTE.gold).toBe("#eab308");
    expect(VERTEX_VIZ_DARK_PALETTE.cyan).toBe("#38bdf8");
    expect(VERTEX_VIZ_DARK_PALETTE.magenta).toBe("#db2777");
    expect(VERTEX_VIZ_DARK_PALETTE.violet).toBe("#7c3aed");
    expect(VERTEX_VIZ_DARK_PALETTE.orange).toBe("#f97316");
    expect(VERTEX_VIZ_DARK_PALETTE.bear).toBe("#ef4444");

    expect(VERTEX_VIZ_LIGHT_PALETTE.canvas).not.toBe(
      VERTEX_VIZ_DARK_PALETTE.canvas
    );
    expect(VERTEX_VIZ_VARS.canvas).toBe("var(--vx-viz-canvas)");
    expect(VERTEX_VIZ_VAR_NAMES.gold).toBe("--vx-viz-gold");
    expect(VERTEX_VIZ_CANVAS_CLASS).toContain("bg-[var(--vx-viz-canvas)]");
    expect(VERTEX_VIZ_SURFACE_CLASS).toContain("bg-[var(--vx-viz-surface)]");
  });

  it("computes diverging heatmap cell backgrounds across all 6 Greek metric palettes", () => {
    expect(divergingCellBackground(null, 100)).toBeUndefined();
    expect(divergingCellBackground(0, 100)).toBeUndefined();
    expect(divergingCellBackground(Number.NaN, 100)).toBeUndefined();
    expect(divergingCellBackground(50, 0)).toBeUndefined();

    expect(divergingCellBackground(100, 100)).toBe(
      "color-mix(in srgb, var(--vx-viz-bull) 40%, transparent)"
    );
    expect(divergingCellBackground(-100, 100)).toBe(
      "color-mix(in srgb, var(--vx-viz-purple) 40%, transparent)"
    );
    expect(
      divergingCellBackground(50, 100, GREEK_HEATMAP_PALETTES.vex)
    ).toContain("var(--vx-viz-cyan)");
    expect(
      divergingCellBackground(-50, 100, GREEK_HEATMAP_PALETTES.vex)
    ).toContain("var(--vx-viz-orange)");
    expect(
      divergingCellBackground(50, 100, GREEK_HEATMAP_PALETTES.charm)
    ).toContain("var(--vx-viz-gold)");
    expect(
      divergingCellBackground(-50, 100, GREEK_HEATMAP_PALETTES.dex)
    ).toContain("var(--vx-viz-bear)");
    expect(
      divergingCellBackground(12, 20, GREEK_HEATMAP_PALETTES.lambda)
    ).toContain("var(--vx-viz-cyan)");
    expect(
      divergingCellBackground(-12, 20, GREEK_HEATMAP_PALETTES.lambda)
    ).toContain("var(--vx-viz-magenta)");
    expect(
      divergingCellBackground(
        250,
        100,
        GREEK_HEATMAP_PALETTES.volumeGex,
        "swatch"
      )
    ).toBe("color-mix(in srgb, var(--vx-viz-bull) 74%, transparent)");
  });

  it("maps Bookmap liquidity ratios across violet, magenta, orange, and gold bands", () => {
    expect(bookmapLiquidityColor(0)).toEqual({
      color: "var(--vx-viz-violet)",
      opacity: 0,
    });
    expect(bookmapLiquidityColor(-0.5)).toEqual({
      color: "var(--vx-viz-violet)",
      opacity: 0,
    });
    expect(bookmapLiquidityColor(Number.NaN)).toEqual({
      color: "var(--vx-viz-violet)",
      opacity: 0,
    });
    expect(bookmapLiquidityColor(0.2)).toEqual({
      color: "var(--vx-viz-violet)",
      opacity: 0.4,
    });
    expect(bookmapLiquidityColor(0.55)).toEqual({
      color: "var(--vx-viz-magenta)",
      opacity: 0.61,
    });
    expect(bookmapLiquidityColor(0.8)).toEqual({
      color: "var(--vx-viz-orange)",
      opacity: 0.77,
    });
    expect(bookmapLiquidityColor(1)).toEqual({
      color: "var(--vx-viz-gold-accent)",
      opacity: 0.96,
    });
    expect(bookmapLiquidityColor(1.5, VERTEX_VIZ_DARK_PALETTE)).toEqual({
      color: "#eab308",
      opacity: 0.96,
    });
  });

  it("resolves live CSS tokens from DOM and falls back when styles or window are absent", () => {
    const el = document.createElement("div");
    el.style.setProperty("--vx-viz-canvas", "#141518");
    el.style.setProperty("--vx-viz-gold", "#eab308");
    document.body.append(el);

    const resolved = resolveVertexVizPalette(el, VERTEX_VIZ_LIGHT_PALETTE);
    expect(resolved.canvas).toBe("#141518");
    expect(resolved.gold).toBe("#eab308");
    expect(resolved.bull).toBe(VERTEX_VIZ_LIGHT_PALETTE.bull);

    const defaultRoot = resolveVertexVizPalette();
    expect(defaultRoot.canvas).toBe(VERTEX_VIZ_DARK_PALETTE.canvas);

    // Null documentElement fallback branch
    const docElSpy = vi
      .spyOn(document, "documentElement", "get")
      .mockReturnValue(null as unknown as HTMLElement);
    expect(resolveVertexVizPalette(null, VERTEX_VIZ_LIGHT_PALETTE)).toBe(
      VERTEX_VIZ_LIGHT_PALETTE
    );
    docElSpy.mockRestore();

    // Missing getComputedStyle fallback branch
    const origComputed = window.getComputedStyle;
    vi.stubGlobal("getComputedStyle", undefined);
    expect(resolveVertexVizPalette(el, VERTEX_VIZ_DARK_PALETTE)).toBe(
      VERTEX_VIZ_DARK_PALETTE
    );
    vi.stubGlobal("getComputedStyle", origComputed);

    el.remove();
  });
});
