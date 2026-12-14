// @vitest-environment jsdom
import type { StaplesRelative } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { mapFixture } from "./sector-rotation-test-fixtures.ts";
import {
  STAPLES_RELATIVE_SOURCE_LINE,
  StaplesRelativeCard,
  staplesRelativeView,
} from "./staples-relative-card.tsx";

// Fictional readouts for tests. Not market data.

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});
afterAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

const render = async (
  map: Parameters<typeof StaplesRelativeCard>[0]["map"]
) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(<StaplesRelativeCard map={map} />));
  return host;
};

const readout = (
  state: "staples_warning" | "staples_ahead" | "sp500_ahead",
  changePct: number
): StaplesRelative => ({
  asOf: "2026-10-30",
  changePct,
  fromDate: "2025-10-29",
  reason: `XLP/SPY changed ${changePct}% over 252 sessions.`,
  sessions: 300,
  state,
});

const insufficient = (
  asOf: string | null,
  sessions: number
): StaplesRelative => ({
  asOf,
  changePct: null,
  fromDate: null,
  reason: `${sessions} common XLP and SPY sessions; 253 needed for a 252-session change.`,
  sessions,
  state: "insufficient_history",
});

describe("staplesRelativeView", () => {
  it("signs the change and names each definite state in plain words", () => {
    expect(staplesRelativeView(readout("staples_warning", 6.25))).toEqual({
      label: "Staples ahead by more than 5%: defensive warning zone",
      period: "2025-10-29 to 2026-10-30 (252 sessions). As of 2026-10-30.",
      reason: "XLP/SPY changed 6.25% over 252 sessions.",
      tone: "text-destructive",
      value: "+6.25%",
    });
    expect(staplesRelativeView(readout("staples_ahead", 5))).toMatchObject({
      label: "Staples ahead by 5% or less: defensive rotation",
      value: "+5.00%",
    });
    expect(staplesRelativeView(readout("sp500_ahead", 0))).toMatchObject({
      label: "S&P 500 ahead or level: staples at or below 0% against it",
      value: "0.00%",
    });
    expect(staplesRelativeView(readout("sp500_ahead", -3.5)).value).toBe(
      "-3.50%"
    );
  });

  it("shows sessions found against sessions needed for too little history", () => {
    expect(staplesRelativeView(insufficient("2026-10-30", 120))).toEqual({
      label: "Too little shared price history for a 12-month change",
      period: "As of 2026-10-30.",
      reason:
        "120 common XLP and SPY sessions; 253 needed for a 252-session change.",
      tone: "text-muted-foreground",
      value: "120 of 253 sessions",
    });
    expect(staplesRelativeView(insufficient(null, 0)).period).toBe(
      "No date with both XLP and SPY closes yet."
    );
  });

  it("says the closes could not be read and shows the server's reason", () => {
    expect(
      staplesRelativeView({
        asOf: null,
        changePct: null,
        fromDate: null,
        reason: "XLP closes could not be read: Yahoo chart returned HTTP 503.",
        sessions: 0,
        state: "read_failed",
      })
    ).toEqual({
      label: "XLP or SPY closes could not be read",
      period:
        "The server reads the closes again on a page load after 60 seconds.",
      reason: "XLP closes could not be read: Yahoo chart returned HTTP 503.",
      tone: "text-muted-foreground",
      value: "No change computed",
    });
  });
});

describe("StaplesRelativeCard", () => {
  it("shows the readout, dates, thresholds and source on the daily sector map", async () => {
    const host = await render(
      mapFixture({
        staplesVsSp500: readout("staples_warning", 6.25),
        timeframe: "daily",
      })
    );
    const heading = host.querySelector("#sector-rotation-staples");
    expect(heading?.textContent).toBe("Staples vs S&P 500 (12 months)");
    expect(
      host.querySelector('[data-staples-state="staples_warning"]')?.textContent
    ).toBe("+6.25%");
    const text = host.textContent;
    expect(text).toContain("XLP ÷ SPY change over 252 sessions");
    expect(text).toContain(
      "Staples ahead by more than 5%: defensive warning zone"
    );
    expect(text).toContain("2025-10-29 to 2026-10-30 (252 sessions)");
    expect(text).toContain(
      "Thresholds: above 0% = staples ahead of the S&P 500; above +5% = warning zone."
    );
    expect(text).toContain(STAPLES_RELATIVE_SOURCE_LINE);
    expect(STAPLES_RELATIVE_SOURCE_LINE).toBe(
      "Source idea: Michael Silva (@figuringoutmoney) 'Toothpaste indicator'. Research readout only; not a trade signal."
    );
  });

  it("draws nothing without a map, without the readout, on a custom list or a weekly map", async () => {
    const withReadout = { staplesVsSp500: readout("staples_ahead", 2) };
    for (const map of [
      null,
      mapFixture({ timeframe: "daily" }),
      mapFixture({
        ...withReadout,
        source: "computed",
        timeframe: "daily",
        universe: "custom",
      }),
      mapFixture({ ...withReadout, timeframe: "weekly" }),
    ]) {
      const host = await render(map);
      expect(host.innerHTML).toBe("");
    }
  });
});
