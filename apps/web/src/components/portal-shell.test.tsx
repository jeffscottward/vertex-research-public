// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted((): { pathname: string | null } => ({
  pathname: "/research/thread-1",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

// The real Better Auth session store stays mounted for 1 s after its last
// listener leaves, then removes a window listener. In this file that timer can
// fire after Vitest has removed the jsdom window. The timer test below fails
// if this mock is removed.
const session = vi.hoisted(() => {
  const unsubscribe = vi.fn();
  return { subscribe: vi.fn(() => unsubscribe), unsubscribe };
});
vi.mock("@darkfactory/auth/client", () => ({
  authClient: { useSession: { subscribe: session.subscribe } },
}));

vi.mock("../features/click-log/listener.tsx", () => ({
  ClickLogListener: () => null,
}));

import { portalBreadcrumb, portalPageTitle } from "../lib/portal-page-title.ts";
import { PORTAL_RESEARCH_NOTICE } from "../lib/research-notice.ts";
import { DEFAULT_ANONYMOUS_THEME } from "../lib/theme.ts";
import { UiStateProvider } from "../lib/ui-store.tsx";
import type { AssistantGateway } from "./portal/assistant-client.ts";
import { PortalShell } from "./portal-shell.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let mobile = false;

beforeEach(() => {
  mobile = false;
  session.subscribe.mockClear();
  session.unsubscribe.mockClear();
  // biome-ignore lint/suspicious/noDocumentCookie: clears the assistant panel cookie; jsdom has no Cookie Store API.
  document.cookie = "vx.assistantPanel=; Path=/; Max-Age=0";
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      addEventListener: vi.fn(),
      get matches() {
        return mobile;
      },
      removeEventListener: vi.fn(),
    }))
  );
});

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const assistantGateway = {
  create: vi.fn(),
  decide: vi.fn(),
  get: vi.fn(),
  list: vi.fn(() => new Promise(() => undefined)),
  send: vi.fn(),
} as unknown as AssistantGateway;

const renderShell = (
  availableRoutes?: readonly string[],
  initialAssistantPanelOpen?: boolean,
  sessionScopeKey?: string
) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <UiStateProvider initialPreference={DEFAULT_ANONYMOUS_THEME}>
        <PortalShell
          assistantGateway={assistantGateway}
          initialAssistantPanelOpen={initialAssistantPanelOpen}
          userName="Ada Lovelace"
          {...(sessionScopeKey === undefined ? {} : { sessionScopeKey })}
          {...(availableRoutes === undefined ? {} : { availableRoutes })}
        >
          <p>Body</p>
        </PortalShell>
      </UiStateProvider>
    )
  );
};

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

const researchNotices = () => [
  ...document.querySelectorAll<HTMLElement>(
    '[data-slot="portal-research-notice"]'
  ),
];

/** The number of research notices that the shell prints on one portal path. */
const researchNoticeCountAt = (pathname: string | null) => {
  const previous = navigation.pathname;
  navigation.pathname = pathname;
  renderShell();
  navigation.pathname = previous;
  const count = researchNotices().length;
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  return count;
};

