// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ORDERFLOW_PROFILES,
  type OrderflowProfilesSelection,
  orderflowProfilesStorageKey,
} from "./orderflow-profiles-overlay.ts";
import { useOrderflowProfiles } from "./use-orderflow-profiles.ts";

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
  vi.restoreAllMocks();
});

interface ProbeApi {
  current: OrderflowProfilesSelection;
  update: (next: OrderflowProfilesSelection) => void;
}

const mountHook = async (
  symbol: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null
) => {
  const api: ProbeApi = {
    current: DEFAULT_ORDERFLOW_PROFILES,
    update: () => undefined,
  };
  const Probe = ({ sym }: { sym: string }) => {
    const [profiles, setProfiles] =
      storage === undefined
        ? useOrderflowProfiles(sym)
        : useOrderflowProfiles(sym, storage);
    api.current = profiles;
    api.update = setProfiles;
    return null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const render = async (sym: string) => {
    await act(async () => root.render(<Probe sym={sym} />));
  };
  await render(symbol);
  return { api, render };
};

describe("useOrderflowProfiles", () => {
  it("persists per-ticker profile toggles in localStorage and reloads on symbol change", async () => {
    const { api, render } = await mountHook("SPY");
    expect(api.current).toEqual(DEFAULT_ORDERFLOW_PROFILES);

    const toggled: OrderflowProfilesSelection = {
      deltaProfile: false,
      tpoProfile: true,
      volumeProfile: true,
    };
    await act(async () => {
      api.update(toggled);
    });
    expect(api.current).toEqual(toggled);
    expect(
      window.localStorage.getItem(orderflowProfilesStorageKey("SPY"))
    ).toBe(JSON.stringify(toggled));

    // Switching to another ticker loads its own defaults.
    await render("NVDA");
    expect(api.current).toEqual(DEFAULT_ORDERFLOW_PROFILES);

    // Switching back restores SPY's saved state.
    await render("SPY");
    expect(api.current).toEqual(toggled);
  });

  it("falls back safely when storage throws on read, write, or default localStorage access", async () => {
    const brokenStorage = {
      getItem: vi.fn(() => {
        throw new Error("read denied");
      }),
      setItem: vi.fn(() => {
        throw new Error("quota exceeded");
      }),
    };
    const { api } = await mountHook("AAPL", brokenStorage);
    expect(api.current).toEqual(DEFAULT_ORDERFLOW_PROFILES);

    const deltaOnly: OrderflowProfilesSelection = {
      deltaProfile: true,
      tpoProfile: false,
      volumeProfile: false,
    };
    await act(async () => {
      api.update(deltaOnly);
    });
    expect(api.current).toEqual(deltaOnly);
    expect(brokenStorage.setItem).toHaveBeenCalledTimes(1);

    // Null storage works in memory without throwing.
    const { api: nullApi } = await mountHook("QQQ", null);
    expect(nullApi.current).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    const vpOnly: OrderflowProfilesSelection = {
      deltaProfile: false,
      tpoProfile: false,
      volumeProfile: true,
    };
    await act(async () => {
      nullApi.update(vpOnly);
    });
    expect(nullApi.current).toEqual(vpOnly);

    // Throwing window.localStorage getter falls back to null storage.
    const desc = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("storage disabled");
      },
    });
    try {
      const { api: blockedApi } = await mountHook("IWM");
      expect(blockedApi.current).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    } finally {
      if (desc) Object.defineProperty(window, "localStorage", desc);
    }
  });

  it("starts SSR-safe with defaults and hydrates saved toggles after mount and on storage swap", async () => {
    const key = orderflowProfilesStorageKey("MSFT");
    const saved: OrderflowProfilesSelection = {
      deltaProfile: false,
      tpoProfile: false,
      volumeProfile: true,
    };
    const storeA = {
      getItem: vi.fn((k: string) => (k === key ? JSON.stringify(saved) : null)),
      setItem: vi.fn(),
    };
    const storeB = {
      getItem: vi.fn(() =>
        JSON.stringify({
          deltaProfile: true,
          tpoProfile: false,
          volumeProfile: false,
        })
      ),
      setItem: vi.fn(),
    };

    const renders: OrderflowProfilesSelection[] = [];
    const Probe = ({
      storage,
    }: {
      storage: Pick<Storage, "getItem" | "setItem">;
    }) => {
      const [profiles] = useOrderflowProfiles("MSFT", storage);
      renders.push(profiles);
      return null;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<Probe storage={storeA} />));
    // First render uses SSR-safe defaults before hydrating from storage in useEffect.
    expect(renders[0]).toEqual(DEFAULT_ORDERFLOW_PROFILES);
    expect(renders.at(-1)).toEqual(saved);

    // Swapping the storage object re-reads immediately for the same symbol.
    await act(async () => root.render(<Probe storage={storeB} />));
    expect(renders.at(-1)).toEqual({
      deltaProfile: true,
      tpoProfile: false,
      volumeProfile: false,
    });
  });
});
