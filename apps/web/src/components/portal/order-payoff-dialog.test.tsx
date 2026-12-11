// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { OrderPayoffChart } from "./order-payoff-chart.tsx";
import { OrderPayoffDialog } from "./order-payoff-dialog.tsx";
import { buildOrderPayoffSummary } from "./order-payoff-model.ts";
import { JournalReport } from "./trade-journal.tsx";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const mount = (element: ReactElement): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
};

describe("OrderPayoffChart and OrderPayoffDialog", () => {
  it("renders debit payoff chart and dialog KPIs with attached exits and thesis", () => {
    const summary = buildOrderPayoffSummary({
      attachedExitPlan: {
        entryThesis: "Breakout above 20-day high",
        profitTargetPrice: 6.0,
        stopLossPrice: 4.0,
      },
      contractLabel: "AAPL 20270115 100C",
      entryPrice: 5.0,
      quantity: 2,
      status: "approved",
      symbol: "AAPL",
    });

    const chartEl = mount(<OrderPayoffChart summary={summary} />);
    expect(chartEl.querySelector("[data-order-payoff-chart]")).not.toBeNull();
    expect(chartEl.textContent).toContain("TP $6.00");
    expect(chartEl.textContent).toContain("SL $4.00");
    expect(chartEl.textContent).toContain("BE $5.00");

    act(() => root?.unmount());
    document.body.innerHTML = "";

    let closed = false;
    mount(
      <OrderPayoffDialog
        onOpenChange={(open) => {
          if (!open) closed = true;
        }}
        order={{
          attachedExitPlan: {
            entryThesis: "Breakout above 20-day high",
            profitTargetPrice: 6.0,
            stopLossPrice: 4.0,
          },
          contractLabel: "AAPL 20270115 100C",
          entryPrice: 5.0,
          quantity: 2,
          status: "approved",
          symbol: "AAPL",
        }}
      />
    );
    expect(document.body.textContent).toContain("Breakout above 20-day high");
    expect(document.body.textContent).toContain("1 : 1.00");
    const closeBtn = document.body.querySelector("button");
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn?.click();
    });
    expect(closed).toBe(true);
  });

  it("renders missing-exit states when attachedExitPlan is absent", () => {
    mount(
      <OrderPayoffDialog
        onOpenChange={() => undefined}
        order={{
          attachedExitPlan: null,
          contractLabel: "MSFT 20270115 400C",
          entryPrice: 8.0,
          quantity: 1,
          status: "proposed",
          symbol: "MSFT",
        }}
      />
    );
    expect(document.body.textContent).toContain("Missing profit target");
    expect(document.body.textContent).toContain("Missing stop exit");
    expect(document.body.textContent).toContain("Needs both exits");
    expect(document.body.textContent).toContain(
      "No two-sided attached exit plan recorded on this order yet."
    );
  });

  it("renders closed dialog cleanly when order is null", () => {
    mount(<OrderPayoffDialog onOpenChange={() => undefined} order={null} />);
    expect(document.body.querySelector("[data-payoff-kpis]")).toBeNull();
  });
});

describe("JournalReport with attached exit plans", () => {
  it("renders planned and attached exit journal even when executions are empty", () => {
    const el = mount(
      <JournalReport
        executions={[]}
        plans={[
          {
            attachedExitPlan: {
              entryThesis: "Defined-risk vertical entry",
              profitTargetPrice: 6.5,
              stopLossPrice: 3.5,
            },
            contractLabel: "SPY 20270115 500/505C",
            entryPrice: 5.0,
            id: "plan-1",
            permId: 9001,
            quantity: 1,
            status: "prepared",
            symbol: "SPY",
          },
        ]}
      />
    );
    expect(el.textContent).toContain("Planned & attached exit journal");
    expect(el.textContent).toContain("Defined-risk vertical entry");
    expect(el.textContent).toContain("$6.50");
    expect(el.textContent).toContain("$3.50");
  });
});
