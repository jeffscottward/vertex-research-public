// @vitest-environment jsdom
import { COURSES } from "@darkfactory/academy";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { AcademyThemeScope, useAcademyTheme } from "./academy-theme.tsx";
import { labelOf } from "./labels.ts";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  delete document.documentElement.dataset["theme"];
  vi.restoreAllMocks();
});

const render = async (node: React.ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(node));
  return container;
};

const Probe = () => {
  const { theme, palette } = useAcademyTheme();
  return <span data-palette={typeof palette} data-probe={theme} />;
};

describe("AcademyThemeScope", () => {
  it("follows portal data-theme across light, dark, and system themes without forcing data-theme", async () => {
    document.documentElement.dataset["theme"] = "default-dark";
    const container = await render(
      <AcademyThemeScope>
        <Probe />
      </AcademyThemeScope>
    );
    const scope = container.querySelector("[data-academy-theme]");
    expect(scope?.getAttribute("data-academy-theme")).toBe("dark");
    expect(scope?.getAttribute("data-theme")).toBeNull();
    expect(
      container.querySelector("[data-probe]")?.getAttribute("data-probe")
    ).toBe("dark");

    await act(async () => {
      document.documentElement.dataset["theme"] = "github-light";
    });
    expect(scope?.getAttribute("data-academy-theme")).toBe("light");

    await act(async () => {
      document.documentElement.dataset["theme"] = "dracula";
    });
    expect(scope?.getAttribute("data-academy-theme")).toBe("dark");

    await act(async () => {
      document.documentElement.dataset["theme"] = "unknown-theme";
    });
    expect(scope?.getAttribute("data-academy-theme")).toBe("light");
  });

  it("follows prefers-color-scheme: dark when data-theme is system", async () => {
    let matches = true;
    const listeners: Array<() => void> = [];
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation(() => ({
      addEventListener: (_event: string, listener: () => void) => {
        listeners.push(listener);
      },
      get matches() {
        return matches;
      },
      removeEventListener: vi.fn(),
    }));
    try {
      document.documentElement.dataset["theme"] = "system";
      const container = await render(
        <AcademyThemeScope>
          <Probe />
        </AcademyThemeScope>
      );
      const scope = container.querySelector("[data-academy-theme]");
      expect(scope?.getAttribute("data-academy-theme")).toBe("dark");

      matches = false;
      await act(async () => {
        for (const listener of listeners) listener();
      });
      expect(scope?.getAttribute("data-academy-theme")).toBe("light");
    } finally {
      window.matchMedia = original;
    }
  });

  it("defaults to light when data-theme is unset or matchMedia is unavailable, and dark outside the scope", async () => {
    const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: undefined,
    });
    try {
      const unsetContainer = await render(
        <AcademyThemeScope>
          <Probe />
        </AcademyThemeScope>
      );
      expect(
        unsetContainer
          .querySelector("[data-academy-theme]")
          ?.getAttribute("data-academy-theme")
      ).toBe("light");

      document.documentElement.dataset["theme"] = "system";
      const systemContainer = await render(
        <AcademyThemeScope>
          <Probe />
        </AcademyThemeScope>
      );
      expect(
        systemContainer
          .querySelector("[data-academy-theme]")
          ?.getAttribute("data-academy-theme")
      ).toBe("light");
    } finally {
      if (original === undefined) Reflect.deleteProperty(window, "matchMedia");
      else Object.defineProperty(window, "matchMedia", original);
    }

    const outside = await render(<Probe />);
    expect(
      outside.querySelector("[data-probe]")?.getAttribute("data-probe")
    ).toBe("dark");
  });
});

describe("labels", () => {
  it("names known tags and passes unknown values through", () => {
    expect(labelOf("high-vol")).toBe("High volatility");
    expect(labelOf("mystery-tag")).toBe("mystery-tag");
    expect(COURSES.dyr.disclaimer).toContain("not historical option fills");
  });
});
