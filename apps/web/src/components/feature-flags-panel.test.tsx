// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FEATURE_FLAGS_STORAGE_KEY } from "../lib/feature-flags.ts";
import { FeatureFlagsPanel } from "./feature-flags-panel.tsx";
import { FeatureFlagsProvider } from "./feature-flags-provider.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const mount = async (node: ReactNode): Promise<HTMLDivElement> => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(node);
  });
  return host;
};

const activateTab = async (tab: HTMLButtonElement | null): Promise<void> => {
  await act(async () => {
    tab?.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
    tab?.click();
  });
};

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
});

afterEach(async () => {
  if (root !== null) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
});

describe("FeatureFlagsPanel", () => {
  it("renders nothing in production when all flags remain off", async () => {
    const container = await mount(
      <FeatureFlagsProvider allowClientOverrides={false} envOverrides={{}}>
        <FeatureFlagsPanel />
      </FeatureFlagsProvider>
    );
    expect(container.innerHTML).toBe("");
  });

  it("renders only the gated smoke banner in production when enabled via env", async () => {
    const container = await mount(
      <FeatureFlagsProvider
        allowClientOverrides={false}
        envOverrides={{ "ui-experiments-panel": true }}
      >
        <FeatureFlagsPanel />
      </FeatureFlagsProvider>
    );
    expect(
      container.querySelector(
        '[data-feature-flag-smoke="ui-experiments-panel"]'
      )
    ).not.toBeNull();
    expect(container.querySelector("[data-feature-flags-panel]")).toBeNull();
  });

  it("renders only the research smoke banner in production when enabled via env alone", async () => {
    const container = await mount(
      <FeatureFlagsProvider
        allowClientOverrides={false}
        envOverrides={{ "research-prototype-slot": true }}
      >
        <FeatureFlagsPanel serverPreviewActive={false} />
      </FeatureFlagsProvider>
    );
    expect(
      container.querySelector(
        '[data-feature-flag-smoke="research-prototype-slot"]'
      )
    ).not.toBeNull();
    expect(container.querySelector("[data-feature-flags-panel]")).toBeNull();
  });

  it("marks server-active preview when serverPreviewActive is true", async () => {
    const container = await mount(
      <FeatureFlagsProvider allowClientOverrides={false} envOverrides={{}}>
        <FeatureFlagsPanel serverPreviewActive />
      </FeatureFlagsProvider>
    );
    expect(
      container
        .querySelector("[data-feature-flags-section]")
        ?.getAttribute("data-server-ui-preview")
    ).toBe("on");
  });

  it("renders switches, toggles localStorage overrides, filters by area tabs, and resets them", async () => {
    const container = await mount(
      <FeatureFlagsProvider allowClientOverrides envOverrides={{}}>
        <FeatureFlagsPanel />
      </FeatureFlagsProvider>
    );

    expect(
      container.querySelector("[data-feature-flags-panel]")
    ).not.toBeNull();
    expect(container.querySelector("[data-feature-flag-smoke]")).toBeNull();
    expect(container.querySelector("[data-feature-flags-reset]")).toBeNull();
    expect(container.querySelector('[role="separator"]')).not.toBeNull();

    const uiToggle = container.querySelector<HTMLButtonElement>(
      '[data-feature-flag-toggle="ui-experiments-panel"]'
    );
    expect(uiToggle?.getAttribute("role")).toBe("switch");
    expect(uiToggle?.getAttribute("aria-checked")).toBe("false");
    expect(uiToggle?.hasAttribute("data-unchecked")).toBe(true);

    await act(async () => {
      uiToggle?.click();
    });

    expect(uiToggle?.isConnected).toBe(true);
    expect(uiToggle?.getAttribute("aria-checked")).toBe("true");
    expect(uiToggle?.hasAttribute("data-checked")).toBe(true);
    expect(
      container.querySelector(
        '[data-feature-flag-smoke="ui-experiments-panel"]'
      )
    ).not.toBeNull();
    expect(window.localStorage.getItem(FEATURE_FLAGS_STORAGE_KEY)).toBe(
      "ui-experiments-panel=on"
    );

    const resetButton = container.querySelector<HTMLButtonElement>(
      "[data-feature-flags-reset]"
    );
    expect(resetButton).not.toBeNull();

    await act(async () => {
      resetButton?.click();
    });

    expect(uiToggle?.isConnected).toBe(true);
    expect(uiToggle?.getAttribute("aria-checked")).toBe("false");
    expect(uiToggle?.hasAttribute("data-unchecked")).toBe(true);
    expect(container.querySelector("[data-feature-flag-smoke]")).toBeNull();
    expect(window.localStorage.getItem(FEATURE_FLAGS_STORAGE_KEY)).toBeNull();

    // Filter area via Radix Tabs and confirm only one active tabpanel is mounted.
    const researchTab = container.querySelector<HTMLButtonElement>(
      '[role="tab"][data-tab-value="research"]'
    );
    expect(researchTab).not.toBeNull();

    await activateTab(researchTab);

    expect(researchTab?.getAttribute("aria-selected")).toBe("true");
    expect(researchTab?.getAttribute("data-state")).toBe("active");
    expect(
      container.querySelectorAll('[role="tabpanel"][data-state="active"]')
    ).toHaveLength(1);
    expect(
      container.querySelector('[data-feature-flag-row="ui-experiments-panel"]')
    ).toBeNull();
    expect(
      container.querySelector(
        '[data-feature-flag-row="research-prototype-slot"]'
      )
    ).not.toBeNull();

    // Switch to UI tab and back to All tab to cover every tab branch.
    const uiTab = container.querySelector<HTMLButtonElement>(
      '[role="tab"][data-tab-value="ui"]'
    );
    await activateTab(uiTab);
    expect(
      container.querySelector('[data-feature-flag-row="ui-experiments-panel"]')
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-feature-flag-row="research-prototype-slot"]'
      )
    ).toBeNull();

    const allTab = container.querySelector<HTMLButtonElement>(
      '[role="tab"][data-tab-value="all"]'
    );
    await activateTab(allTab);
    expect(
      container.querySelector('[data-feature-flag-row="ui-experiments-panel"]')
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-feature-flag-row="research-prototype-slot"]'
      )
    ).not.toBeNull();
  });

  it("locks query-overridden switches with native disabled + aria-describedby and shows both smoke banners", async () => {
    const container = await mount(
      <FeatureFlagsProvider
        allowClientOverrides
        initialQuery="ff=ui-experiments-panel,research-prototype-slot"
      >
        <FeatureFlagsPanel />
      </FeatureFlagsProvider>
    );

    expect(
      container.querySelector(
        '[data-feature-flag-smoke="ui-experiments-panel"]'
      )
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-feature-flag-smoke="research-prototype-slot"]'
      )
    ).not.toBeNull();

    const researchToggle = container.querySelector<HTMLButtonElement>(
      '[data-feature-flag-toggle="research-prototype-slot"]'
    );
    expect(researchToggle?.disabled).toBe(true);
    expect(researchToggle?.hasAttribute("data-disabled")).toBe(true);
    expect(researchToggle?.getAttribute("aria-describedby")).toBe(
      "feature-flag-note-research-prototype-slot"
    );
    expect(container.textContent).toContain("controlled by ?ff= query param");
  });
});