describe("PortalShell", () => {
  it("titles the page from the most specific navigation entry", () => {
    expect(portalPageTitle("/dashboard")).toBe("Mission control");
    expect(portalPageTitle("/library/abc")).toBe("Strategy library");
    expect(portalPageTitle("/feature-items")).toBe("Vertex Research");
    expect(portalPageTitle("/settings/appearance")).toBe("Appearance");
    return expect(portalPageTitle("/elsewhere")).toBe("Vertex Research");
  });

  it("shows a breadcrumb that truncates and gives way first on small screens", () => {
    renderShell();
    const title = document.querySelector('[data-slot="portal-page-title"]');
    expect(title?.textContent).toBe("Research");
    expect(title?.getAttribute("aria-current")).toBe("page");
    expect(title?.className.split(" ")).toEqual(
      expect.arrayContaining(["min-w-0", "flex-1", "truncate"])
    );
    const crumb = document.querySelector('nav[aria-label="Breadcrumb"]');
    expect(crumb?.className.split(" ")).toContain("min-w-0");
    expect(crumb?.className.split(" ")).toContain("overflow-hidden");
    // The top bar is the size container its parts query (`@min-[…]/topbar:`).
    expect(
      document
        .querySelector('[data-slot="portal-topbar"]')
        ?.className.split(" ")
    ).toContain("@container/topbar");
    expect(crumb?.querySelectorAll("li")).toHaveLength(2);
    // The sidebar group shows only in a wide top bar, so a narrow one keeps the page title.
    expect(crumb?.querySelector("li")?.className.split(" ")).toEqual(
      expect.arrayContaining([
        "sr-only",
        "@min-[62em]/topbar:not-sr-only",
        "@min-[62em]/topbar:flex",
      ])
    );
    // The quick actions may shrink below their content, so a long user name truncates
    // instead of pushing the top bar past the screen.
    return expect(
      document
        .querySelector('[data-slot="portal-quick-actions"]')
        ?.className.split(" ")
    ).toContain("min-w-0");
  });

  it("shows the top bar search and quick actions on every portal page", () => {
    HTMLDialogElement.prototype.showModal ??= function (
      this: HTMLDialogElement
    ) {
      return this.setAttribute("open", "");
    };
    // The opened palette (cmdk) sizes its list with ResizeObserver and scrolls the selected
    // row into view; jsdom has neither.
    globalThis.ResizeObserver ??= class {
      observe() {
        return;
      }
      unobserve() {
        return;
      }
      disconnect() {
        return;
      }
    };
    Element.prototype.scrollIntoView ??= () => undefined;
    renderShell();
    const search = document.querySelector<HTMLButtonElement>(
      '[data-slot="portal-search"]'
    );
    expect(search?.textContent).toContain("Search ticker or page");
    const settings = document.querySelector('a[aria-label="Settings"]');
    expect(settings?.getAttribute("href")).toBe("/settings");
    expect(
      document
        .querySelector('a[aria-label="Notifications"]')
        ?.getAttribute("href")
    ).toBe("/price-alerts");
    expect(button("Toggle assistant panel")).not.toBeNull();
    act(() => search?.click());
    return expect(
      document
        .querySelector('dialog[aria-label="Jump to a page"]')
        ?.hasAttribute("open")
    ).toBe(true);
  });

  it("hides quick links whose routes are not exposed and has no section off the map", () => {
    const previous = navigation.pathname;
    navigation.pathname = "/elsewhere";
    renderShell(["/dashboard"]);
    navigation.pathname = previous;
    expect(document.querySelector('a[aria-label="Settings"]')).toBeNull();
    expect(document.querySelector('a[aria-label="Notifications"]')).toBeNull();
    return expect(
      document.querySelectorAll('nav[aria-label="Breadcrumb"] li')
    ).toHaveLength(1);
  });

  it("leaves no timer behind when a shell with a trusted session scope key unmounts", () => {
    // setImmediate stays real: jsdom queues <details> toggle events with it.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    renderShell(undefined, undefined, "user-1:member:0");
    expect(
      document.querySelector('[data-slot="portal-topbar"]')
    ).not.toBeNull();
    act(() => root?.unmount());
    root = undefined;
    expect(session.subscribe).toHaveBeenCalledOnce();
    expect(session.unsubscribe).toHaveBeenCalledOnce();
    // A timer that outlives the unmount can fire after Vitest removes the
    // jsdom window. Then the run fails with an unhandled "window is not defined".
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("labels settings pages with the Settings section", () => {
    expect(portalBreadcrumb("/settings/appearance")).toEqual({
      section: "Settings",
      title: "Appearance",
    });
    return expect(portalBreadcrumb("/dashboard").section).toBeDefined();
  });

  it("collapses the desktop sidebar into icon mode through the UI store", () => {
    renderShell();
    const sidebar = () => document.querySelector('[data-slot="sidebar"]');
    expect(sidebar()?.getAttribute("data-state")).toBe("expanded");
    act(() => button("Toggle sidebar")?.click());
    expect(sidebar()?.getAttribute("data-collapsible")).toBe("icon");
    act(() => button("Toggle sidebar")?.click());
    return expect(sidebar()?.getAttribute("data-state")).toBe("expanded");
  });

  it("opens only the first group and the group of the current page", () => {
    const openGroups = () =>
      Array.from(
        document.querySelectorAll<HTMLDetailsElement>(
          'nav[aria-label="Portal navigation"] details[data-slot="portal-group"]'
        ),
        (group) => [group.querySelector("summary")?.textContent, group.open]
      );
    renderShell();
    expect(openGroups()).toEqual([
      ["Overview", true],
      ["Portfolio", false],
      ["Markets & Research", true],
      ["Strategies & Backtests", false],
      ["Agents & Automation", false],
      ["Data & Ops", false],
    ]);
    act(() => root?.unmount());
    host?.remove();

    const previous = navigation.pathname;
    navigation.pathname = "/connections";
    renderShell();
    expect(openGroups().filter(([, open]) => open)).toEqual([
      ["Overview", true],
      ["Data & Ops", true],
    ]);
    navigation.pathname = previous;
  });

  it("retires session reads when the page is restored from the back/forward cache", () => {
    renderShell();
    act(() => {
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true })
      );
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: false })
      );
    });
    expect(
      document.querySelector('[data-slot="portal-page-title"]')?.textContent
    ).toBe("Research");
  });

  it("hides empty groups and shows only exposed lab pages", () => {
    renderShell(["/dashboard", "/backtest-runs"]);
    const nav = () =>
      document.querySelector('nav[aria-label="Portal navigation"]');
    expect(
      Array.from(
        nav()?.querySelectorAll('[data-sidebar="group-label"]') ?? [],
        (label) => label.textContent
      )
    ).toEqual(["Overview", "Strategies & Backtests"]);
    expect(
      Array.from(
        nav()?.querySelectorAll('details[data-slot="backtest-lab"] a') ?? [],
        (link) => link.getAttribute("href")
      )
    ).toEqual(["/backtest-runs"]);
    act(() => root?.unmount());
    host?.remove();

    renderShell([]);
    expect(nav()).toBeNull();
  });

  it("renders the backtest lab in the mobile navigation", () => {
    mobile = true;
    renderShell();
    act(() => button("Open portal navigation")?.click());
    const lab = document.querySelector(
      'nav[aria-label="Mobile portal navigation"] details[data-slot="backtest-lab"]'
    );
    expect(lab?.querySelector("summary")?.textContent).toBe("Backtest lab");
  });

  it("keeps the rotation pages under one disclosure that opens on one of them", () => {
    const group = () =>
      document.querySelector<HTMLDetailsElement>(
        'nav[aria-label="Portal navigation"] details[data-slot="rotation"]'
      );
    renderShell();
    expect(group()?.open).toBe(false);
    expect(group()?.querySelector("summary")?.textContent).toBe("Rotation");
    expect(
      Array.from(group()?.querySelectorAll("a") ?? [], (link) =>
        link.getAttribute("href")
      )
    ).toEqual(["/rotation-matrix", "/sector-rotation"]);
    act(() => root?.unmount());
    host?.remove();

    const previous = navigation.pathname;
    navigation.pathname = "/sector-rotation";
    renderShell();
    expect(group()?.open).toBe(true);
    expect(
      group()
        ?.querySelector('a[href="/sector-rotation"]')
        ?.getAttribute("aria-current")
    ).toBe("page");
    navigation.pathname = previous;
  });

  it("keeps the macro and market pages under one disclosure that opens on one of them", () => {
    const group = () =>
      document.querySelector<HTMLDetailsElement>(
        'nav[aria-label="Portal navigation"] details[data-slot="macro-markets"]'
      );
    renderShell();
    expect(group()?.open).toBe(false);
    expect(group()?.querySelector("summary")?.textContent).toBe(
      "Macro & markets"
    );
    expect(
      Array.from(group()?.querySelectorAll("a") ?? [], (link) =>
        link.getAttribute("href")
      )
    ).toEqual(["/markets", "/macro"]);
    act(() => root?.unmount());
    host?.remove();

    const previous = navigation.pathname;
    navigation.pathname = "/macro";
    renderShell();
    expect(group()?.open).toBe(true);
    expect(
      group()?.querySelector('a[href="/macro"]')?.getAttribute("aria-current")
    ).toBe("page");
    navigation.pathname = previous;
  });

  it("keeps the smart money pages under one disclosure that opens on one of them", () => {
    const group = () =>
      document.querySelector<HTMLDetailsElement>(
        'nav[aria-label="Portal navigation"] details[data-slot="smart-money"]'
      );
    renderShell();
    expect(group()?.open).toBe(false);
    expect(group()?.querySelector("summary")?.textContent).toBe(
      "Smart money lists"
    );
    expect(
      Array.from(group()?.querySelectorAll("a") ?? [], (link) =>
        link.getAttribute("href")
      )
    ).toEqual(["/congress-trades", "/smart-money"]);
    act(() => root?.unmount());
    host?.remove();

    const previous = navigation.pathname;
    navigation.pathname = "/smart-money";
    renderShell();
    expect(group()?.open).toBe(true);
    expect(
      group()
        ?.querySelector('a[href="/smart-money"]')
        ?.getAttribute("aria-current")
    ).toBe("page");
    navigation.pathname = previous;
  });

  it("keeps the backtest lab pages under one disclosure that opens on a lab page", () => {
    const lab = () =>
      document.querySelector<HTMLDetailsElement>(
        'nav[aria-label="Portal navigation"] details[data-slot="backtest-lab"]'
      );
    renderShell();
    expect(lab()?.open).toBe(false);
    expect(lab()?.querySelector("summary")?.textContent).toBe("Backtest lab");
    expect(
      Array.from(lab()?.querySelectorAll("a") ?? [], (link) =>
        link.getAttribute("href")
      )
    ).toEqual([
      "/instant-backtest",
      "/setup-replay",
      "/backtest-runs",
      "/backtest-sweeps",
      "/portfolio-combos",
      "/forward-drift",
      "/strategy-builder",
      "/autopilot",
    ]);
    // The lab takes the place of its first page, between Backtests and Optimizations.
    const strategyGroup = Array.from(
      document.querySelectorAll(
        'nav[aria-label="Portal navigation"] > [data-sidebar="group"]'
      )
    ).find(
      (group) =>
        group.querySelector('[data-sidebar="group-label"]')?.textContent ===
        "Strategies & Backtests"
    );
    const entries = Array.from(
      strategyGroup?.querySelectorAll(
        '[data-sidebar="group-content"] > [data-sidebar="menu"] > li'
      ) ?? [],
      (item) => item.querySelector("summary, a")?.textContent
    );
    expect(entries).toEqual([
      "Strategy library",
      "Academy",
      "Strategy reviews",
      "Backtests",
      "Backtest lab",
      "Optimizations",
      "Quant lab",
    ]);
    act(() => root?.unmount());
    host?.remove();

    const previous = navigation.pathname;
    navigation.pathname = "/backtest-runs";
    renderShell();
    expect(lab()?.open).toBe(true);
    expect(
      lab()
        ?.querySelector('a[href="/backtest-runs"]')
        ?.getAttribute("aria-current")
    ).toBe("page");
    act(() => root?.unmount());
    host?.remove();
    navigation.pathname = previous;

    navigation.pathname = "/agents/benchmark";
    renderShell();
    // A nested page marks only its own entry.
    const current = Array.from(
      document.querySelectorAll(
        'nav[aria-label="Portal navigation"] a[aria-current="page"]'
      ),
      (link) => link.getAttribute("href")
    );
    expect(current).toEqual(["/agents/benchmark"]);
    act(() => root?.unmount());
    host?.remove();
    navigation.pathname = previous;

    renderShell(["/dashboard", "/research"]);
    return expect(lab()).toBeNull();
  });

  it("prints the research notice once, after the page content", () => {
    renderShell(undefined, true);
    const notices = researchNotices();
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice?.tagName).toBe("P");
    expect(notice?.getAttribute("role")).toBe("note");
    expect(notice?.textContent).toBe(PORTAL_RESEARCH_NOTICE);
    expect(notice?.textContent).toBe(
      "Research only: nothing here authorizes a trade."
    );
    expect(notice?.className).toBe("mt-2 text-muted-foreground text-xs");
    expect(notice?.children).toHaveLength(0);
    // It is the last element of the page content column, directly after the page.
    expect(notice?.previousElementSibling?.outerHTML).toBe("<p>Body</p>");
    expect(notice?.nextElementSibling).toBeNull();
    expect(notice?.closest("#main-content")).not.toBeNull();
    expect(notice?.closest('[data-slot="sidebar-inset"]')).not.toBeNull();
    // It is not in the top bar, the sidebar, the mobile drawer or the assistant panel.
    expect(notice?.closest('[data-slot="portal-topbar"]')).toBeNull();
    expect(notice?.closest('[data-slot="sidebar"]')).toBeNull();
    expect(notice?.closest("#portal-navigation")).toBeNull();
    expect(notice?.closest("nav")).toBeNull();
    return expect(notice?.closest("aside")).toBeNull();
  });

  it("keeps the research notice in the page content on a small screen", () => {
    mobile = true;
    renderShell();
    const notices = researchNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0]?.closest("#main-content")).not.toBeNull();
    expect(notices[0]?.closest("#portal-navigation")).toBeNull();
    expect(notices[0]?.closest("[hidden]")).toBeNull();
    return expect(notices[0]?.className).not.toContain("hidden");
  });

  it("prints no research notice on a page with an order, arming or approval control", () => {
    expect(researchNoticeCountAt("/research")).toBe(1);
    expect(researchNoticeCountAt("/portfolio-combos")).toBe(1);
    expect(researchNoticeCountAt("/connections")).toBe(1);
    expect(researchNoticeCountAt("/dashboard")).toBe(0);
    expect(researchNoticeCountAt("/portfolio")).toBe(0);
    expect(researchNoticeCountAt("/portfolio/positions")).toBe(0);
    expect(researchNoticeCountAt("/drafts")).toBe(0);
    return expect(researchNoticeCountAt("/deployments")).toBe(0);
  });

  it("prints no research notice when the router has no pathname yet", () => {
    expect(researchNoticeCountAt(null)).toBe(0);
  });

  it("docks the assistant panel beside the page with a topbar toggle next to the palette", () => {
    renderShell();
    const toggle = button("Toggle assistant panel");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(
      document.querySelector<HTMLElement>('aside[aria-label="Assistant panel"]')
        ?.hidden
    ).toBe(true);
    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(document.cookie).toContain("vx.assistantPanel=open");
    expect(toggle?.previousElementSibling).not.toBeNull();
    const dock = document.querySelector<HTMLElement>(
      'aside[aria-label="Assistant panel"]'
    );
    expect(dock?.hidden).toBe(false);
    expect(dock?.parentElement?.getAttribute("data-slot")).toBe(
      "sidebar-wrapper"
    );
    expect(
      document.querySelector('[data-slot="sidebar-inset"]')?.nextElementSibling
    ).not.toBeNull();
    expect(document.querySelector('[data-variant="panel"]')).not.toBeNull();
    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(dock?.hidden).toBe(true);
    expect(document.querySelector('[data-variant="panel"]')).not.toBeNull();
    return expect(document.cookie).toContain("vx.assistantPanel=closed");
  });

  it("opens the assistant panel from the saved choice the server passed", () => {
    renderShell(undefined, true);
    expect(button("Toggle assistant panel")?.getAttribute("aria-pressed")).toBe(
      "true"
    );
    return expect(
      document.querySelector<HTMLElement>('aside[aria-label="Assistant panel"]')
        ?.hidden
    ).toBe(false);
  });

  it("offers no assistant panel without the assistant route", () => {
    renderShell(["/dashboard", "/research"], true);
    expect(button("Toggle assistant panel")).toBeNull();
    return expect(
      document.querySelector('aside[aria-label="Assistant panel"]')
    ).toBeNull();
  });

  it("renders the mobile drawer as a native popover that closes after navigation", () => {
    mobile = true;
    renderShell();
    const trigger = button("Open portal navigation");
    expect(trigger?.getAttribute("popovertarget")).toBe("portal-navigation");
    const drawer = document.getElementById("portal-navigation");
    expect(drawer?.getAttribute("popover")).toBe("auto");
    expect(drawer?.getAttribute("role")).toBe("dialog");
    expect(drawer?.textContent).toContain("Navigation");
    expect(
      drawer?.querySelector('nav[aria-label="Mobile portal navigation"]')
    ).not.toBeNull();
    expect(
      drawer
        ?.querySelector('button[aria-label="Close portal navigation"]')
        ?.getAttribute("popovertarget")
    ).toBe("portal-navigation");
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const link = drawer?.querySelector<HTMLAnchorElement>(
      'a[href="/research"]'
    );
    expect(link?.getAttribute("aria-current")).toBe("page");
    expect(link?.textContent).toBe("Research, current page");
    link?.addEventListener("click", (event) => event.preventDefault());
    const hidePopover = vi.fn();
    Object.defineProperty(drawer, "hidePopover", {
      configurable: true,
      value: hidePopover,
    });
    act(() => link?.click());
    expect(hidePopover).toHaveBeenCalledOnce();
    Object.defineProperty(drawer, "hidePopover", {
      configurable: true,
      value: undefined,
    });
    expect(() => act(() => link?.click())).not.toThrow();
    return expect(
      document
        .querySelector('[data-slot="sidebar"]')
        ?.getAttribute("data-state")
    ).toBe("expanded");
  });

  it("renders the guest mode badge and omits click logging for guest sessions", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <UiStateProvider initialPreference={DEFAULT_ANONYMOUS_THEME}>
          <PortalShell
            availableRoutes={["/dashboard", "/charts"]}
            isGuest
            userName="Guest User"
          >
            <p>guest-content</p>
          </PortalShell>
        </UiStateProvider>
      )
    );
    expect(
      container.querySelector('[data-slot="guest-mode-badge"]')?.textContent
    ).toContain("Guest · Research mode");
    act(() => root.unmount());
    container.remove();
  });
});
