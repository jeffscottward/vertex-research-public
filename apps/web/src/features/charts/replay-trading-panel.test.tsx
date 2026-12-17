// @vitest-environment jsdom
import {
  createInitialReplayPaperState,
  type ReplayPaperAction,
  type ReplayPaperState,
  replayPaperReducer,
} from "@darkfactory/api";
import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PaperTicketDraft } from "../../components/portal/paper-orders.tsx";
import { ReplayTradingPanel } from "./replay-trading-panel.tsx";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.UTC(2025, 0, 10, 14, 30, 0);

const Harness = ({
  initialState,
  onLoadTicket,
  secType = "STK",
  symbol = "SPY",
}: Readonly<{
  initialState: ReplayPaperState;
  onLoadTicket?: (draft: PaperTicketDraft) => void;
  secType?: string;
  symbol?: string;
}>) => {
  const [state, dispatch] = useReducer(replayPaperReducer, initialState);
  return (
    <ReplayTradingPanel
      dispatch={dispatch}
      {...(onLoadTicket === undefined ? {} : { onLoadTicket })}
      secType={secType}
      state={state}
      symbol={symbol}
    />
  );
};

const setInput = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

describe("ReplayTradingPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  const buttonByText = (text: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(text)
    );
    if (found === undefined) throw new Error(`Button not found: ${text}`);
    return found;
  };

  it("shows equity-only notice on non-STK (futures) charts", async () => {
    const state = createInitialReplayPaperState("ES");
    await act(async () => {
      root.render(
        <Harness initialState={state} secType="CONTFUT" symbol="ES" />
      );
    });
    expect(container.textContent).toContain(
      "Replay option trading is available for equity/ETF charts (STK)"
    );
    expect(container.textContent).toContain("CONTFUT");
  });

  it("opens, closes, resets replay trades, handles all structures, and loads drafts into Paper ticket", async () => {
    const synced = replayPaperReducer(createInitialReplayPaperState("SPY"), {
      spot: 500,
      timestamp: T0,
      type: "sync-bar",
    });
    const drafts: PaperTicketDraft[] = [];

    await act(async () => {
      root.render(
        <Harness
          initialState={synced}
          onLoadTicket={(d) => drafts.push(d)}
          symbol="SPY"
        />
      );
    });

    expect(container.textContent).toContain(
      "Replay simulation · Modeled Black-Scholes"
    );
    expect(container.textContent).toContain("$500.00");

    // Open a long call replay trade
    await act(async () => {
      buttonByText("Open replay trade").click();
    });
    expect(container.textContent).toContain("Open replay positions (1)");

    // Load single call draft into paper ticket
    await act(async () => {
      buttonByText("Load into Paper ticket").click();
    });
    expect(drafts[0]).toMatchObject({
      mode: "single",
      right: "C",
      symbol: "SPY",
    });

    // Close the open replay trade
    await act(async () => {
      buttonByText("Close").click();
    });
    expect(container.textContent).toContain("Closed replay trades (1)");

    // Switch to bull-call-debit, adjust inputs, click ATM, load vertical draft
    expect(container.querySelector("select")).toBeNull();
    const select = container.querySelector<HTMLButtonElement>(
      '[role="combobox"][aria-label="Structure"]'
    ) as HTMLButtonElement;
    await act(async () => {
      select.click();
    });
    await act(async () => {
      container
        .querySelector<HTMLElement>('[data-option-value="bull-call-debit"]')
        ?.click();
    });
    const inputs = [...container.querySelectorAll<HTMLInputElement>("input")];
    await act(async () => {
      setInput(inputs[0] as HTMLInputElement, "495");
      setInput(inputs[1] as HTMLInputElement, "10");
      setInput(inputs[2] as HTMLInputElement, "45");
      setInput(inputs[3] as HTMLInputElement, "30");
      setInput(inputs[4] as HTMLInputElement, "2");
    });
    await act(async () => {
      buttonByText("ATM").click();
    });
    await act(async () => {
      buttonByText("Load into Paper ticket").click();
    });
    expect(drafts[1]).toMatchObject({
      mode: "vertical",
      right: "C",
      shortStrike: "510",
      verticalPreset: "bull-call-debit",
    });

    // Switch to bear-put-debit and load vertical draft
    await act(async () => {
      select.click();
    });
    await act(async () => {
      container
        .querySelector<HTMLElement>('[data-option-value="bear-put-debit"]')
        ?.click();
    });
    await act(async () => {
      buttonByText("Load into Paper ticket").click();
    });
    expect(drafts[2]).toMatchObject({
      mode: "vertical",
      right: "P",
      shortStrike: "490",
      verticalPreset: "bear-put-debit",
    });

    // Reset replay
    await act(async () => {
      buttonByText("Reset replay").click();
    });
    expect(container.textContent).not.toContain("Closed replay trades");
  });

  it("handles idle spot, roundStrike mid/low bands, errors, and absent onLoadTicket", async () => {
    const dispatch = vi.fn<(action: ReplayPaperAction) => void>();
    const withError: ReplayPaperState = {
      ...createInitialReplayPaperState("F"),
      lastError: "Manual replay error",
    };
    await act(async () => {
      root.render(
        <ReplayTradingPanel
          dispatch={dispatch}
          secType="STK"
          state={withError}
          symbol="F"
        />
      );
    });
    expect(container.textContent).toContain("Manual replay error");
    expect(container.textContent).not.toContain("Load into Paper ticket");

    // Low price (< 20) and mid price (20..199) rounding bands + winning closed trade (+$ sign)
    const lowSynced = replayPaperReducer(createInitialReplayPaperState("F"), {
      spot: 12.3,
      timestamp: T0,
      type: "sync-bar",
    });
    await act(async () => {
      root.render(
        <ReplayTradingPanel
          dispatch={dispatch}
          secType="STK"
          state={lowSynced}
          symbol="F"
        />
      );
    });
    const midSynced = replayPaperReducer(createInitialReplayPaperState("AMD"), {
      spot: 95.4,
      timestamp: T0,
      type: "sync-bar",
    });
    let withProfit = replayPaperReducer(midSynced, {
      request: {
        dte: 30,
        iv: 0.25,
        quantity: 1,
        spreadWidth: 5,
        strike: 95,
        structure: "long-call",
      },
      type: "open",
    });
    withProfit = replayPaperReducer(withProfit, {
      spot: 105,
      timestamp: T0 + 86_400_000,
      type: "sync-bar",
    });
    withProfit = replayPaperReducer(withProfit, {
      tradeId: "replay-1",
      type: "close",
    });
    await act(async () => {
      root.render(
        <ReplayTradingPanel
          dispatch={dispatch}
          secType="STK"
          state={withProfit}
          symbol="AMD"
        />
      );
    });
    expect(container.textContent).toContain("+$");
    expect(container.textContent).toContain("100%");
    await act(async () => {
      buttonByText("ATM").click();
    });
  });
});
