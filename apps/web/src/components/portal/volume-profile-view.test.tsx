// @vitest-environment jsdom

import type { MarketBarsOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { buildVolumeProfile } from "../../features/order-flow/volume-profile.ts";
import { VolumeProfileView } from "./volume-profile-view.tsx";

const testGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const render = (element: React.ReactElement) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
};

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

const BARS_DATA: MarketBarsOutput = {
  asOf: null,
  bars: [
    {
      c: 101,
      h: 102,
      l: 100,
      o: 100.5,
      t: Math.floor(Date.parse("2026-11-19T14:30:00Z") / 1000),
      v: 12_000,
    },
    {
      c: 102,
      h: 104,
      l: 100,
      o: 101,
      t: Math.floor(Date.parse("2026-11-20T14:30:00Z") / 1000),
      v: 20_000,
    },
    {
      c: 102,
      h: 102,
      l: 102,
      o: 102,
      t: Math.floor(Date.parse("2026-11-20T15:00:00Z") / 1000),
      v: 60_000,
    },
    {
      c: 105,
      h: 106,
      l: 103,
      o: 103,
      t: Math.floor(Date.parse("2026-11-20T15:30:00Z") / 1000),
      v: 8000,
    },
  ],
  cache: { ageSeconds: 0, hit: false, stale: false, ttlSeconds: 60 },
  contract: {
    conId: 1,
    currency: "USD",
    exchange: "SMART",
    lastTradeDateOrContractMonth: null,
    localSymbol: "SPY",
    longName: "SPDR S&P 500 ETF Trust",
    matches: 1,
    multiplier: null,
    secType: "STK",
    timeZoneId: "America/New_York",
  },
  count: 4,
  fetchedAt: "2026-11-20T16:00:00Z",
  receivedAt: "2026-11-20T16:00:01Z",
  request: {
    barSize: "30 mins",
    contractMonth: null,
    currency: "USD",
    duration: "5 D",
    exchange: "SMART",
    secType: "STK",
    symbol: "SPY",
    useRTH: true,
    whatToShow: "TRADES",
  },
  source: "ibkr-gateway",
};

describe("VolumeProfileView", () => {
  it("renders a definite empty state when no volume profile exists", () => {
    const el = render(<VolumeProfileView data={BARS_DATA} profile={null} />);
    expect(el.querySelector('[data-volume-profile="empty"]')).not.toBeNull();
    expect(el.textContent).toContain("No positive bar volume returned");
  });

  it("renders POC, VAH, VAL bars and switches sessions cleanly", () => {
    const profile = buildVolumeProfile(BARS_DATA.bars, "America/New_York");
    const el = render(<VolumeProfileView data={BARS_DATA} profile={profile} />);
    expect(
      el.querySelector('[data-volume-profile="2026-11-20"]')
    ).not.toBeNull();
    expect(el.querySelector('[data-vp-poc="true"]')).not.toBeNull();
    expect(el.textContent).toContain("POC");
    expect(el.textContent).toContain("VAH");
    expect(el.textContent).toContain("VAL");
    expect(el.textContent).toContain("102.00");

    const select = el.querySelector<HTMLButtonElement>(
      "[data-volume-profile-session]"
    );
    expect(select?.className).toContain("min-h-11");
    act(() => {
      select?.click();
    });
    const option = el.querySelector<HTMLElement>(
      '[data-option-value="2026-11-19"]'
    );
    act(() => {
      option?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(
      el.querySelector('[data-volume-profile="2026-11-19"]')
    ).not.toBeNull();
  });

  it("omits session selector when only one session exists", () => {
    const single = buildVolumeProfile(
      BARS_DATA.bars.slice(0, 1),
      "America/New_York"
    );
    const el = render(<VolumeProfileView data={BARS_DATA} profile={single} />);
    expect(el.querySelector("[data-volume-profile-session]")).toBeNull();
  });
});
