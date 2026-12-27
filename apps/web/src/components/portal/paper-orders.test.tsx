// @vitest-environment jsdom
import type {
  ApiClient,
  PaperComboPreviewOutput,
  PaperOrdersStatus,
  PaperSinglePreviewOutput,
} from "@darkfactory/api";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ client: null as ApiClient | null }));
vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn(() => runtime.client),
}));

import {
  buildPaperSingleInput,
  buildPaperVerticalInput,
  PaperOrders,
} from "./paper-orders.tsx";
import { settleAfterTeardown } from "../../test/settle-after-teardown.ts";
import {
  createBrowserPaperOrdersGateway,
  type PaperOrdersGateway,
  paperOrderErrorMessage,
} from "./paper-orders-client.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_STATUS: PaperOrdersStatus = {
  account: {
    buyingPower: 99_200,
    cash: 100_200,
    identity: "paper",
    netLiquidation: 100_000,
    openPositionValue: -200,
    realizedPnl: 150,
    reservedCollateral: 1000,
    resetCount: 0,
    startingCash: 100_000,
    valuationNote: "Marked at entry · no live IBKR option feed",
  },
  fills: [
    {
      fillPrice: 2.5,
      filledAt: "2026-11-25T16:00:00.000Z",
      id: "f1",
      identity: "paper",
      kind: "single",
      label: "SPY 20270115 500C BUY x1",
      netCashDelta: -250,
      orderId: "o-old",
      quantity: 1,
      realizedPnl: null,
      symbol: "SPY",
    },
    {
      fillPrice: 4.0,
      filledAt: "2026-11-25T16:05:00.000Z",
      id: "f2",
      identity: "paper",
      kind: "single",
      label: "SPY 20270115 500C SELL x1",
      netCashDelta: 400,
      orderId: "o-old-2",
      quantity: 1,
      realizedPnl: 150,
      symbol: "SPY",
    },
  ],
  identity: "paper",
  orders: [
    {
      collateralDelta: 0,
      createdAt: "2026-11-25T16:00:00.000Z",
      fillPrice: null,
      id: "o-work-1",
      identity: "paper",
      kind: "single",
      legs: [
        { expiry: "20270115", ratio: 1, right: "C", side: "BUY", strike: 500 },
      ],
      limitPrice: 2.5,
      maxLoss: 250,
      orderRef: "ref-1",
      quantity: 1,
      side: "BUY",
      status: "working",
      structure: "long-option",
      symbol: "SPY",
      updatedAt: "2026-11-25T16:00:00.000Z",
    },
  ],
  positions: [
    {
      avgPrice: 2.5,
      expiry: "20270115",
      id: "p-long",
      identity: "paper",
      markValue: 250,
      quantity: 1,
      right: "C",
      strike: 500,
      symbol: "SPY",
      updatedAt: "2026-11-25T16:00:00.000Z",
    },
    {
      avgPrice: 3.0,
      expiry: "20270115",
      id: "p-short",
      identity: "paper",
      markValue: -300,
      quantity: -1,
      right: "P",
      strike: 490,
      symbol: "SPY",
      updatedAt: "2026-11-25T16:00:00.000Z",
    },
  ],
};

const EMPTY_STATUS: PaperOrdersStatus = {
  account: {
    ...BASE_STATUS.account,
    realizedPnl: -50,
  },
  fills: [],
  identity: "paper",
  orders: [],
  positions: [],
};

