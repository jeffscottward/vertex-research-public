import type { DayTradingSnapshot } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  DAY_TRADING_DEFAULT_SYMBOL,
  DAY_TRADING_DEFAULT_WINDOW,
  DAY_TRADING_REFRESH_MS,
  dayTradingGroupLabel,
  dayTradingWindowLabel,
  formatFreshnessLine,
  formatPercent,
  formatSignedPercent,
  formatTokenLabel,
  overallStatusBadge,
  pillarStatusBadge,
  subfeedStatusBadge,
} from "./view-model.ts";

const makeSummarySnapshot = (
  readyPillars: number,
  partialPillars: number,
  offlinePillars: number
): DayTradingSnapshot =>
  ({
    summary: { offlinePillars, partialPillars, readyPillars },
  }) as unknown as DayTradingSnapshot;

describe("day-trading view-model", () => {
  it("exports defaults and maps window and index group labels", () => {
    expect(DAY_TRADING_REFRESH_MS).toBe(60_000);
    expect(DAY_TRADING_DEFAULT_SYMBOL).toBe("SPY");
    expect(DAY_TRADING_DEFAULT_WINDOW).toBe(60);
    expect(dayTradingWindowLabel(15)).toBe("15m");
    expect(dayTradingWindowLabel(60)).toBe("1h");
    expect(dayTradingWindowLabel(240)).toBe("4h");
    expect(dayTradingWindowLabel(390)).toBe("Full session");
    expect(dayTradingGroupLabel("sp500")).toBe("S&P 500 (SPY / ES)");
    expect(dayTradingGroupLabel("nasdaq100")).toBe("Nasdaq 100 (QQQ / NQ)");
    expect(formatTokenLabel("stacked_imbalance")).toBe("Stacked imbalance");
    expect(formatTokenLabel("   ")).toBe("Unlabelled");
  });

  it("maps pillar, subfeed, and overall status badges cleanly", () => {
    expect(pillarStatusBadge("ok")).toEqual({ label: "Live", tone: "success" });
    expect(pillarStatusBadge("partial")).toEqual({
      label: "Partial",
      tone: "warning",
    });
    expect(pillarStatusBadge("offline")).toEqual({
      label: "Feed offline",
      tone: "destructive",
    });

    expect(subfeedStatusBadge("ok")).toEqual({
      label: "Live",
      tone: "success",
    });
    expect(subfeedStatusBadge("empty")).toEqual({
      label: "No rows",
      tone: "neutral",
    });
    expect(subfeedStatusBadge("not_collected")).toEqual({
      label: "Not collected",
      tone: "info",
    });
    expect(subfeedStatusBadge("not_initialized")).toEqual({
      label: "Not initialized",
      tone: "warning",
    });
    expect(subfeedStatusBadge("offline")).toEqual({
      label: "Feed offline",
      tone: "destructive",
    });

    expect(overallStatusBadge(null, false, true)).toEqual({
      label: "Load failed",
      tone: "destructive",
    });
    expect(
      overallStatusBadge(makeSummarySnapshot(4, 0, 0), false, true)
    ).toEqual({
      label: "Refresh failed",
      tone: "warning",
    });
    expect(overallStatusBadge(null, true, false)).toEqual({
      label: "Loading",
      tone: "info",
    });
    expect(overallStatusBadge(null, false, false)).toEqual({
      label: "Waiting",
      tone: "neutral",
    });
    expect(
      overallStatusBadge(makeSummarySnapshot(4, 0, 0), false, false)
    ).toEqual({
      label: "4/4 Live",
      tone: "success",
    });
    expect(
      overallStatusBadge(makeSummarySnapshot(0, 0, 4), false, false)
    ).toEqual({
      label: "Feeds offline",
      tone: "destructive",
    });
    expect(
      overallStatusBadge(makeSummarySnapshot(2, 2, 0), false, false)
    ).toEqual({
      label: "2/4 Live",
      tone: "warning",
    });
  });

  it("formats percentages, signed percentages, and freshness strings", () => {
    expect(formatPercent(82.44)).toBe("82.4%");
    expect(formatPercent(null)).toBe("no value");
    expect(formatPercent(null, "missing")).toBe("missing");

    expect(formatSignedPercent(1.25)).toBe("+1.25%");
    expect(formatSignedPercent(-0.4)).toBe("−0.40%");
    expect(formatSignedPercent(0)).toBe("0.00%");
    expect(formatSignedPercent(null)).toBe("no value");

    expect(formatFreshnessLine(null)).toBe("No source sample recorded");
    expect(formatFreshnessLine(null, "No depth")).toBe("No depth");
    expect(
      formatFreshnessLine({
        ageSeconds: null,
        lastOkAt: null,
        lastStatus: null,
        message: null,
        sessionOpen: true,
        source: "depth",
        state: "never",
      })
    ).toBe("Never · no sample");
    expect(
      formatFreshnessLine({
        ageSeconds: 45,
        lastOkAt: "2026-12-16T15:30:00.000Z",
        lastStatus: "ok",
        message: null,
        sessionOpen: true,
        source: "gex",
        state: "fresh",
      })
    ).toContain("Fresh · 45s ago ·");
  });
});
