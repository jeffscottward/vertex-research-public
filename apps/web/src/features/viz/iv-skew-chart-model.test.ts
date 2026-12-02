import type { VolatilitySection } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import { listSkewExpiries, toIvSkewChartModel } from "./iv-skew-chart-model.ts";

const SKEW_SAMPLE: VolatilitySection["skew"] = [
  { delta: -40, expiry: "2026-12-18", iv: 0.24, target: -40 },
  { delta: -25, expiry: "2026-12-18", iv: 0.27, target: -25 },
  { delta: -10, expiry: "2026-12-18", iv: 0.31, target: -10 },
  { delta: 10, expiry: "2026-12-18", iv: 0.25, target: 10 },
  { delta: 25, expiry: "2026-12-18", iv: 0.22, target: 25 },
  { delta: 40, expiry: "2026-12-18", iv: 0.21, target: 40 },
  { delta: -25, expiry: "2027-01-15", iv: 0.23, target: -25 },
  { delta: 25, expiry: "2027-01-15", iv: 0.25, target: 25 },
];

const TERM_SAMPLE: VolatilitySection["termStructure"] = [
  { atmIv: 0.2, dte: 16, expiry: "2026-12-18" },
  { atmIv: 0.22, dte: 44, expiry: "2027-01-15" },
];

describe("iv-skew-chart-model", () => {
  it("returns null when fewer than two valid IV points exist for any expiry", () => {
    expect(toIvSkewChartModel([], [])).toBeNull();
    expect(
      toIvSkewChartModel(
        [
          { delta: -25, expiry: "2026-12-18", iv: 0, target: -25 },
          { delta: 25, expiry: "2026-12-18", iv: Number.NaN, target: 25 },
          { delta: -10, expiry: "2026-12-18", iv: 0.25, target: -10 },
        ],
        []
      )
    ).toBeNull();
  });

  it("lists expiries sorted chronologically and builds ordered curve points with ATM", () => {
    expect(listSkewExpiries(SKEW_SAMPLE, TERM_SAMPLE)).toEqual([
      "2026-12-18",
      "2027-01-15",
    ]);
    const model = toIvSkewChartModel(SKEW_SAMPLE, TERM_SAMPLE);
    expect(model).not.toBeNull();
    expect(model?.expiry).toBe("2026-12-18");
    expect(model?.dte).toBe(16);
    expect(model?.atmIvLabel).toBe("20.0%");
    expect(model?.put25IvLabel).toBe("27.0%");
    expect(model?.call25IvLabel).toBe("22.0%");
    expect(model?.skewSpreadLabel).toBe("+5.0 pts");
    expect(model?.points.map((p) => p.label)).toEqual([
      "-10Δ",
      "-25Δ",
      "-40Δ",
      "ATM",
      "+40Δ",
      "+25Δ",
      "+10Δ",
    ]);
    expect(model?.xTicks.map((t) => t.label)).toEqual([
      "-10Δ",
      "-25Δ",
      "ATM",
      "+25Δ",
      "+10Δ",
    ]);
    const xs = model?.points.map((p) => p.x) ?? [];
    for (let i = 1; i < xs.length; i += 1) {
      expect(xs[i]).toBeGreaterThan(xs[i - 1] as number);
    }
    expect(model?.points.find((p) => p.isAtm)?.x).toBe(model?.atmX);
  });

  it("supports selecting a specific expiry, negative skew spread, flat IV, and missing term ATM", () => {
    const second = toIvSkewChartModel(SKEW_SAMPLE, TERM_SAMPLE, "2027-01-15");
    expect(second?.expiry).toBe("2027-01-15");
    expect(second?.skewSpreadLabel).toBe("-2.0 pts");

    const flat = toIvSkewChartModel(
      [
        { delta: -40, expiry: "2026-12-18", iv: 0.25, target: -40 },
        { delta: 40, expiry: "2026-12-18", iv: 0.25, target: 40 },
        { delta: -25, expiry: "2026-12-18", iv: -0.1, target: -25 },
      ],
      [],
      "2099-01-01"
    );
    expect(flat?.expiry).toBe("2026-12-18");
    expect(flat?.atmIvLabel).toBeNull();
    expect(flat?.dte).toBeNull();
    expect(flat?.put25IvLabel).toBeNull();
    expect(flat?.call25IvLabel).toBeNull();
    expect(flat?.skewSpreadLabel).toBeNull();
    expect(flat?.points).toHaveLength(2);
  });
});