const SINGLE_PREVIEW: PaperSinglePreviewOutput = {
  confirmToken: "paper-tok-single-1234567890",
  expiresAt: "2026-11-25T16:02:00.000Z",
  identity: "paper",
  jevAdvisory: { stance: "BULLISH", state: "fresh" },
  maxLoss: 250,
  maxLossPct: 0.25,
  review: {
    accepted: true,
    cap: {
      afterOrder: 250,
      afterOrderPct: 0.25,
      kind: "short-dated",
      label: "short-dated",
      limitAmount: 2000,
      limitPct: 2,
      openPremium: 0,
    },
    contractLabel: "SPY 20270115 500 call",
    daysToExpiry: 51,
    heldContracts: 0,
    netLiquidation: 100_000,
    order: {
      expiry: "20270115",
      limitPrice: 2.5,
      orderType: "LMT",
      quantity: 1,
      right: "C",
      secType: "OPT",
      side: "BUY",
      strike: 500,
      symbol: "SPY",
    },
    premium: 250,
    premiumPctNlv: 0.25,
    reasons: [],
  },
  structure: "long-option",
};

const COMBO_PREVIEW: PaperComboPreviewOutput = {
  confirmToken: "paper-tok-combo-1234567890",
  expiresAt: "2026-11-25T16:02:00.000Z",
  identity: "paper",
  jevAdvisory: { stance: null, state: "none" },
  maxLoss: 800,
  maxLossPct: 0.8,
  review: {
    accepted: true,
    label: "SPY combo x1: BUY 20270115 490P / SELL 20270115 500P",
    netAmount: -200,
    order: {
      legs: [
        { expiry: "20270115", ratio: 1, right: "P", side: "BUY", strike: 490 },
        { expiry: "20270115", ratio: 1, right: "P", side: "SELL", strike: 500 },
      ],
      limitPrice: -2.0,
      quantity: 1,
      symbol: "SPY",
    },
    reasons: [],
  },
  structure: "credit-vertical",
};

const makeGateway = (
  overrides: Partial<PaperOrdersGateway> = {}
): PaperOrdersGateway => ({
  status: vi.fn(async () => BASE_STATUS),
  preview: vi.fn(async () => SINGLE_PREVIEW),
  submit: vi.fn(async () => ({
    fill: BASE_STATUS.fills[0] ?? null,
    identity: "paper" as const,
    message: "Paper order filled in PostgreSQL ledger.",
    order: BASE_STATUS.orders[0] as PaperOrdersStatus["orders"][number],
  })),
  comboPreview: vi.fn(async () => COMBO_PREVIEW),
  comboSubmit: vi.fn(async () => ({
    fill: null,
    identity: "paper" as const,
    message: "Paper vertical order recorded as working.",
    order: BASE_STATUS.orders[0] as PaperOrdersStatus["orders"][number],
  })),
  fill: vi.fn(async () => ({
    fill: BASE_STATUS.fills[0] ?? null,
    identity: "paper" as const,
    message: "Simulated paper fill recorded.",
    order: BASE_STATUS.orders[0] as PaperOrdersStatus["orders"][number],
  })),
  cancel: vi.fn(async () => ({
    identity: "paper" as const,
    message: "Working paper order cancelled.",
    order: BASE_STATUS.orders[0] as PaperOrdersStatus["orders"][number],
  })),
  reset: vi.fn(async () => ({
    account: BASE_STATUS.account,
    identity: "paper" as const,
    message: "Paper account reset to $50,000.",
  })),
  ...overrides,
});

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

describe("paper-orders-client", () => {
  it("forwards every browser gateway call and formats error messages", async () => {
    const mockPaper = makeGateway();
    runtime.client = { paperOrders: mockPaper } as unknown as ApiClient;
    const gw = createBrowserPaperOrdersGateway();
    await gw.status({});
    await gw.preview(SINGLE_PREVIEW.review.order);
    await gw.submit({
      confirm: true,
      confirmToken: "tok-1234567890123456",
      fillImmediately: true,
      order: SINGLE_PREVIEW.review.order,
    });
    await gw.comboPreview(COMBO_PREVIEW.review.order);
    await gw.comboSubmit({
      confirm: true,
      confirmToken: "tok-1234567890123456",
      fillImmediately: false,
      order: COMBO_PREVIEW.review.order,
    });
    await gw.fill({ orderId: "o1" });
    await gw.cancel({ orderId: "o1" });
    await gw.reset({ confirm: true, startingCash: 100_000 });
    expect(mockPaper.status).toHaveBeenCalledTimes(1);
    expect(mockPaper.reset).toHaveBeenCalledTimes(1);

    expect(paperOrderErrorMessage(new Error("Bad order"))).toBe("Bad order");
    expect(paperOrderErrorMessage({ message: "   " })).toBe(
      "Paper order request failed"
    );
    expect(paperOrderErrorMessage("plain")).toBe("Paper order request failed");
  });
});

