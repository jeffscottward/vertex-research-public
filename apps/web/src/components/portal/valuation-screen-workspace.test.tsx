// @vitest-environment jsdom
import {
  VALUATION_CONSUMER_PEERS,
  type ValuationList,
  type ValuationScreenRow,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  labValuationRow,
  labValuationScanGateway,
  labValuationScreenGateway,
} from "../../lab/fixtures/lenses.ts";
import type { ValuationScreenGateway } from "./valuation-screen-client.ts";

vi.mock("./valuation-screen-client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./valuation-screen-client.ts")>()),
  createBrowserValuationScreenGateway: () => labValuationScreenGateway,
}));

vi.mock("./valuation-scan-client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./valuation-scan-client.ts")>()),
  createBrowserValuationScanGateway: () => labValuationScanGateway,
}));

import { VALUATION_CONCURRENCY } from "./use-valuation-screen.ts";
import { ValuationScreenWorkspace } from "./valuation-screen-workspace.tsx";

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

interface Deferred<T> {
  promise: Promise<T>;
  reject: (reason: unknown) => void;
  resolve: (value: T) => void;
}

// The web lib target predates Promise.withResolvers (es2024).
const deferred = <T,>(): Deferred<T> => {
  const handle = {} as Deferred<T>;
  handle.promise = new Promise<T>((resolve, reject) => {
    handle.resolve = resolve;
    handle.reject = reject;
  });
  return handle;
};

const tick = (): Promise<void> => {
  const { promise, resolve } = deferred<void>();
  setTimeout(resolve, 0);
  return promise;
};

const settle = async () => {
  for (let index = 0; index < 20; index += 1) await act(tick);
};

const render = async (gateway: ValuationScreenGateway, clock = true) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      clock ? (
        <ValuationScreenWorkspace
          gateway={gateway}
          now={() => new Date("2026-12-15T03:00:00Z")}
        />
      ) : (
        <ValuationScreenWorkspace gateway={gateway} />
      )
    )
  );
  await settle();
  return container;
};

const row = (
  symbol: string,
  list: ValuationList,
  return1y: number | null = 0.1
): ValuationScreenRow => ({
  ...labValuationRow(symbol),
  list,
  return1y,
  symbol,
});

const gatewayWith = (overrides: Partial<ValuationScreenGateway> = {}) => {
  const saveFavorites = vi.fn<ValuationScreenGateway["saveFavorites"]>(
    async () => undefined
  );
  const gateway: ValuationScreenGateway = {
    favorites: async () => null,
    saveFavorites,
    screen: async (symbol) => row(symbol, "outside"),
    ...overrides,
  };
  return { gateway, saveFavorites };
};

const table = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("table")].find(
    (element) => element.querySelector("caption")?.textContent === label
  );

const rowSymbols = (container: HTMLElement, label: string) =>
  [...(table(container, label)?.querySelectorAll("tbody tr th") ?? [])].map(
    (cell) => (cell.querySelector("a") ?? cell).textContent ?? ""
  );

