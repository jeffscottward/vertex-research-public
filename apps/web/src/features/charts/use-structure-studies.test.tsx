// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STRUCTURE_STUDIES,
  type StructureStudiesSelection,
  structureStudiesStorageKey,
} from "./structure-studies-overlay.ts";
import { useStructureStudies } from "./use-structure-studies.ts";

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
  current: StructureStudiesSelection;
  update: (next: StructureStudiesSelection) => void;
}

const mountHook = async (
  symbol: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null
) => {
  const api: ProbeApi = {
    current: DEFAULT_STRUCTURE_STUDIES,
    update: () => undefined,
  };
  const Probe = ({ sym }: { sym: string }) => {
    const [studies, setStudies] = useStructureStudies(sym, storage);
    api.current = studies;
    api.update = setStudies;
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

describe("useStructureStudies", () => {
  it("hydrates from localStorage, persists toggles per symbol, and reloads on symbol change", async () => {
    const keySpy = structureStudiesStorageKey("SPY");
    window.localStorage.setItem(
      keySpy,
      JSON.stringify({ mtfStructure: true, wyckoff: true })
    );
    const { api, render } = await mountHook("SPY");
    expect(api.current).toEqual({
      ...DEFAULT_STRUCTURE_STUDIES,
      mtfStructure: true,
      wyckoff: true,
    });

    await act(async () => {
      api.update({ ...api.current, smcObFvg: true });
    });
    expect(api.current.smcObFvg).toBe(true);
    expect(
      JSON.parse(window.localStorage.getItem(keySpy) ?? "{}")
    ).toMatchObject({ mtfStructure: true, smcObFvg: true, wyckoff: true });

    await render("QQQ");
    expect(api.current).toEqual(DEFAULT_STRUCTURE_STUDIES);
  });

  it("handles null, throwing, and unavailable localStorage gracefully", async () => {
    const nullMount = await mountHook("AAPL", null);
    expect(nullMount.api.current).toEqual(DEFAULT_STRUCTURE_STUDIES);
    await act(async () => {
      nullMount.api.update({ ...DEFAULT_STRUCTURE_STUDIES, harmonicFib: true });
    });
    expect(nullMount.api.current.harmonicFib).toBe(true);

    const brokenStorage: Pick<Storage, "getItem" | "setItem"> = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    const broken = await mountHook("MSFT", brokenStorage);
    expect(broken.api.current).toEqual(DEFAULT_STRUCTURE_STUDIES);
    await act(async () => {
      broken.api.update({ ...DEFAULT_STRUCTURE_STUDIES, multiOscDiv: true });
    });
    expect(broken.api.current.multiOscDiv).toBe(true);

    const originalDesc = Object.getOwnPropertyDescriptor(
      window,
      "localStorage"
    );
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("blocked");
      },
    });
    try {
      const blocked = await mountHook("TSLA");
      expect(blocked.api.current).toEqual(DEFAULT_STRUCTURE_STUDIES);
    } finally {
      if (originalDesc !== undefined) {
        Object.defineProperty(window, "localStorage", originalDesc);
      }
    }
  });
});