describe("buildPaperSingleInput and buildPaperVerticalInput", () => {
  it("normalizes symbols, expiry dashes, and debit/credit signs", () => {
    expect(
      buildPaperSingleInput({
        expiry: "2027-01-15",
        limitPrice: "2.5",
        quantity: "2",
        right: "C",
        side: "BUY",
        strike: "500",
        symbol: " spy ",
      })
    ).toMatchObject({ expiry: "20270115", symbol: "SPY", limitPrice: 2.5 });

    const bullCall = buildPaperVerticalInput({
      expiry: "2027-01-15",
      longStrike: "500",
      netLimit: "3",
      preset: "bull-call-debit",
      quantity: "1",
      shortStrike: "510",
      symbol: "spy",
    });
    expect(bullCall.limitPrice).toBe(3);
    expect(bullCall.legs[0]?.right).toBe("C");

    const bullPut = buildPaperVerticalInput({
      expiry: "2027-01-15",
      longStrike: "490",
      netLimit: "2",
      preset: "bull-put-credit",
      quantity: "1",
      shortStrike: "500",
      symbol: "spy",
    });
    expect(bullPut.limitPrice).toBe(-2);
    expect(bullPut.legs[0]?.right).toBe("P");

    const bearCall = buildPaperVerticalInput({
      expiry: "2027-01-15",
      longStrike: "520",
      netLimit: "1.5",
      preset: "bear-call-credit",
      quantity: "1",
      shortStrike: "510",
      symbol: "spy",
    });
    expect(bearCall.limitPrice).toBe(-1.5);
    expect(bearCall.legs[0]?.right).toBe("C");
  });
});