describe("valuation screen workspace", () => {
  it("screens the default favorites and offers to save them", async () => {
    const { gateway, saveFavorites } = gatewayWith();
    const container = await render(gateway);
    expect(container.querySelector("h1")?.textContent).toBe("Valuation screen");
    const favorites = table(container, "Consumer favorites");
    expect(favorites?.textContent).toContain("MNST");
    expect(favorites?.textContent).toContain("VSXY");
    expect(favorites?.textContent).toContain("CAKE");
    expect(container.textContent).toContain("Screened");
    const save = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Save as pick list")
    );
    await act(async () => save?.click());
    await settle();
    expect(saveFavorites).toHaveBeenCalledWith(
      ["MNST", "VSXY", "CAKE"],
      "2026-12-14"
    );
    expect(container.textContent).toContain(
      "Saved as the pick list “Consumer favorites”."
    );
    expect(container.textContent).toContain("Edit on Pick lists");
  });

  it("uses the saved list, fetches each symbol once and keeps at most 2 in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    const screen = vi.fn(async (symbol: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await tick();
      inFlight -= 1;
      return row(symbol, "outside");
    });
    const { gateway } = gatewayWith({
      favorites: async () => ["KO", "ZZZ"],
      screen,
    });
    const container = await render(gateway);
    expect(peak).toBeLessThanOrEqual(VALUATION_CONCURRENCY);
    const called = screen.mock.calls.map(([symbol]) => symbol);
    expect(new Set(called).size).toBe(called.length);
    expect(called.slice(0, 2)).toEqual(["KO", "ZZZ"]);
    expect(called).toHaveLength(VALUATION_CONSUMER_PEERS.length + 1);
    expect(container.textContent).toContain("Your pick list");
    expect(container.textContent).not.toContain("Save as pick list");
  });

  it("shows full and wide peers in order, every peer on request, failed rows with retry", async () => {
    let attempts = 0;
    const screen = vi.fn(async (symbol: string) => {
      if (symbol === "KO") return row(symbol, "wide", 0.5);
      if (symbol === "PEP") return row(symbol, "full", null);
      if (symbol === "KDP") return { ...row(symbol, "full", 0.2), name: null };
      if (symbol === "COKE") return row(symbol, "wide", 0.9);
      if (symbol === "FIZZ") {
        attempts += 1;
        if (attempts === 1)
          throw Object.assign(new Error("x"), {
            code: "UNAVAILABLE",
            message: "Source down",
          });
        return row(symbol, "full", 0.1);
      }
      if (symbol === "DECK")
        throw Object.assign(new Error("x"), {
          code: "FORBIDDEN",
          message: "no",
        });
      return row(symbol, "outside");
    });
    const container = await render(gatewayWith({ screen }).gateway);
    const label = "Consumer peers in the screen";
    expect(rowSymbols(container, label).slice(0, 4)).toEqual([
      "KDP",
      "PEP",
      "COKE",
      "KO",
    ]);
    expect(container.textContent).toContain(
      "Could not screen FIZZ: Source down"
    );
    expect(container.textContent).toContain(
      "Could not screen DECK: Operator access required."
    );
    expect(container.textContent).not.toContain("Retry DECK");
    expect(container.textContent).toMatch(/\d+ screened, 2 failed, 0 pending/u);
    const retry = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Retry FIZZ")
    );
    await act(async () => retry?.click());
    await settle();
    expect(rowSymbols(container, label).slice(0, 3)).toEqual([
      "KDP",
      "FIZZ",
      "PEP",
    ]);
    expect(rowSymbols(container, label)).not.toContain("CELH");
    const toggle = [...container.querySelectorAll("label")]
      .find((element) => element.textContent?.includes("Show every peer"))
      ?.querySelector("input");
    await act(async () => toggle?.click());
    expect(rowSymbols(container, label)).toContain("CELH");
  });

  it("screens the defaults without a save button when the pick list cannot be read", async () => {
    const container = await render(
      gatewayWith({ favorites: () => Promise.reject(new Error("down")) })
        .gateway
    );
    expect(table(container, "Consumer favorites")?.textContent).toContain(
      "MNST"
    );
    expect(container.textContent).not.toContain("Save as pick list");
    expect(container.textContent).toContain(
      "Could not read your pick lists; showing the defaults."
    );
  });

  it("uses the defaults when the saved list is empty, retries a favorite and reports a failed save", async () => {
    const container = await render(
      gatewayWith({ favorites: async () => [] }).gateway
    );
    expect(container.textContent).not.toContain("Save as pick list");
    let calls = 0;
    const failing = await render(
      gatewayWith({
        saveFavorites: () =>
          Promise.reject(Object.assign(new Error("x"), { message: "Busy" })),
        screen: async (symbol) => {
          if (symbol === "CAKE" && calls++ === 0)
            throw Object.assign(new Error("x"), { message: "Timeout" });
          return row(symbol, "wide");
        },
      }).gateway,
      false
    );
    expect(failing.textContent).toContain("Could not screen CAKE: Timeout");
    const retry = [...failing.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Retry CAKE")
    );
    await act(async () => retry?.click());
    await settle();
    expect(failing.textContent).not.toContain("Could not screen CAKE");
    const save = [...failing.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Save as pick list")
    );
    await act(async () => save?.click());
    await settle();
    expect(failing.textContent).toContain("Could not save: Busy");
  });

  it("drops answers that arrive after the page closed", async () => {
    const favorites = deferred<readonly string[] | null>();
    const early = createRoot(document.createElement("div"));
    await act(async () =>
      early.render(
        <ValuationScreenWorkspace
          gateway={gatewayWith({ favorites: () => favorites.promise }).gateway}
        />
      )
    );
    await act(async () => early.unmount());
    favorites.resolve(null);
    await settle();

    const pending = new Map<string, Deferred<ValuationScreenRow>>();
    const late = createRoot(document.createElement("div"));
    await act(async () =>
      late.render(
        <ValuationScreenWorkspace
          gateway={
            gatewayWith({
              screen: (symbol) => {
                const handle = deferred<ValuationScreenRow>();
                pending.set(symbol, handle);
                return handle.promise;
              },
            }).gateway
          }
        />
      )
    );
    await settle();
    expect([...pending.keys()]).toEqual(["MNST", "VSXY"]);
    await act(async () => late.unmount());
    pending.get("MNST")?.resolve(row("MNST", "outside"));
    pending.get("VSXY")?.reject(new Error("late"));
    await settle();
    // The queue stops at unmount: no request for the third favorite.
    expect([...pending.keys()]).toEqual(["MNST", "VSXY"]);
  });

  it("uses the browser gateway when none is given", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<ValuationScreenWorkspace />));
    await settle();
    expect(container.textContent).toContain("MNST Demo Co (fake)");
    expect(rowSymbols(container, "Whole market scan")).toEqual([
      "SIF",
      "WGO",
      "GIII",
    ]);
  });

  it("shows the whole-market section from the given scan gateway", async () => {
    const list = vi.fn(labValuationScanGateway.list);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () =>
      root.render(
        <ValuationScreenWorkspace
          gateway={gatewayWith().gateway}
          scanGateway={{ list }}
        />
      )
    );
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
    const headings = [...container.querySelectorAll("h2")].map(
      (heading) => heading.textContent
    );
    expect(headings.indexOf("Whole market")).toBe(
      headings.indexOf("Rules and lists") + 1
    );
    expect(rowSymbols(container, "Whole market scan")).toContain("SIF");
  });

  it("shows pending rows while screening", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () =>
      root.render(
        <ValuationScreenWorkspace
          gateway={
            gatewayWith({
              screen: () => deferred<ValuationScreenRow>().promise,
            }).gateway
          }
        />
      )
    );
    await settle();
    expect(container.textContent).toContain("Screening…");
    expect(container.textContent).toContain("0 screened, 0 failed,");
    const waiting = await render(
      gatewayWith({
        favorites: () => deferred<readonly string[] | null>().promise,
      }).gateway
    );
    expect(waiting.textContent).toContain("Loading favorites…");
  });
});
