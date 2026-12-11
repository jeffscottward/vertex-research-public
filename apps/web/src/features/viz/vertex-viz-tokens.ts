// What: shared Vertex visualization visual-token helper for options analytics,
// /flow, and /charts order-flow views. Defines dark/light chart palette tokens,
// CSS custom property references, diverging heatmap cell scales, Bookmap
// liquidity heat gradients, and runtime token resolution for HTML5 canvas/overlays.
// Pure module: no React, no I/O, safe in SSR and tests.

export type VertexVizPalette = Readonly<{
  canvas: string;
  surface: string;
  grid: string;
  ink: string;
  muted: string;
  price: string;
  bull: string;
  bear: string;
  purple: string;
  gold: string;
  goldAccent: string;
  cyan: string;
  orange: string;
  magenta: string;
  violet: string;
  kingRing: string;
}>;

export type VertexVizTokenKey = keyof VertexVizPalette;

/** Dark-mode hex palette matching the Vertex flow & options mock SVGs. */
export const VERTEX_VIZ_DARK_PALETTE: VertexVizPalette = {
  bear: "#ef4444",
  bull: "#22c55e",
  canvas: "#141518",
  cyan: "#38bdf8",
  gold: "#eab308",
  goldAccent: "#eab308",
  grid: "#2a2c31",
  ink: "#dbdee1",
  kingRing: "#ffffff",
  magenta: "#db2777",
  muted: "#9aa0a8",
  orange: "#f97316",
  price: "#e5e7eb",
  purple: "#a855f7",
  surface: "#1d1f23",
  violet: "#7c3aed",
};

/** Contrast-checked light-mode equivalents for light/system themes. */
export const VERTEX_VIZ_LIGHT_PALETTE: VertexVizPalette = {
  bear: "#dc2626",
  bull: "#15803d",
  canvas: "#f8f9fb",
  cyan: "#0284c7",
  gold: "#a16207",
  goldAccent: "#eab308",
  grid: "#d4d8e0",
  ink: "#141518",
  kingRing: "#141518",
  magenta: "#be185d",
  muted: "#525866",
  orange: "#ea580c",
  price: "#1f2937",
  purple: "#7e22ce",
  surface: "#eef0f4",
  violet: "#6d28d9",
};

/** CSS custom property names declared in apps/web/src/app/globals.css. */
export const VERTEX_VIZ_VAR_NAMES: Readonly<Record<VertexVizTokenKey, string>> =
  {
    bear: "--vx-viz-bear",
    bull: "--vx-viz-bull",
    canvas: "--vx-viz-canvas",
    cyan: "--vx-viz-cyan",
    gold: "--vx-viz-gold",
    goldAccent: "--vx-viz-gold-accent",
    grid: "--vx-viz-grid",
    ink: "--vx-viz-ink",
    kingRing: "--vx-viz-king-ring",
    magenta: "--vx-viz-magenta",
    muted: "--vx-viz-muted",
    orange: "--vx-viz-orange",
    price: "--vx-viz-price",
    purple: "--vx-viz-purple",
    surface: "--vx-viz-surface",
    violet: "--vx-viz-violet",
  };

/** CSS `var(--vx-viz-*)` strings for SVG attributes and inline styles. */
export const VERTEX_VIZ_VARS: VertexVizPalette = {
  bear: "var(--vx-viz-bear)",
  bull: "var(--vx-viz-bull)",
  canvas: "var(--vx-viz-canvas)",
  cyan: "var(--vx-viz-cyan)",
  gold: "var(--vx-viz-gold)",
  goldAccent: "var(--vx-viz-gold-accent)",
  grid: "var(--vx-viz-grid)",
  ink: "var(--vx-viz-ink)",
  kingRing: "var(--vx-viz-king-ring)",
  magenta: "var(--vx-viz-magenta)",
  muted: "var(--vx-viz-muted)",
  orange: "var(--vx-viz-orange)",
  price: "var(--vx-viz-price)",
  purple: "var(--vx-viz-purple)",
  surface: "var(--vx-viz-surface)",
  violet: "var(--vx-viz-violet)",
};

/** Shared dark/light-aware chart canvas frame class for portal visualizations. */
export const VERTEX_VIZ_CANVAS_CLASS =
  "rounded-md border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-canvas)] text-[var(--vx-viz-ink)]";

/** Elevated inner surface class (headers, metric chips, pinned rows). */
export const VERTEX_VIZ_SURFACE_CLASS =
  "rounded-md border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-ink)]";

export type DivergingMetricPalette = Readonly<{
  positive: string;
  negative: string;
  positiveLabel: string;
  negativeLabel: string;
}>;

export type GreekHeatmapPaletteKey =
  | "gex"
  | "vex"
  | "charm"
  | "dex"
  | "lambda"
  | "volumeGex";

/**
 * Per-metric diverging palettes matching mocks/O1.svg–O4.svg & O27.svg:
 * - GEX & Vol-GEX: emerald green (+GEX) vs vivid purple (-GEX)
 * - VEX (Vanna): sky cyan (+VEX) vs warm orange (-VEX)
 * - Charm: gold (+Charm) vs vivid purple (-Charm)
 * - DEX: emerald green (+DEX) vs crisp red (-DEX)
 * - Lambda (elasticity): sky cyan (+Λ call leverage) vs magenta (-Λ put leverage)
 */
