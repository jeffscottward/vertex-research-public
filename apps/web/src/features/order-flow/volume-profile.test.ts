import type { MarketBar } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import { buildVolumeProfile } from "./volume-profile.ts";

const makeBar = (
  iso: string,
  low: number,
  high: number,
  volume: number
): MarketBar => ({
  c: (low + high) / 2,
  h: high,
  l: low,
  o: (low + high) / 2,
  t: Math.floor(Date.parse(iso) / 1000),
  v: volume,
});

describe("buildVolumeProfile", () => {
  it("returns null when no bars have positive finite volume and valid range", () => {
    expect(buildVolumeProfile([], "America/New_York")).toBeNull();
    expect(
      buildVolumeProfile(
        [
          makeBar("2026-11-20T14:30:00Z", 100, 101, 0),
          makeBar("2026-11-20T15:00:00Z", 105, 100, 5000),
        ],
        "America/New_York"
      )
    ).toBeNull();
  });

  it("distributes bar volume across price bins and identifies POC, VAH, and VAL per session", () => {
    const bars: MarketBar[] = [
      makeBar("2026-11-19T14:30:00Z", 100, 101, 2000),
      makeBar("2026-11-19T15:00:00Z", 104, 105, 1000),
      makeBar("2026-11-20T14:30:00Z", 100, 104, 10_000),
      makeBar("2026-11-20T15:00:00Z", 101, 103, 30_000),
      makeBar("2026-11-20T15:30:00Z", 102, 102, 50_000),
      makeBar("2026-11-20T16:00:00Z", 103, 106, 8000),
    ];

    const profile = buildVolumeProfile(bars, "America/New_York");
    expect(profile).not.toBeNull();
    expect(profile?.sessions).toHaveLength(2);
    const second = profile?.sessions[1];
    expect(second?.date).toBe("2026-11-20");
    expect(second?.poc).toBe(102);
    expect(second?.totalVolume).toBeCloseTo(98_000, 1);
    expect(second?.valueAreaHigh).toBeGreaterThanOrEqual(102);
    expect(second?.valueAreaLow).toBeLessThanOrEqual(102);
    expect(second?.levels[0]?.price).toBeGreaterThan(
      second?.levels.at(-1)?.price ?? 0
    );

    const pocRow = second?.levels.find((row) => row.isPoc);
    expect(pocRow?.price).toBe(102);
    expect(pocRow?.shareOfMax).toBe(1);
    expect(pocRow?.inValueArea).toBe(true);
    expect(second?.levels.some((row) => row.isVah)).toBe(true);
    expect(second?.levels.some((row) => row.isVal)).toBe(true);
    expect(second?.levels.some((row) => !row.inValueArea)).toBe(true);
  });
});
