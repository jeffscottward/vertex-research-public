// @vitest-environment jsdom

import type { GoLiveQueueOutput } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DraftsAndOrders } from "./drafts-and-orders.tsx";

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

  it("renders realized outcome when a planned trade has a matching closing fill", () => {
    const el = mount(
      <JournalReport
        executions={[
          {
            avgPrice: 6.5,
            commission: 1.0,
            exchange: "SMART",
            execId: "e-9001.01",
            localSymbol: "SPY270115C500",
            orderRef: "ref-9001",
            permId: 9001,
            price: 6.5,
            realized: 149.0,
            secType: "OPT",
            shares: 1,
            side: "SLD",
            symbol: "SPY",
            time: "20261211 10:15:00 US/Eastern",
          },
        ]}
        plans={[
          {
            attachedExitPlan: {
              entryThesis: "Winner plan",
              profitTargetPrice: 6.5,
              stopLossPrice: 3.5,
            },
            contractLabel: "SPY 20270115 500/505C",
            entryPrice: 5.0,
            id: "plan-win-1",
            permId: 9001,
            quantity: 1,
            status: "closed",
            symbol: "SPY",
          },
        ]}
      />
    );
    expect(el.textContent).toContain("winner (+$149.00)");
  });
});

describe("DraftsAndOrders payoff dialog trigger", () => {
  it("opens and closes payoff dialog from both draft and working order rows", async () => {
    const el = mount(
      <DraftsAndOrders
        gateway={{
          drafts: async () =>
            ({
              drafts: [
                {
                  approvedAt: null,
                  approvedOrder: null,
                  approvedRoom: null,
                  entryBasis: "signal_today",
                  exitRule: "owner_standing_rule_v1",
                  expiry: "20270115",
                  id: "draft-1",
                  kind: "entry",
                  longStrike: 100,
                  notApprovable: [],
                  order: {
                    attachedExitPlan: {
                      entryThesis: "Draft thesis",
                      profitTargetPrice: 6.0,
                      stopLossPrice: 4.0,
                    },
                    legs: [
                      {
                        expiry: "20270115",
                        ratio: 1,
                        right: "C",
                        side: "BUY",
                        strike: 100,
                      },
                      {
                        expiry: "20270115",
                        ratio: 1,
                        right: "C",
                        side: "SELL",
                        strike: 105,
                      },
                    ],
                    limitPrice: 5.0,
                    quantity: 1,
                    symbol: "AAPL",
                  },
                  planId: "plan-1",
                  planVersion: 1,
                  precheck: null,
                  quote: {
                    ask: 5.1,
                    asOf: "2026-12-11T15:00:00Z",
                    bid: 4.9,
                    mid: 5.0,
                    source: "ibkr_live",
                  },
                  reason: "Signal",
                  rejectedAt: null,
                  send: null,
                  shortStrike: 105,
                  sizing: {
                    budgetUsd: 1000,
                    maxLoss: 500,
                    quantity: 1,
                    reason: "sized",
                  },
                  sleeveId: "sleeve-1",
                  sleeveName: "Sleeve 1",
                  state: "proposed",
                  structure: "callDebitVertical",
                  symbol: "AAPL",
                  tradingDay: "2026-12-11",
                } as never,
              ],
              node: {
                badge: "running-disarmed",
                detail: null,
                readFailure: null,
              },
              plan: null,
              tradingDay: "2026-12-11",
            }) as unknown as GoLiveQueueOutput,
          orders: async () => ({
            gates: {
              killSwitch: false,
              mode: "live",
              optionsOnly: true,
              ordersEnabled: true,
            },
            netLiquidation: 100_000,
            openOrders: [
              {
                attachedExitPlan: {
                  entryThesis: "Order thesis",
                  profitTargetPrice: 7.0,
                  stopLossPrice: 3.0,
                },
                cancellable: true,
                expiry: "20270115",
                limitPrice: 5.0,
                orderRef: "ref-1",
                orderType: "LMT",
                permId: 42,
                quantity: 1,
                right: "C",
                secType: "OPT",
                side: "BUY",
                status: "Submitted",
                strike: 100,
                symbol: "QQQ",
              },
            ],
          }),
        }}
      />
    );
    await act(async () => {
      await Promise.resolve();
    });
    const triggers = el.querySelectorAll<HTMLButtonElement>(
      "[data-payoff-trigger]"
    );
    expect(triggers.length).toBe(2);
    act(() => {
      triggers[0]?.click();
    });
    expect(document.body.textContent).toContain("Draft thesis");
    const closeBtn = document.body.querySelector<HTMLButtonElement>(
      '[role="dialog"] button'
    );
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn?.click();
    });
    act(() => {
      triggers[1]?.click();
    });
    expect(document.body.textContent).toContain("Order thesis");
  });
});
