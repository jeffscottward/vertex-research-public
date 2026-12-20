// @vitest-environment jsdom
import type { PaperOrdersStatus } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GuestPaperPortfolio } from "./guest-paper-portfolio.tsx";
import type { PaperOrdersGateway } from "./paper-orders-client.ts";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

afterEach(() => {
  document.body.innerHTML = "";
});

const withRoot = async (
  run: (container: HTMLDivElement, root: Root) => Promise<void>
) => {
  const previous = testGlobal.IS_REACT_ACT_ENVIRONMENT;
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await run(container, root);
  } finally {
    await act(async () => root.unmount());
    if (previous === undefined) delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
    else testGlobal.IS_REACT_ACT_ENVIRONMENT = previous;
  }
};

const emptyStatus: PaperOrdersStatus = {
  account: {
    buyingPower: 100_000,
    cash: 100_000,
    identity: "paper",
    netLiquidation: 100_000,
    openPositionValue: 0,
    realizedPnl: 0,
    reservedCollateral: 0,
    resetCount: 0,
    startingCash: 100_000,
    valuationNote: "Marked at entry",
  },
  fills: [],
  identity: "paper",
  orders: [],
  positions: [],
};

const makeGateway = (
  statusImpl: PaperOrdersGateway["status"]
): PaperOrdersGateway =>
  ({
    status: statusImpl,
  }) as unknown as PaperOrdersGateway;

describe("GuestPaperPortfolio", () => {
  it("renders loading state then isolated empty $100k paper account", async () => {
    let resolveStatus!: (value: PaperOrdersStatus) => void;
    const pending = new Promise<PaperOrdersStatus>((resolve) => {
      resolveStatus = resolve;
    });
    const gateway = makeGateway(vi.fn(() => pending));

    await withRoot(async (container, root) => {
      await act(async () => {
        root.render(<GuestPaperPortfolio gateway={gateway} />);
      });
      expect(container.textContent).toContain(
        "Loading simulated paper account"
      );

      await act(async () => {
        resolveStatus(emptyStatus);
        await pending;
      });

      expect(container.textContent).toContain("Paper account (Guest mode)");
      expect(container.textContent).toContain("$100,000.00");
      expect(container.textContent).toContain(
        "No open positions in this guest paper account."
      );
      expect(container.textContent).toContain(
        "No trade history in this guest paper account."
      );
    });
  });

  it("renders positions and fills when present on the guest paper account", async () => {
    const populated: PaperOrdersStatus = {
      ...emptyStatus,
      fills: [
        {
          fillPrice: 2.5,
          filledAt: "2026-12-20T12:00:00.000Z",
          id: "fill-1",
          identity: "paper",
          kind: "single",
          label: "BUY 1 SPY 20270115 600C",
          netCashDelta: -250,
          orderId: "ord-1",
          quantity: 1,
          realizedPnl: null,
          symbol: "SPY",
        },
      ],
      positions: [
        {
          avgPrice: 2.5,
          expiry: "20270115",
          id: "pos-1",
          identity: "paper",
          markValue: 250,
          quantity: 1,
          right: "C",
          strike: 600,
          symbol: "SPY",
          updatedAt: "2026-12-20T12:00:00.000Z",
        },
      ],
    };
    const gateway = makeGateway(vi.fn(async () => populated));

    await withRoot(async (container, root) => {
      await act(async () => {
        root.render(<GuestPaperPortfolio gateway={gateway} />);
      });
      expect(container.textContent).toContain("SPY 20270115 600C");
      expect(container.textContent).toContain("BUY 1 SPY 20270115 600C");
    });
  });

  it("renders error state cleanly when paper status fails", async () => {
    const gateway = makeGateway(
      vi.fn(async () => {
        throw new Error("Paper storage unavailable");
      })
    );

    await withRoot(async (container, root) => {
      await act(async () => {
        root.render(<GuestPaperPortfolio gateway={gateway} />);
      });
      expect(container.textContent).toContain("Paper storage unavailable");
    });
  });
});
