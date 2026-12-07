// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { FlowSentimentGauge } from "./flow-sentiment-gauge.tsx";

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

describe("FlowSentimentGauge", () => {
  it("renders a definite empty state when no directional premium exists", () => {
    const el = render(
      <FlowSentimentGauge bearishPremium={0} bullishPremium={0} />
    );
    expect(
      el.querySelector('[data-flow-sentiment-gauge="empty"]')
    ).not.toBeNull();
    expect(el.textContent).toContain("No directional options premium");
  });

  it("renders bullish, bearish, and neutral dial states with optional subtitle", () => {
    const bull = render(
      <FlowSentimentGauge
        bearishPremium={3_800_000}
        bullishPremium={6_200_000}
        subtitle="SPY options flow"
      />
    );
    expect(
      bull.querySelector('[data-flow-sentiment-gauge="bullish"]')
    ).not.toBeNull();
    expect(bull.querySelector("[data-flow-sentiment-needle]")).not.toBeNull();
    expect(bull.textContent).toContain("62% bullish premium");
    expect(bull.textContent).toContain("$6.2M bullish · $3.8M bearish");
    expect(bull.textContent).toContain("SPY options flow");

    act(() => {
      root?.render(
        <FlowSentimentGauge
          bearishPremium={7_000_000}
          bullishPremium={3_000_000}
        />
      );
    });
    expect(
      bull.querySelector('[data-flow-sentiment-gauge="bearish"]')
    ).not.toBeNull();
    expect(bull.textContent).toContain("70% bearish premium");

    act(() => {
      root?.render(
        <FlowSentimentGauge
          bearishPremium={5_000_000}
          bullishPremium={5_000_000}
        />
      );
    });
    expect(
      bull.querySelector('[data-flow-sentiment-gauge="neutral"]')
    ).not.toBeNull();
    expect(bull.textContent).toContain("50% bullish · balanced");
  });
});
