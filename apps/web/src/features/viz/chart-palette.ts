// What: Shared visual tokens and compact number formatters for the five Vertex
// options/flow visualizations (O18 IV skew, O24 premium treemap, O25 unusual activity,
// O26 flow sentiment gauge, F7 live volume profile). Dark mode matches the exact
// report-mock palette (#141518 surface, #2a2c31 grid, #dbdee1 text, #9aa0a8 muted,
// #22c55e green, #a855f7 purple, #eab308 gold, #38bdf8 cyan, #ef4444 red); light mode
// maps each variable to a high-contrast equivalent (>= 4.5:1) under themes.css.

export const VIZ_SURFACE_CLASS =
  "rounded-lg border border-[#d8dce2] bg-[#f8f9fb] text-[#181a1f] dark:border-[#2a2c31] dark:bg-[#141518] dark:text-[#dbdee1] [--viz-surface:#f8f9fb] dark:[--viz-surface:#141518] [--viz-row-alt:#eef0f4] dark:[--viz-row-alt:#1d1f23] [--viz-grid:#d8dce2] dark:[--viz-grid:#2a2c31] [--viz-text:#181a1f] dark:[--viz-text:#dbdee1] [--viz-muted:#525866] dark:[--viz-muted:#9aa0a8] [--viz-needle:#181a1f] dark:[--viz-needle:#ffffff] [--viz-neutral:#94a3b8] dark:[--viz-neutral:#6b7280] [--viz-green:#15803d] dark:[--viz-green:#22c55e] [--viz-red:#dc2626] dark:[--viz-red:#ef4444] [--viz-purple:#7e22ce] dark:[--viz-purple:#a855f7] [--viz-gold:#a16207] dark:[--viz-gold:#eab308] [--viz-cyan:#0284c7] dark:[--viz-cyan:#38bdf8]";

export const VIZ_VAR = Object.freeze({
  cyan: "var(--viz-cyan)",
  gold: "var(--viz-gold)",
  green: "var(--viz-green)",
  grid: "var(--viz-grid)",
  muted: "var(--viz-muted)",
  needle: "var(--viz-needle)",
  neutral: "var(--viz-neutral)",
  purple: "var(--viz-purple)",
  red: "var(--viz-red)",
  rowAlt: "var(--viz-row-alt)",
  surface: "var(--viz-surface)",
  text: "var(--viz-text)",
});

export const formatCompactUsd = (value: number): string => {
  const abs = Math.abs(value);
  const prefix = value < 0 ? "-$" : "$";
  if (abs >= 1_000_000_000)
    return `${prefix}${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${prefix}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1000) return `${prefix}${(abs / 1000).toFixed(0)}K`;
  return `${prefix}${Math.round(abs).toLocaleString("en-US")}`;
};

export const formatCompactCount = (value: number): string => {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1000) return `${Math.round(value / 1000)}k`;
  return Math.round(value).toLocaleString("en-US");
};