describe("PaperOrders component", () => {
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

  it("loads status, submits single & vertical orders, handles working fill/cancel, close prefill, and reset", async () => {
    const gw = makeGateway();
    await act(async () => {
      root.render(<PaperOrders gateway={gw} />);
    });

    expect(container.textContent).toContain(
      "Paper account · Simulated PostgreSQL ledger"
    );
    expect(container.textContent).toContain("Close as combo");

    // Pre-fill close from open long position
    await act(async () => {
      buttonByText("Close").click();
    });
    const symInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="SPY"]'
    );
    expect(symInput?.value).toBe("SPY");

    // Edit inputs on single form and preview + edit + preview + submit
    const formInputs = [
      ...container.querySelectorAll<HTMLInputElement>("form input"),
    ];
    const selects = [
      ...container.querySelectorAll<HTMLSelectElement>("select"),
    ];
    await act(async () => {
      setInput(formInputs[0] as HTMLInputElement, "AAPL");
      setInput(formInputs[1] as HTMLInputElement, "20270219");
      setInput(formInputs[2] as HTMLInputElement, "200");
      setInput(formInputs[3] as HTMLInputElement, "2");
      setInput(formInputs[4] as HTMLInputElement, "3.25");
      setInput(selects[0] as HTMLSelectElement, "P");
      setInput(selects[1] as HTMLSelectElement, "BUY");
    });

    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(container.textContent).toContain("Paper order review");
    expect(container.textContent).toContain("JEV advisory (fresh): BULLISH");

    // Toggle Edit order then re-preview and submit
    await act(async () => {
      buttonByText("Edit order").click();
    });
    expect(container.querySelector('[data-paper-review="single"]')).toBeNull();

    // Uncheck fill immediately to cover working label branch
    const checkbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]'
    );
    await act(async () => {
      checkbox?.click();
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(container.textContent).toContain("Confirm working paper order");
    await act(async () => {
      buttonByText("Confirm working paper order").click();
    });
    expect(gw.submit).toHaveBeenCalledTimes(1);

    // Working order simulate fill & cancel
    await act(async () => {
      buttonByText("Simulate fill").click();
    });
    expect(gw.fill).toHaveBeenCalledWith({ orderId: "o-work-1" });
    await act(async () => {
      buttonByText("Cancel").click();
    });
    expect(gw.cancel).toHaveBeenCalledWith({ orderId: "o-work-1" });

    // Switch to vertical spread mode, fill inputs, preview, edit, re-preview & confirm
    await act(async () => {
      buttonByText("Vertical spread").click();
    });
    const vInputs = [
      ...container.querySelectorAll<HTMLInputElement>("form input"),
    ];
    const vSelect = container.querySelector<HTMLSelectElement>("select");
    await act(async () => {
      setInput(vInputs[0] as HTMLInputElement, "SPY");
      setInput(vInputs[1] as HTMLInputElement, "20270115");
      setInput(vInputs[2] as HTMLInputElement, "490");
      setInput(vInputs[3] as HTMLInputElement, "500");
      setInput(vInputs[4] as HTMLInputElement, "2");
      setInput(vInputs[5] as HTMLInputElement, "2");
      setInput(vSelect as HTMLSelectElement, "bull-put-credit");
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(container.textContent).toContain("Paper spread review");
    expect(container.textContent).toContain("Confirm working paper spread");

    // Re-check fill immediately so both button labels are covered
    await act(async () => {
      checkbox?.click();
    });
    expect(container.textContent).toContain("Confirm & fill paper spread");
    await act(async () => {
      buttonByText("Edit spread").click();
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    await act(async () => {
      buttonByText("Confirm & fill paper spread").click();
    });
    expect(gw.comboSubmit).toHaveBeenCalledTimes(1);

    // Switch back to single mode
    await act(async () => {
      buttonByText("Single option").click();
    });

    // Reset account flow
    await act(async () => {
      buttonByText("Reset paper account").click();
    });
    const resetInput = container.querySelector<HTMLInputElement>(
      'input[type="number"]'
    );
    await act(async () => {
      setInput(resetInput as HTMLInputElement, "50000");
    });
    const resetForm = container.querySelectorAll("form")[0];
    await act(async () => {
      resetForm?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(gw.reset).toHaveBeenCalledWith({
      confirm: true,
      startingCash: 50_000,
    });
  });

  it("handles initialDraft (single & vertical), rejected previews, empty tables, and gateway errors", async () => {
    const rejectedSingle: PaperSinglePreviewOutput = {
      ...SINGLE_PREVIEW,
      confirmToken: null,
      jevAdvisory: { stance: null, state: "stale" },
      maxLoss: null,
      maxLossPct: null,
      review: {
        ...SINGLE_PREVIEW.review,
        accepted: false,
        reasons: ["Max loss exceeds 2%."],
      },
      structure: "rejected",
    };
    const rejectedCombo: PaperComboPreviewOutput = {
      ...COMBO_PREVIEW,
      confirmToken: null,
      maxLoss: null,
      maxLossPct: null,
      review: {
        ...COMBO_PREVIEW.review,
        accepted: false,
        reasons: ["Invalid vertical."],
      },
      structure: "rejected",
    };
    const gw = makeGateway({
      status: vi.fn(async () => EMPTY_STATUS),
      preview: vi.fn(async () => rejectedSingle),
      comboPreview: vi.fn(async () => rejectedCombo),
    });

    await act(async () => {
      root.render(
        <PaperOrders
          gateway={gw}
          initialDraft={{
            expiry: "20270115",
            limitPrice: "2.5",
            mode: "single",
            quantity: "1",
            right: "C",
            strike: "500",
            symbol: "SPY",
          }}
        />
      );
    });
    expect(container.textContent).toContain("No working paper orders.");
    expect(container.textContent).toContain("No open paper positions.");
    expect(container.textContent).toContain("No paper fills yet.");

    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(container.textContent).toContain("Rejected by rules");
    expect(container.textContent).toContain("Max loss exceeds 2%.");
    expect(container.textContent).toContain("Risk-reducing close");
    expect(container.textContent).toContain("JEV advisory (stale): none");

    // Switch initialDraft to vertical and trigger rejected combo preview
    await act(async () => {
      root.render(
        <PaperOrders
          gateway={gw}
          initialDraft={{
            expiry: "20270115",
            limitPrice: "2.5",
            mode: "vertical",
            quantity: "1",
            right: "C",
            strike: "500",
            symbol: "SPY",
          }}
        />
      );
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(container.textContent).toContain("Invalid vertical.");

    // Gateway error handling on status & action
    const errGw = makeGateway({
      status: vi.fn(async () => {
        throw new Error("Status unavailable");
      }),
      preview: vi.fn(async () => {
        throw new Error("Preview failed");
      }),
    });
    await act(async () => {
      root.render(<PaperOrders gateway={errGw} initialDraft={null} />);
    });
    expect(container.textContent).toContain("Status unavailable");
    await act(async () => {
      buttonByText("Single option").click();
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(container.textContent).toContain("Preview failed");
  });

  it("aborts in-flight refresh on unmount and ignores late resolve or reject after teardown", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let resolveLate: ((value: PaperOrdersStatus) => void) | undefined;
    let rejectLate: ((reason: unknown) => void) | undefined;

    const gwResolve = makeGateway({
      status: vi.fn(
        (_input, options) =>
          new Promise<PaperOrdersStatus>((resolve) => {
            signals.push(options?.signal);
            resolveLate = resolve;
          })
      ),
    });
    const gwReject = makeGateway({
      status: vi.fn(
        (_input, options) =>
          new Promise<PaperOrdersStatus>((_resolve, reject) => {
            signals.push(options?.signal);
            rejectLate = reject;
          })
      ),
    });

    const secondHost = document.createElement("div");
    document.body.appendChild(secondHost);
    const secondRoot = createRoot(secondHost);

    await act(async () => {
      root.render(<PaperOrders gateway={gwResolve} />);
      secondRoot.render(<PaperOrders gateway={gwReject} />);
    });

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(false);
    expect(signals[1]?.aborted).toBe(false);

    const unhandled = await settleAfterTeardown(async () => {
      await act(async () => {
        root.unmount();
        secondRoot.unmount();
      });
      secondHost.remove();
    }, [
      () => resolveLate?.(BASE_STATUS),
      () => rejectLate?.(new Error("late status failure")),
    ]);

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("aborts a pending refresh when a newer refresh supersedes it", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const resolvers: ((value: PaperOrdersStatus) => void)[] = [];
    const gw = makeGateway({
      status: vi.fn(
        (_input, options) =>
          new Promise<PaperOrdersStatus>((resolve) => {
            signals.push(options?.signal);
            resolvers.push(resolve);
          })
      ),
    });

    await act(async () => {
      root.render(<PaperOrders gateway={gw} />);
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    // Submit preview and confirm while the initial status refresh is still pending.
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    await act(async () => {
      buttonByText("Confirm & fill paper order").click();
    });

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Stale first response is ignored; second response populates status.
    await act(async () => {
      resolvers[0]?.(EMPTY_STATUS);
      resolvers[1]?.(BASE_STATUS);
    });
    expect(container.textContent).toContain("SPY 20270115 500C BUY x1");
  });

  describe("a review belongs to the values on the screen", () => {
    const field = (label: string): HTMLInputElement => {
      const id = [...container.querySelectorAll("label")].find(
        (el) => el.textContent === label
      )?.htmlFor;
      const found = [...container.querySelectorAll("input")].find(
        (el) => el.id === id
      );
      if (found === undefined) throw new Error(`Field not found: ${label}`);
      return found;
    };
    const type = (label: string, value: string) =>
      act(async () => setInput(field(label), value));
    const click = (text: string) => act(async () => buttonByText(text).click());
    const review = () => container.querySelector("[data-paper-review]");
    const submitForm = () =>
      act(async () => {
        container
          .querySelector("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          );
      });

    it("a change after the answer needs a new review", async () => {
      const gw = makeGateway();
      await act(async () => root.render(<PaperOrders gateway={gw} />));
      await submitForm();
      expect(review()).not.toBeNull();
      await type("Limit price", "2.75");
      expect(review()).toBeNull();
      await click("Vertical spread");
      await submitForm();
      expect(review()).not.toBeNull();
      await type("Net debit/credit", "2.25");
      expect(review()).toBeNull();
      expect(gw.submit).not.toHaveBeenCalled();
      expect(gw.comboSubmit).not.toHaveBeenCalled();
    });

    it("a change during a send does not start a second order", async () => {
      let finish: () => void = () => undefined;
      const { submit } = makeGateway();
      const gw = makeGateway({
        submit: vi.fn(async (input) => {
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          return submit(input);
        }),
      });
      await act(async () => root.render(<PaperOrders gateway={gw} />));
      await submitForm();
      await click("Confirm & fill paper order");
      await type("Quantity", "2");
      expect(review()).toBeNull();
      expect(buttonByText("Review paper order").disabled).toBe(true);
      await act(async () => finish());
      expect(gw.submit).toHaveBeenCalledOnce();
      expect(buttonByText("Review paper order").disabled).toBe(false);
    });

    it("drops the answer for an older limit or for the other mode, and a late failure", async () => {
      const settle: Array<(answer: PaperSinglePreviewOutput | Error) => void> =
        [];
      const gw = makeGateway({
        preview: vi.fn(
          () =>
            new Promise<PaperSinglePreviewOutput>((resolve, reject) => {
              settle.push((answer) =>
                answer instanceof Error ? reject(answer) : resolve(answer)
              );
            })
        ),
      });
      await act(async () => root.render(<PaperOrders gateway={gw} />));
      await submitForm();
      expect(buttonByText("Review paper order").disabled).toBe(true);
      await type("Limit price", "2.75");
      expect(buttonByText("Review paper order").disabled).toBe(false);
      await act(async () => settle[0]?.(SINGLE_PREVIEW));
      expect(review()).toBeNull();

      await submitForm();
      await click("Vertical spread");
      await act(async () => settle[1]?.(SINGLE_PREVIEW));
      expect(review()).toBeNull();

      await click("Single option");
      await submitForm();
      await type("Quantity", "2");
      await act(async () => settle[2]?.(new Error("late preview failure")));
      expect(container.textContent).not.toContain("late preview failure");

      // The failure of the shown order is still named, until the next review.
      await submitForm();
      await act(async () => settle[3]?.(new Error("preview failed")));
      expect(container.textContent).toContain("preview failed");
      expect(buttonByText("Review paper order").disabled).toBe(false);
      await submitForm();
      expect(container.textContent).not.toContain("preview failed");
    });

    it("a send and a reset close the review", async () => {
      const gw = makeGateway();
      await act(async () => root.render(<PaperOrders gateway={gw} />));
      await submitForm();
      await click("Confirm & fill paper order");
      expect(gw.submit).toHaveBeenCalledOnce();
      expect(review()).toBeNull();

      await submitForm();
      expect(review()).not.toBeNull();
      await click("Reset paper account");
      await act(async () => {
        buttonByText("Confirm reset ledger")
          .closest("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          );
      });
      expect(gw.reset).toHaveBeenCalledOnce();
      expect(review()).toBeNull();

      await click("Vertical spread");
      await submitForm();
      expect(review()).not.toBeNull();
      await click("Confirm & fill paper spread");
      expect(gw.comboSubmit).toHaveBeenCalledOnce();
      expect(review()).toBeNull();
    });
  });

  it("ignores previews that resolve or reject after unmount", async () => {
    let resolvePreview: ((value: PaperSinglePreviewOutput) => void) | undefined;
    let rejectPreview: ((reason: unknown) => void) | undefined;

    const gwResolve = makeGateway({
      preview: vi.fn(
        () =>
          new Promise<PaperSinglePreviewOutput>((resolve) => {
            resolvePreview = resolve;
          })
      ),
    });
    const gwReject = makeGateway({
      preview: vi.fn(
        () =>
          new Promise<PaperSinglePreviewOutput>((_resolve, reject) => {
            rejectPreview = reject;
          })
      ),
    });

    const secondHost = document.createElement("div");
    document.body.appendChild(secondHost);
    const secondRoot = createRoot(secondHost);

    await act(async () => {
      root.render(<PaperOrders gateway={gwResolve} />);
      secondRoot.render(<PaperOrders gateway={gwReject} />);
    });

    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
      secondHost
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });

    const unhandled = await settleAfterTeardown(async () => {
      await act(async () => {
        root.unmount();
        secondRoot.unmount();
      });
      secondHost.remove();
    }, [
      () => resolvePreview?.(SINGLE_PREVIEW),
      () => rejectPreview?.(new Error("late preview failure")),
    ]);

    expect(unhandled).toEqual([]);
  });

  it("names why a fill failed", async () => {
    const gw = makeGateway({
      fill: vi.fn(async () => {
        throw new Error("Order is not working");
      }),
    });
    await act(async () => root.render(<PaperOrders gateway={gw} />));
    await act(async () => buttonByText("Simulate fill").click());
    expect(container.textContent).toContain("Order is not working");
    expect(buttonByText("Simulate fill").disabled).toBe(false);
  });

  it("ignores a fill that ends after unmount", async () => {
    const result = await makeGateway().fill({ orderId: "o-work-1" });
    for (const outcome of [result, new Error("late fill failure")]) {
      let end: () => void = () => undefined;
      const gw = makeGateway({
        fill: vi.fn(
          () =>
            new Promise<typeof result>((resolve, reject) => {
              end = () =>
                outcome instanceof Error ? reject(outcome) : resolve(outcome);
            })
        ),
      });
      await act(async () => root.render(<PaperOrders gateway={gw} />));
      await act(async () => buttonByText("Simulate fill").click());
      const unhandled = await settleAfterTeardown(
        () => act(async () => root.unmount()),
        [() => end()]
      );
      expect(unhandled).toEqual([]);
      expect(gw.status).toHaveBeenCalledOnce();
      root = createRoot(container);
    }
  });

  it("ignores post-submit refresh and busy reset when unmounted mid-submit refresh", async () => {
    let statusCalls = 0;
    let resolveSecondStatus: ((value: PaperOrdersStatus) => void) | undefined;
    const gw = makeGateway({
      status: vi.fn(() => {
        statusCalls += 1;
        if (statusCalls === 1) return Promise.resolve(BASE_STATUS);
        return new Promise<PaperOrdersStatus>((resolve) => {
          resolveSecondStatus = resolve;
        });
      }),
    });

    await act(async () => {
      root.render(<PaperOrders gateway={gw} />);
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    await act(async () => {
      buttonByText("Confirm & fill paper order").click();
    });
    expect(statusCalls).toBe(2);

    const unhandled = await settleAfterTeardown(async () => {
      await act(async () => {
        root.unmount();
      });
    }, [() => resolveSecondStatus?.(BASE_STATUS)]);

    expect(unhandled).toEqual([]);
  });

  it("loads status cleanly under React StrictMode", async () => {
    const gw = makeGateway();
    await act(async () => {
      root.render(
        <StrictMode>
          <PaperOrders gateway={gw} />
        </StrictMode>
      );
    });
    expect(container.textContent).toContain("SPY 20270115 500C BUY x1");
  });
});
