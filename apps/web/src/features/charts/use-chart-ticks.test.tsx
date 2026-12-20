// @vitest-environment jsdom
import type { MarketTicksOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OrderFlowGateway } from "../order-flow/order-flow-client.ts";
import {
  type ChartTickInstrument,
  type ChartTicksState,
  useChartTicks,
} from "./use-chart-ticks.ts";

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

const SAMPLE_TICKS: MarketTicksOutput = {
  asOf: null,
  cache: { ageSeconds: 0, hit: false, stale: false, ttlSeconds: 30 },
  contract: {
    conId: 1,
    currency: "USD",
    exchange: "SMART",
    lastTradeDateOrContractMonth: null,
    localSymbol: "SPY",
    longName: "SPDR S&P 500",
    matches: 1,
    multiplier: null,
    secType: "STK",
    timeZoneId: "US/Eastern",
  },
  fetchedAt: "2026-12-19T14:30:00Z",
  minTick: 0.01,
  quotes: [{ ap: 500.01, as: 100, bp: 500.0, bs: 100, t: 1_700_000_000 }],
  receivedAt: "2026-12-19T14:30:00Z",
  request: {
    contractMonth: null,
    count: 500,
    currency: "USD",
    exchange: "SMART",
    quotes: true,
    secType: "STK",
    symbol: "SPY",
    useRTH: false,
  },
  source: "ibkr-gateway",
  trades: [
    {
      c: null,
      p: 500.01,
      s: 50,
      t: 1_700_000_001,
      x: "ARCA",
    },
  ],
};

const SPY: ChartTickInstrument = {
  contractMonth: null,
  currency: "USD",
  exchange: "SMART",
  secType: "STK",
  symbol: "SPY",
};

const FUT_ES: ChartTickInstrument = {
  contractMonth: "202612",
  currency: "USD",
  exchange: "CME",
  secType: "FUT",
  symbol: "ES",
};

const CASH_EUR: ChartTickInstrument = {
  contractMonth: null,
  currency: "USD",
  exchange: "IDEALPRO",
  secType: "CASH",
  symbol: "EUR",
};

type HookSnapshot = ChartTicksState;

const Harness = ({
  instrument,
  replayActive,
  gateway,
  onSnap,
}: Readonly<{
  instrument: ChartTickInstrument | null;
  replayActive: boolean;
  gateway?: OrderFlowGateway;
  onSnap: (snap: HookSnapshot) => void;
}>) => {
  const result = useChartTicks({ gateway, instrument, replayActive });
  onSnap(result);
  return null;
};

describe("useChartTicks", () => {
  it("loads ticks, signs trades, resets on instrument switch, and suppresses ticks during replay", async () => {
    const gateway: OrderFlowGateway = {
      depth: vi.fn(),
      ticks: vi.fn().mockResolvedValue(SAMPLE_TICKS),
    };
    let snap!: HookSnapshot;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={SPY}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    expect(snap.canLoad).toBe(true);
    expect(snap.signedTrades).toBeUndefined();

    await act(async () => {
      await snap.loadTicks();
    });
    expect(snap.tickData).toEqual(SAMPLE_TICKS);
    expect(snap.signedTrades?.length).toBe(1);
    expect(snap.tickSize).toBe(0.01);

    // Replay active hides ticks and disables loadTicks
    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={SPY}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive
        />
      )
    );
    expect(snap.canLoad).toBe(false);
    expect(snap.signedTrades).toBeUndefined();
    await act(async () => {
      await snap.loadTicks();
    });
    expect(gateway.ticks).toHaveBeenCalledTimes(1);

    // Instrument change resets tickData
    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={FUT_ES}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    expect(snap.tickData).toBeNull();
    await act(async () => {
      await snap.loadTicks();
    });
    expect(gateway.ticks).toHaveBeenLastCalledWith(
      expect.objectContaining({ contractMonth: "202612", secType: "FUT" })
    );
  });

  it("handles errors, CASH/null guards, panel sync, and default gateway creation", async () => {
    const gateway: OrderFlowGateway = {
      depth: vi.fn(),
      ticks: vi.fn().mockRejectedValue(new Error("boom")),
    };
    let snap!: HookSnapshot;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={SPY}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    await act(async () => {
      await snap.loadTicks();
    });
    expect(snap.error).toBeTruthy();

    // Panel sync clears error and populates tickData
    await act(async () => {
      snap.onPanelTicksLoaded(SAMPLE_TICKS);
    });
    expect(snap.error).toBeNull();
    expect(snap.tickData).toEqual(SAMPLE_TICKS);
    await act(async () => {
      snap.onPanelTicksLoaded(null);
    });
    expect(snap.tickData).toBeNull();

    // CASH and null instruments disallow loading
    await act(async () =>
      root.render(
        <Harness
          instrument={CASH_EUR}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    expect(snap.canLoad).toBe(false);

    await act(async () =>
      root.render(
        <Harness
          instrument={null}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    expect(snap.canLoad).toBe(false);
  });

  it("ignores stale tick resolutions and rejections after instrument switches", async () => {
    let resolveFirst: (val: MarketTicksOutput) => void = () => undefined;
    let rejectSecond: (err: Error) => void = () => undefined;
    const firstPromisePending = new Promise<MarketTicksOutput>((res) => {
      resolveFirst = res;
    });
    const secondPromisePending = new Promise<MarketTicksOutput>((_res, rej) => {
      rejectSecond = rej;
    });
    const ticks = vi
      .fn()
      .mockImplementationOnce(() => firstPromisePending)
      .mockImplementationOnce(() => secondPromisePending);
    const gateway: OrderFlowGateway = { depth: vi.fn(), ticks };
    let snap!: HookSnapshot;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={SPY}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    const firstPromise = snap.loadTicks();
    // Switch instrument before first resolves
    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={FUT_ES}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    await act(async () => {
      resolveFirst(SAMPLE_TICKS);
      await firstPromise;
    });
    expect(snap.tickData).toBeNull();

    const secondPromise = snap.loadTicks();
    // Switch instrument before second rejects
    await act(async () =>
      root.render(
        <Harness
          gateway={gateway}
          instrument={SPY}
          onSnap={(next) => {
            snap = next;
          }}
          replayActive={false}
        />
      )
    );
    await act(async () => {
      rejectSecond(new Error("stale fail"));
      await secondPromise;
    });
    expect(snap.error).toBeNull();
  });
});
