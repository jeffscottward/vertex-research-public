import { describe, expect, it } from "vitest";

import {
  formatCompactCount,
  formatCompactUsd,
  VIZ_SURFACE_CLASS,
  VIZ_VAR,
} from "./chart-palette.ts";

describe("chart-palette", () => {
  it("defines the exact dark report-mock palette tokens and CSS var references", () => {
    expect(VIZ_SURFACE_CLASS).toContain("dark:bg-[#141518]");
    expect(VIZ_SURFACE_CLASS).toContain("dark:[--viz-grid:#2a2c31]");
    expect(VIZ_SURFACE_CLASS).toContain("dark:[--viz-green:#22c55e]");
    expect(VIZ_SURFACE_CLASS).toContain("dark:[--viz-purple:#a855f7]");
    expect(VIZ_SURFACE_CLASS).toContain("dark:[--viz-gold:#eab308]");
    expect(VIZ_SURFACE_CLASS).toContain("dark:[--viz-cyan:#38bdf8]");
    expect(VIZ_SURFACE_CLASS).toContain("dark:[--viz-red:#ef4444]");
    expect(VIZ_VAR.surface).toBe("var(--viz-surface)");
    expect(VIZ_VAR.purple).toBe("var(--viz-purple)");
  });

  it("formats compact USD across billions, millions, thousands, small and negative values", () => {
    expect(formatCompactUsd(1_450_000_000)).toBe("$1.4B");
    expect(formatCompactUsd(5_200_000)).toBe("$5.2M");
    expect(formatCompactUsd(250_000)).toBe("$250K");
    expect(formatCompactUsd(420)).toBe("$420");
    expect(formatCompactUsd(-2_100_000)).toBe("-$2.1M");
  });

  it("formats compact contract counts", () => {
    expect(formatCompactCount(1_500_000)).toBe("1.5M");
    expect(formatCompactCount(62_400)).toBe("62k");
    expect(formatCompactCount(850)).toBe("850");
  });
});
