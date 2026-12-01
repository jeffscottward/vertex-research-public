// @vitest-environment jsdom
import type { OptionContract, OptionsChainOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createFakeOptionsChainGateway } from "./fake-gateways.ts";
import {
  buildLineSegments,
  formatLambdaSide,
  LAMBDA_TOOLTIP_LABEL,
  OptionsLambdaChart,
} from "./options-lambda-chart.tsx";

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

const render = async (
  chain: OptionsChainOutput,
  strikes: 10 | 20 | 40 | "all" = 20
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(<OptionsLambdaChart chain={chain} strikes={strikes} />)
  );
  return container;
};

const baseContract: OptionContract = {
  ask: 2.1,
  bid: 1.9,
  change: null,
  contractSymbol: "DEMO261106C00100000",
  flow: null,
  greeks: {
    delta: 0.5,
    gamma: 0.02,
    lambda: 25,
    rho: 0.01,
    theta: -0.05,
    vega: 0.1,
  },
  inTheMoney: false,
  iv: 0.25,
  last: 2,
  lastTradeAt: null,
  openInterest: 100,
  sources: {
    delta: "model",
    iv: "yahoo",
    openInterest: "yahoo",
    quote: "yahoo",
  },
  volume: 10,
};

describe("buildLineSegments", () => {
  it("breaks polyline segments across null gaps and drops single-point runs", () => {
    expect(
      buildLineSegments([
        { x: 10, y: 20 },
        { x: 20, y: 30 },
        { x: 30, y: null },
        { x: 40, y: 40 },
        { x: 50, y: null },
        { x: 60, y: 50 },
        { x: 70, y: 60 },
      ])
    ).toEqual(["10.0,20.0 20.0,30.0", "60.0,50.0 70.0,60.0"]);
    expect(buildLineSegments([{ x: 10, y: null }])).toEqual([]);
  });
});

describe("formatLambdaSide", () => {
  it("formats positive, negative, tiny-zero and missing Lambda states", () => {
    expect(
      formatLambdaSide({ call: baseContract, put: null, strike: 100 }, "call")
    ).toBe("+25.00");
    expect(
      formatLambdaSide(
        {
          call: null,
          put: {
            ...baseContract,
            greeks: { ...baseContract.greeks!, lambda: -14.256 },
          },
          strike: 100,
        },
        "put"
      )
    ).toBe("-14.26");
    expect(
      formatLambdaSide(
        {
          call: {
            ...baseContract,
            greeks: { ...baseContract.greeks!, lambda: -0.000_01 },
          },
          put: null,
          strike: 100,
        },
        "call"
      )
    ).toBe("0.00");
    expect(
      formatLambdaSide({ call: null, put: null, strike: 100 }, "call")
    ).toBe("no contract");
    expect(
      formatLambdaSide(
        { call: { ...baseContract, greeks: null }, put: null, strike: 100 },
        "call"
      )
    ).toBe("no greeks");
    expect(
      formatLambdaSide(
        {
          call: {
            ...baseContract,
            greeks: { ...baseContract.greeks!, lambda: null },
          },
          put: null,
          strike: 100,
        },
        "call"
      )
    ).toBe("no price");
  });
});

describe("OptionsLambdaChart", () => {
  it("renders Call and Put Lambda series, tooltip label, spot marker and interactive strike readout", async () => {
    const chain = await createFakeOptionsChainGateway().chain({
      symbol: "SPY",
    });
    const container = await render(chain, 20);
    expect(
      container.querySelector("[data-lambda-chart='ready']")
    ).not.toBeNull();
    expect(container.textContent).toContain("Lambda (Λ) by strike");
    expect(container.textContent).toContain(LAMBDA_TOOLTIP_LABEL);
    expect(container.querySelector("[data-lambda-spot]")).not.toBeNull();
    expect(
      container.querySelectorAll("[data-lambda-series='call']").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-lambda-series='put']").length
    ).toBeGreaterThan(0);

    const select = container.querySelector("select") as HTMLSelectElement;
    expect(select).not.toBeNull();
    const firstOption = select.options[0]?.value;
    expect(firstOption).toBeDefined();
    await act(async () => {
      select.value = firstOption as string;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(select.value).toBe(firstOption);
    // Accessible fallback table lists every visible strike.
    expect(container.querySelectorAll("table.sr-only tbody tr")).toHaveLength(
      20
    );
  });

  it("renders an explicit no-data state when no contract has computable Lambda", async () => {
    const chain = await createFakeOptionsChainGateway().chain({
      symbol: "SPY",
    });
    const noLambdaChain: OptionsChainOutput = {
      ...chain,
      rows: chain.rows.slice(0, 3).map((row) => ({
        ...row,
        call: row.call === null ? null : { ...row.call, greeks: null },
        put:
          row.put === null
            ? null
            : {
                ...row.put,
                greeks:
                  row.put.greeks === null
                    ? null
                    : { ...row.put.greeks, lambda: null },
              },
      })),
    };
    const container = await render(noLambdaChain, 10);
    expect(
      container.querySelector("[data-lambda-chart='empty']")
    ).not.toBeNull();
    expect(container.textContent).toContain("Not computed");
    expect(container.textContent).toContain(LAMBDA_TOOLTIP_LABEL);
  });

  it("handles a single strike, out-of-range spot, and missing side lambdas cleanly", async () => {
    const chain = await createFakeOptionsChainGateway().chain({
      symbol: "SPY",
    });
    const singleStrike: OptionsChainOutput = {
      ...chain,
      rows: [
        {
          call: baseContract,
          put: {
            ...baseContract,
            greeks: { ...baseContract.greeks!, lambda: null },
          },
          strike: 100,
        },
      ],
      spot: null,
    };
    const container = await render(singleStrike, 10);
    expect(
      container.querySelector("[data-lambda-chart='ready']")
    ).not.toBeNull();
    expect(container.querySelector("[data-lambda-spot]")).toBeNull();
    expect(container.textContent).toContain("+25.00");
    expect(container.textContent).toContain("no price");

    // Also cover call=null with positive put lambda and spot outside strike range.
    const putOnly: OptionsChainOutput = {
      ...chain,
      rows: [
        {
          call: null,
          put: {
            ...baseContract,
            greeks: { ...baseContract.greeks!, lambda: -10 },
          },
          strike: 100,
        },
        {
          call: null,
          put: {
            ...baseContract,
            greeks: { ...baseContract.greeks!, lambda: -8 },
          },
          strike: 105,
        },
      ],
      spot: 200,
    };
    const putContainer = await render(putOnly, 10);
    expect(
      putContainer.querySelector("[data-lambda-chart='ready']")
    ).not.toBeNull();
    expect(putContainer.querySelector("[data-lambda-spot]")).toBeNull();
    expect(putContainer.textContent).toContain("-10.00");
    expect(putContainer.textContent).toContain("no contract");
  });
});
