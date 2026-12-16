// @vitest-environment jsdom

import type { VolatilitySection } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { IvSkewChart } from "./iv-skew-chart.tsx";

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

const SKEW: VolatilitySection["skew"] = [
  { delta: -10, expiry: "2026-12-18", iv: 0.31, target: -10 },
  { delta: -25, expiry: "2026-12-18", iv: 0.27, target: -25 },
  { delta: 25, expiry: "2026-12-18", iv: 0.22, target: 25 },
  { delta: 10, expiry: "2026-12-18", iv: 0.25, target: 10 },
  { delta: -25, expiry: "2027-01-15", iv: 0.24, target: -25 },
  { delta: 25, expiry: "2027-01-15", iv: 0.21, target: 25 },
];

const TERM: VolatilitySection["termStructure"] = [
  { atmIv: 0.2, dte: 16, expiry: "2026-12-18" },
];

describe("IvSkewChart", () => {
  it("renders a definite empty state when fewer than two skew points exist", () => {
    const el = render(<IvSkewChart skew={[]} termStructure={[]} />);
    expect(el.querySelector('[data-iv-skew-chart="empty"]')).not.toBeNull();
    expect(el.textContent).toContain("fewer than two delta points with IV");
  });

  it("renders the purple skew polyline, cyan ATM marker, puts/calls labels and expiry switcher", () => {
    const el = render(<IvSkewChart skew={SKEW} termStructure={TERM} />);
    expect(
      el.querySelector('[data-iv-skew-chart="2026-12-18"]')
    ).not.toBeNull();
    expect(el.querySelector("[data-iv-skew-line]")).not.toBeNull();
    expect(el.querySelector("[data-iv-skew-atm]")).not.toBeNull();
    expect(el.textContent).toContain("ATM 20.0%");
    expect(el.textContent).toContain("25Δ skew +5.0 pts");
    expect(el.textContent).toContain("puts");
    expect(el.textContent).toContain("calls");

    const select = el.querySelector<HTMLButtonElement>("[data-iv-skew-expiry]");
    expect(select?.className).toContain("min-h-11");
    act(() => {
      select?.click();
    });
    const option = el.querySelector<HTMLElement>(
      '[data-option-value="2027-01-15"]'
    );
    act(() => {
      option?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(
      el.querySelector('[data-iv-skew-chart="2027-01-15"]')
    ).not.toBeNull();
    expect(el.textContent).toContain("ATM");
  });

  it("omits the expiry selector when only one expiry is available", () => {
    const el = render(
      <IvSkewChart skew={SKEW.slice(0, 4)} termStructure={[]} />
    );
    expect(el.querySelector("[data-iv-skew-expiry]")).toBeNull();
    expect(el.textContent).toContain("ATM");
  });
});
