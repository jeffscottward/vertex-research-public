// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { VolumeBubblesConfig } from "./types.ts";
import { useVolumeBubbles } from "./use-volume-bubbles.ts";
import { DEFAULT_VOLUME_BUBBLES_CONFIG } from "./volume-bubbles-overlay.ts";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  window.localStorage.clear();
});

const Harness = ({
  symbol,
  storage,
  onReady,
}: Readonly<{
  symbol: string;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  onReady: (
    config: VolumeBubblesConfig,
    setConfig: (next: VolumeBubblesConfig) => void
  ) => void;
}>) => {
  const [config, setConfig] = useVolumeBubbles(symbol, storage);
  onReady(config, setConfig);
  return <div data-enabled={String(config.enabled)} />;
};

describe("useVolumeBubbles", () => {
  it("hydrates from localStorage and persists updates per symbol", async () => {
    window.localStorage.setItem(
      "vx.chart.volume-bubbles.v1:SPY",
      JSON.stringify({
        enabled: true,
        minMultiple: 2,
        opacity: 0.55,
        side: "buy",
      })
    );
    let latest: VolumeBubblesConfig = DEFAULT_VOLUME_BUBBLES_CONFIG;
    let update: (next: VolumeBubblesConfig) => void = () => undefined;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () =>
      root.render(
        <Harness
          onReady={(cfg, setCfg) => {
            latest = cfg;
            update = setCfg;
          }}
          symbol="SPY"
        />
      )
    );
    expect(latest).toEqual({
      enabled: true,
      minMultiple: 2,
      opacity: 0.55,
      side: "buy",
    });

    await act(async () =>
      update({ enabled: true, minMultiple: 3, opacity: 0.9, side: "sell" })
    );
    expect(
      window.localStorage.getItem("vx.chart.volume-bubbles.v1:SPY")
    ).toContain('"minMultiple":3');
  });

  it("handles throwing or null storage gracefully", async () => {
    const brokenStorage = {
      getItem: vi.fn(() => {
        throw new Error("denied");
      }),
      setItem: vi.fn(() => {
        throw new Error("quota");
      }),
    };
    let latest: VolumeBubblesConfig = DEFAULT_VOLUME_BUBBLES_CONFIG;
    let update: (next: VolumeBubblesConfig) => void = () => undefined;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () =>
      root.render(
        <Harness
          onReady={(cfg, setCfg) => {
            latest = cfg;
            update = setCfg;
          }}
          storage={brokenStorage}
          symbol="QQQ"
        />
      )
    );
    expect(latest).toEqual(DEFAULT_VOLUME_BUBBLES_CONFIG);

    await act(async () =>
      update({ enabled: true, minMultiple: 0, opacity: 0.35, side: "all" })
    );
    expect(latest.enabled).toBe(true);
    expect(brokenStorage.setItem).toHaveBeenCalledTimes(1);

    // Null storage + throwing window.localStorage getter
    const spy = vi
      .spyOn(window, "localStorage", "get")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    await act(async () =>
      root.render(
        <Harness
          onReady={(cfg) => {
            latest = cfg;
          }}
          symbol="ES"
        />
      )
    );
    expect(latest).toEqual(DEFAULT_VOLUME_BUBBLES_CONFIG);
    spy.mockRestore();
  });
});