export const GREEK_HEATMAP_PALETTES: Readonly<
  Record<GreekHeatmapPaletteKey, DivergingMetricPalette>
> = {
  charm: {
    negative: VERTEX_VIZ_VARS.purple,
    negativeLabel: "Negative charm",
    positive: VERTEX_VIZ_VARS.gold,
    positiveLabel: "Positive charm",
  },
  dex: {
    negative: VERTEX_VIZ_VARS.bear,
    negativeLabel: "Negative DEX",
    positive: VERTEX_VIZ_VARS.bull,
    positiveLabel: "Positive DEX",
  },
  gex: {
    negative: VERTEX_VIZ_VARS.purple,
    negativeLabel: "Negative GEX",
    positive: VERTEX_VIZ_VARS.bull,
    positiveLabel: "Positive GEX",
  },
  lambda: {
    negative: VERTEX_VIZ_VARS.magenta,
    negativeLabel: "Negative Lambda (put leverage)",
    positive: VERTEX_VIZ_VARS.cyan,
    positiveLabel: "Positive Lambda (call leverage)",
  },
  vex: {
    negative: VERTEX_VIZ_VARS.orange,
    negativeLabel: "Negative VEX",
    positive: VERTEX_VIZ_VARS.cyan,
    positiveLabel: "Positive VEX",
  },
  volumeGex: {
    negative: VERTEX_VIZ_VARS.purple,
    negativeLabel: "Negative Vol-GEX",
    positive: VERTEX_VIZ_VARS.bull,
    positiveLabel: "Positive Vol-GEX",
  },
};

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
};

export type DivergingCellVariant = "text" | "swatch";

/**
 * Computes a contrast-safe diverging heatmap cell background using CSS
 * `color-mix(in srgb, ...)` against the active metric's positive/negative token.
 * - `text` (default): caps at 40% mix so numeric labels retain WCAG AA (>= 4.5:1)
 *   contrast on both dark (#141518) and light (#f8f9fb) canvases.
 * - `swatch`: uses 16%-74% intensity for textless overview cells matching mocks/O1-O4.svg.
 */
export const divergingCellBackground = (
  value: number | null,
  maxAbs: number,
  palette: DivergingMetricPalette = GREEK_HEATMAP_PALETTES.gex,
  variant: DivergingCellVariant = "text"
): string | undefined => {
  if (value === null || value === 0 || !Number.isFinite(value) || maxAbs <= 0) {
    return undefined;
  }
  const ratio = clamp01(Math.abs(value) / maxAbs);
  const mix =
    variant === "swatch"
      ? Math.round(16 + ratio ** 0.72 * 58)
      : Math.round(10 + ratio ** 0.72 * 30);
  const token = value > 0 ? palette.positive : palette.negative;
  return `color-mix(in srgb, ${token} ${mix}%, transparent)`;
};

/**
 * Maps a normalized liquidity heat intensity in [0, 1] to the Bookmap-style
 * violet -> magenta -> orange -> gold scale from mocks/F2.svg.
 */
export const bookmapLiquidityColor = (
  ratio: number,
  palette: Pick<
    VertexVizPalette,
    "violet" | "magenta" | "orange" | "goldAccent"
  > = VERTEX_VIZ_VARS
): Readonly<{ color: string; opacity: number }> => {
  const clamped = clamp01(ratio);
  if (clamped === 0) {
    return { color: palette.violet, opacity: 0 };
  }
  if (clamped < 0.38) {
    return {
      color: palette.violet,
      opacity: Number((0.18 + (clamped / 0.38) * 0.42).toFixed(2)),
    };
  }
  if (clamped < 0.72) {
    return {
      color: palette.magenta,
      opacity: Number((0.44 + ((clamped - 0.38) / 0.34) * 0.34).toFixed(2)),
    };
  }
  if (clamped < 0.9) {
    return {
      color: palette.orange,
      opacity: Number((0.68 + ((clamped - 0.72) / 0.18) * 0.2).toFixed(2)),
    };
  }
  return {
    color: palette.goldAccent,
    opacity: Number((0.82 + ((clamped - 0.9) / 0.1) * 0.14).toFixed(2)),
  };
};

/**
 * Resolves live hex/rgb token strings from the DOM for HTML5 `<canvas>` and
 * KLineCharts overlays, falling back cleanly to the dark palette when outside
 * a styled browser document.
 */
export const resolveVertexVizPalette = (
  element?: Element | null,
  fallback: VertexVizPalette = VERTEX_VIZ_DARK_PALETTE
): VertexVizPalette => {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return fallback;
  }
  const target = element ?? document.documentElement;
  if (target === null) {
    return fallback;
  }
  const computed = window.getComputedStyle(target);
  const read = (key: VertexVizTokenKey): string => {
    const raw = computed.getPropertyValue(VERTEX_VIZ_VAR_NAMES[key]).trim();
    return raw.length > 0 ? raw : fallback[key];
  };
  return {
    bear: read("bear"),
    bull: read("bull"),
    canvas: read("canvas"),
    cyan: read("cyan"),
    gold: read("gold"),
    goldAccent: read("goldAccent"),
    grid: read("grid"),
    ink: read("ink"),
    kingRing: read("kingRing"),
    magenta: read("magenta"),
    muted: read("muted"),
    orange: read("orange"),
    price: read("price"),
    purple: read("purple"),
    surface: read("surface"),
    violet: read("violet"),
  };
};
