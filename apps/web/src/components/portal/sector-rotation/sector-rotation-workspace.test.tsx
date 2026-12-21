// @vitest-environment jsdom
import type {
  SectorRotationMapInput,
  SectorRotationMapOutput,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  SECTORS_PRESET,
  type SectorRotationGateway,
  type SectorRotationUniversePreset,
} from "./sector-rotation-client.ts";
import {
  PLAY_STEP_MS,
  parseSectorRotationParams,
  sectorRotationSearch,
} from "./sector-rotation-params.ts";
import {
  laggardSeries,
  leaderSeries,
  mapFixture,
} from "./sector-rotation-test-fixtures.ts";
import {
  formatPeriods,
  quadrantCounts,
  rowsAt,
  SectorRotationWorkspace,
  unionDates,
} from "./sector-rotation-workspace.tsx";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousAct = testGlobal.IS_REACT_ACT_ENVIRONMENT;
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  if (previousAct === undefined) {
    delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
    return;
  }
  testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});
const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
  return document.body.replaceChildren();
});

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

const WATCHLIST: SectorRotationUniversePreset = {
  id: "watchlist",
  label: "Watchlist (2)",
  universe: { kind: "custom", symbols: ["AAPL", "MSFT"] },
};

const gatewayWith = (
  map: (input: SectorRotationMapInput) => Promise<SectorRotationMapOutput>,
  universes: SectorRotationGateway["universes"] = async () => [
    SECTORS_PRESET,
    WATCHLIST,
  ]
): SectorRotationGateway => ({ map: vi.fn(map), universes: vi.fn(universes) });

// The breadth card loads on its own; these tests cover the rotation map, so it shows its loading line.
const breadthGateway = { calendar: () => new Promise<never>(() => undefined) };

const render = async (
  gateway: SectorRotationGateway,
  initial?: Parameters<typeof SectorRotationWorkspace>[0]["initial"]
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <SectorRotationWorkspace
        breadthGateway={breadthGateway}
        gateway={gateway}
        initial={initial}
      />
    );
    return await flush();
  });
  return container;
};

const act$ = async (run: () => void) =>
  await act(async () => {
    run();
    return await flush();
  });

const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find(
    (element) =>
      element.textContent === text ||
      element.getAttribute("aria-label") === text
  );

const click = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy();
  return await act$(() => (element as HTMLElement).click());
};

const setValue = async (
  element: Element | null | undefined,
  value: string,
  event: "change" | "input"
) => {
  expect(element).toBeTruthy();
  const prototype =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  return await act$(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value
    );
    element?.dispatchEvent(new Event(event, { bubbles: true }));
  });
};

const universeTrigger = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>(
    "#sector-rotation-universe-select"
  ) as HTMLButtonElement;

const chooseUniverse = async (container: HTMLElement, value: string) => {
  await click(universeTrigger(container));
  const option = container.querySelector<HTMLButtonElement>(
    `[role="listbox"] [data-option-value="${value}"]`
  );
  return await click(option);
};

const universeOptionValues = async (container: HTMLElement) => {
  const trigger = universeTrigger(container);
  await click(trigger);
  const values = [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[role="listbox"] [data-option-value]'
    ),
  ].map((el) => el.getAttribute("data-option-value") ?? "");
  await click(trigger);
  return values;
};

const chooseTail = async (container: HTMLElement, length: number) =>
  click(
    container.querySelector(
      `[aria-labelledby="sector-rotation-tail"] [data-pill-value="${length}"]`
    )
  );
const scrub = (container: HTMLElement, index: number) =>
  setValue(
    container.querySelector('input[type="range"]'),
    String(index),
    "input"
  );
const row = (container: HTMLElement, symbol: string) =>
  [...(container.querySelector(`[data-row="${symbol}"]`)?.children ?? [])].map(
    (cell) => cell.textContent
  );

describe("sector rotation workspace helpers", () => {
  it("lists every date once, oldest first", () => {
    expect(unionDates([laggardSeries(), leaderSeries()])).toEqual([
      "2026-10-09",
      "2026-10-16",
      "2026-10-23",
      "2026-10-30",
    ]);
    return expect(unionDates([])).toEqual([]);
  });

  it("computes values and the quadrant streak at a date", () => {
    const series = [leaderSeries(), laggardSeries()];
    expect(rowsAt(series, null)).toEqual([
      expect.objectContaining({
        periods: 2,
        since: "2026-10-23",
        symbol: "XLK",
      }),
      expect.objectContaining({
        periods: 1,
        since: "2026-10-30",
        symbol: "XLE",
      }),
    ]);
    expect(rowsAt(series, "2026-10-23")).toEqual([
      expect.objectContaining({ periods: 1, since: "2026-10-23" }),
      expect.objectContaining({ periods: 2, since: "2026-10-16" }),
    ]);
    return expect(rowsAt(series, "2026-10-09")[1]).toEqual({
      name: null,
      periods: 0,
      point: null,
      since: null,
      symbol: "XLE",
    });
  });

  return it("formats streak lengths with their unit", () => {
    expect(formatPeriods(1, "daily")).toBe("1 day");
    expect(formatPeriods(3, "daily")).toBe("3 days");
    expect(formatPeriods(1, "weekly")).toBe("1 week");
    return expect(formatPeriods(2, "weekly")).toBe("2 weeks");
  });
});

describe("sector rotation URL settings and quadrant counts", () => {
  it("parses the URL with defaults for missing or unknown values", () => {
    expect(parseSectorRotationParams({})).toEqual({
      tailLength: 10,
      timeframe: "weekly",
      universeId: "sectors",
    });
    expect(
      parseSectorRotationParams({
        tail: "7",
        timeframe: "monthly",
        universe: ["a", "b"],
      })
    ).toEqual({ tailLength: 10, timeframe: "weekly", universeId: "sectors" });
    expect(
      parseSectorRotationParams({ tail: "x", universe: "bad id!" })
    ).toEqual({ tailLength: 10, timeframe: "weekly", universeId: "sectors" });
    expect(
      parseSectorRotationParams({
        tail: "5",
        timeframe: "daily",
        universe: "watchlist",
      })
    ).toEqual({ tailLength: 5, timeframe: "daily", universeId: "watchlist" });
    expect(
      parseSectorRotationParams({ universe: "basket:b-42" }).universeId
    ).toBe("basket:b-42");
  });

  it("writes only the settings that differ from the defaults", () => {
    expect(
      sectorRotationSearch({
        tailLength: 10,
        timeframe: "weekly",
        universeId: "sectors",
      })
    ).toBe("");
    expect(
      sectorRotationSearch({
        tailLength: 20,
        timeframe: "daily",
        universeId: "watchlist",
      })
    ).toBe("?tail=20&timeframe=daily&universe=watchlist");
  });

  it("counts rows per quadrant, skipping rows without a point", () => {
    const rows = rowsAt(mapFixture().series, null);
    const counts = quadrantCounts([
      ...rows,
      { name: null, periods: 0, point: null, since: null, symbol: "NONE" },
    ]);
    expect(
      counts.leading + counts.improving + counts.weakening + counts.lagging
    ).toBe(rows.filter((entry) => entry.point !== null).length);
    expect(counts.leading).toBeGreaterThanOrEqual(1);
    expect(counts.improving).toBeGreaterThanOrEqual(1);
  });
});

describe("SectorRotationWorkspace page chrome", () => {
  it("shows the header, as-of chip, KPI counts, panels and ticker links by default", async () => {
    const container = await render(gatewayWith(async () => mapFixture()));
    expect(container.querySelector("h1")?.textContent).toBe("Sector rotation");
    expect(
      container.querySelector('[data-slot="badge"]')?.textContent
    ).toContain("As of 2026-10-30");
    expect(
      container.querySelector('[data-quadrant="leading"]')?.textContent
    ).toContain("Leading");
    expect(
      container.querySelector('[data-slot="table-scroll"]')
    ).not.toBeNull();
    const links = [
      ...container.querySelectorAll('a[data-slot="ticker-link"]'),
    ].map((link) => link.textContent);
    expect(links).toContain("XLE");
    expect(links).toContain("XLK");
    expect(window.location.search).toBe("");
    const link = container.querySelector('a[data-slot="ticker-link"]');
    expect(link?.className).toContain("min-h-11");
    expect(link?.className).toContain("inline-flex");
    expect(link?.className).toContain("items-center");
  });

  it("starts from the URL settings and keeps the URL in sync", async () => {
    window.history.replaceState(null, "", "/sector-rotation?tail=20");
    const gateway = gatewayWith(async (input) =>
      mapFixture({ timeframe: input.timeframe ?? "weekly" })
    );
    const container = await render(gateway, {
      tailLength: 20,
      timeframe: "daily",
      universeId: "sectors",
    });
    expect(gateway.map).toHaveBeenCalledWith({
      timeframe: "daily",
      universe: { kind: "sectors" },
    });
    expect(window.location.search).toBe("?tail=20&timeframe=daily");
    await click(button(container, "Weekly"));
    expect(window.location.search).toBe("?tail=20");
    await chooseUniverse(container, "watchlist");
    expect(window.location.search).toBe("?tail=20&universe=watchlist");
  });

  it("keeps parameters it does not own in the URL", async () => {
    window.history.replaceState(
      null,
      "",
      "/sector-rotation?theme=light&timeframe=daily#map"
    );
    const gateway = gatewayWith(async (input) =>
      mapFixture({ timeframe: input.timeframe ?? "weekly" })
    );
    const container = await render(gateway, {
      tailLength: 10,
      timeframe: "daily",
      universeId: "sectors",
    });
    expect(window.location.search).toBe("?theme=light&timeframe=daily");
    await click(button(container, "Weekly"));
    expect(window.location.search).toBe("?theme=light");
    await chooseTail(container, 20);
    expect(window.location.search).toBe("?theme=light&tail=20");
    expect(window.location.pathname).toBe("/sector-rotation");
    return expect(window.location.hash).toBe("#map");
  });

  it("refreshes from the header and shows loading and unavailable chips", async () => {
    let fail = false;
    let release: () => void = () => undefined;
    const gateway = gatewayWith(
      () =>
        new Promise((resolve, reject) => {
          release = () =>
            fail ? reject(new Error("boom")) : resolve(mapFixture());
        })
    );
    const container = await render(gateway);
    expect(
      container.querySelector('[data-slot="badge"]')?.textContent
    ).toContain("Loading");
    expect(button(container, "Refresh")?.hasAttribute("disabled")).toBe(true);
    await act$(() => release());
    fail = true;
    await click(button(container, "Refresh"));
    expect(gateway.map).toHaveBeenCalledTimes(2);
    await act$(() => release());
    expect(container.querySelector('[data-slot="badge"]')?.textContent).toMatch(
      /^Status:Load failed \d\d:\d\d UTC$/u
    );
  });
});

describe("SectorRotationWorkspace preset restore", () => {
  /** A universes() call that settles only when the test says so. */
  const heldPresets = () => {
    let settle: (
      outcome: readonly SectorRotationUniversePreset[] | Error
    ) => void = () => undefined;
    const universes = () =>
      new Promise<readonly SectorRotationUniversePreset[]>(
        (resolve, reject) => {
          settle = (outcome) =>
            outcome instanceof Error ? reject(outcome) : resolve(outcome);
        }
      );
    return {
      settle: (outcome: readonly SectorRotationUniversePreset[] | Error) =>
        act$(() => settle(outcome)),
      universes,
    };
  };
  const BASKET: SectorRotationUniversePreset = {
    id: "basket:b-42",
    label: "Basket Energy (2)",
    universe: { kind: "custom", symbols: ["XOM", "CVX"] },
  };

  it("waits for the lists before drawing a linked watchlist", async () => {
    window.history.replaceState(
      null,
      "",
      "/sector-rotation?theme=light&universe=watchlist"
    );
    const held = heldPresets();
    const gateway = gatewayWith(async () => mapFixture(), held.universes);
    const container = await render(gateway, {
      tailLength: 10,
      timeframe: "weekly",
      universeId: "watchlist",
    });
    expect(gateway.map).not.toHaveBeenCalled();
    const pending = universeTrigger(container);
    expect(pending.disabled).toBe(true);
    expect(pending.getAttribute("aria-busy")).toBe("true");
    expect(pending.getAttribute("data-select-value")).toBe("watchlist");
    expect(pending.textContent).toContain("Loading lists…");
    expect(container.textContent).toContain("Loading sector rotation…");
    expect(button(container, "Refresh")?.hasAttribute("disabled")).toBe(true);
    // A timeframe switch while the lists load still draws nothing.
    await click(button(container, "Daily"));
    expect(gateway.map).not.toHaveBeenCalled();
    await held.settle([SECTORS_PRESET, WATCHLIST]);
    expect(gateway.map).toHaveBeenCalledTimes(1);
    expect(gateway.map).toHaveBeenCalledWith({
      timeframe: "daily",
      universe: { kind: "custom", symbols: ["AAPL", "MSFT"] },
    });
    const resolved = universeTrigger(container);
    expect(resolved.disabled).toBe(false);
    expect(resolved.getAttribute("data-select-value")).toBe("watchlist");
    expect(await universeOptionValues(container)).toEqual([
      "sectors",
      "watchlist",
      "custom",
    ]);
    return expect(window.location.search).toBe(
      "?theme=light&universe=watchlist&timeframe=daily"
    );
  });

  it("restores a basket link", async () => {
    window.history.replaceState(
      null,
      "",
      "/sector-rotation?universe=basket:b-42"
    );
    const held = heldPresets();
    const gateway = gatewayWith(async () => mapFixture(), held.universes);
    const container = await render(
      gateway,
      parseSectorRotationParams({ universe: "basket:b-42" })
    );
    expect(gateway.map).not.toHaveBeenCalled();
    await held.settle([SECTORS_PRESET, WATCHLIST, BASKET]);
    expect(gateway.map).toHaveBeenCalledTimes(1);
    expect(gateway.map).toHaveBeenCalledWith({
      timeframe: "weekly",
      universe: { kind: "custom", symbols: ["XOM", "CVX"] },
    });
    expect(universeTrigger(container).getAttribute("data-select-value")).toBe(
      "basket:b-42"
    );
    return expect(
      new URLSearchParams(window.location.search).get("universe")
    ).toBe("basket:b-42");
  });

  it("falls back to the sector ETFs and cleans the URL for an unknown list", async () => {
    window.history.replaceState(
      null,
      "",
      "/sector-rotation?theme=light&universe=gone&tail=20"
    );
    const held = heldPresets();
    const gateway = gatewayWith(async () => mapFixture(), held.universes);
    const container = await render(gateway, {
      tailLength: 20,
      timeframe: "weekly",
      universeId: "gone",
    });
    expect(gateway.map).not.toHaveBeenCalled();
    expect(universeTrigger(container).getAttribute("data-select-value")).toBe(
      "gone"
    );
    await held.settle([SECTORS_PRESET, WATCHLIST]);
    expect(gateway.map).toHaveBeenCalledTimes(1);
    expect(gateway.map).toHaveBeenCalledWith({
      timeframe: "weekly",
      universe: { kind: "sectors" },
    });
    const select = universeTrigger(container);
    expect(select.disabled).toBe(false);
    expect(select.getAttribute("data-select-value")).toBe("sectors");
    expect(await universeOptionValues(container)).not.toContain("gone");
    return expect(window.location.search).toBe("?theme=light&tail=20");
  });

  it("falls back to the sector ETFs and cleans the URL when the lists fail", async () => {
    window.history.replaceState(
      null,
      "",
      "/sector-rotation?universe=watchlist&theme=light"
    );
    const held = heldPresets();
    const gateway = gatewayWith(async () => mapFixture(), held.universes);
    const container = await render(gateway, {
      tailLength: 10,
      timeframe: "weekly",
      universeId: "watchlist",
    });
    expect(gateway.map).not.toHaveBeenCalled();
    await held.settle(new Error("offline"));
    expect(gateway.map).toHaveBeenCalledTimes(1);
    expect(gateway.map).toHaveBeenCalledWith({
      timeframe: "weekly",
      universe: { kind: "sectors" },
    });
    const select = universeTrigger(container);
    expect(select.getAttribute("data-select-value")).toBe("sectors");
    expect(await universeOptionValues(container)).toEqual([
      "sectors",
      "custom",
    ]);
    return expect(window.location.search).toBe("?theme=light");
  });

  it("keeps a typed list choice when the lists arrive", async () => {
    const held = heldPresets();
    const gateway = gatewayWith(async () => mapFixture(), held.universes);
    const container = await render(gateway, {
      tailLength: 10,
      timeframe: "weekly",
      universeId: "custom",
    });
    expect(universeTrigger(container).disabled).toBe(false);
    expect(container.textContent).toContain(
      "Type up to 30 tickers and select Apply to draw them."
    );
    await held.settle([SECTORS_PRESET, WATCHLIST]);
    expect(universeTrigger(container).getAttribute("data-select-value")).toBe(
      "custom"
    );
    expect(gateway.map).not.toHaveBeenCalled();
    return expect(window.location.search).toBe("?universe=custom");
  });

  it("loads the default sector view once when an equal preset list arrives", async () => {
    const held = heldPresets();
    const gateway = gatewayWith(async () => mapFixture(), held.universes);
    const container = await render(gateway);
    expect(gateway.map).toHaveBeenCalledTimes(1);
    expect(universeTrigger(container).disabled).toBe(false);
    // A fresh (equal) sectors preset object, as a server round trip would return.
    await held.settle([
      {
        ...SECTORS_PRESET,
        universe: { kind: "sectors" },
      },
      WATCHLIST,
    ]);
    expect(gateway.map).toHaveBeenCalledTimes(1);
    expect(row(container, "XLK")[0]).toBe("XLK");
    return expect(window.location.search).toBe("");
  });
});

describe("SectorRotationWorkspace", () => {
  it("renders the stored weekly sector map, the table and the method note", async () => {
    const gateway = gatewayWith(async () => mapFixture());
    const container = await render(gateway);
    expect(gateway.map).toHaveBeenCalledWith({
      timeframe: "weekly",
      universe: { kind: "sectors" },
    });
    const text = container.textContent;
    expect(text).toContain(
      "Our own relative strength ratio and momentum, both centered on 100. Not the RRG® / JdK algorithm."
    );
    expect(text).toContain(
      "Stored nightly. As of 2026-10-30 against SPY. Generated 2026-10-30T22:00:00.000Z."
    );
    expect(container.querySelector('svg[role="img"]')).not.toBeNull();
    expect(row(container, "XLK")).toEqual([
      "XLK",
      "Technology",
      "101.25",
      "101.50",
      "Leading",
      "2 weeks",
      "2026-10-23",
    ]);
    expect(row(container, "XLE")).toEqual([
      "XLE",
      "–",
      "98.60",
      "100.20",
      "Improving",
      "1 week",
      "2026-10-30",
    ]);
    expect(button(container, "Weekly")?.getAttribute("aria-selected")).toBe(
      "true"
    );
    expect(container.querySelector("select")).toBeNull();
    return expect(await universeOptionValues(container)).toHaveLength(3);
  });

  it("reloads on a timeframe switch", async () => {
    const gateway = gatewayWith(async (input) =>
      mapFixture({ timeframe: input.timeframe ?? "weekly" })
    );
    const container = await render(gateway);
    await click(button(container, "Daily"));
    expect(gateway.map).toHaveBeenLastCalledWith({
      timeframe: "daily",
      universe: { kind: "sectors" },
    });
    expect(button(container, "Daily")?.getAttribute("aria-selected")).toBe(
      "true"
    );
    return expect(row(container, "XLK")[5]).toBe("2 days");
  });

  it("shows Staples vs S&P 500 on the daily sector map only", async () => {
    const gateway = gatewayWith(async (input) =>
      mapFixture({
        staplesVsSp500: {
          asOf: "2026-10-30",
          changePct: 1.5,
          fromDate: "2025-10-29",
          reason: "XLP/SPY changed +1.50% over 252 sessions.",
          sessions: 300,
          state: "staples_ahead",
        },
        timeframe: input.timeframe ?? "weekly",
      })
    );
    const container = await render(gateway);
    expect(container.querySelector("#sector-rotation-staples")).toBeNull();
    await click(button(container, "Daily"));
    expect(
      container.querySelector('[data-staples-state="staples_ahead"]')
        ?.textContent
    ).toBe("+1.50%");
  });

  it("switches to a preset list and to a typed custom list", async () => {
    const gateway = gatewayWith(async () =>
      mapFixture({
        errors: [{ reason: "No bars", symbol: "ZZZZ" }],
        source: "computed",
        universe: "custom",
      })
    );
    const container = await render(gateway);
    await chooseUniverse(container, "watchlist");
    expect(gateway.map).toHaveBeenLastCalledWith({
      timeframe: "weekly",
      universe: { kind: "custom", symbols: ["AAPL", "MSFT"] },
    });
    expect(container.textContent).toContain("Computed now.");
    expect(container.textContent).toContain("ZZZZ: No bars");
    await chooseUniverse(container, "custom");
    expect(container.textContent).toContain(
      "Type up to 30 tickers and select Apply to draw them."
    );
    expect(gateway.map).toHaveBeenCalledTimes(2);
    const input = container.querySelector("form input");
    await click(button(container, "Apply"));
    expect(container.textContent).toContain("Type at least one ticker.");
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.getAttribute("aria-describedby")).toBe(
      "sector-rotation-custom-error"
    );
    await setValue(input, "nvda, amd", "input");
    await click(button(container, "Apply"));
    expect(container.textContent).not.toContain("Type at least one ticker.");
    return expect(gateway.map).toHaveBeenLastCalledWith({
      timeframe: "weekly",
      universe: { kind: "custom", symbols: ["NVDA", "AMD"] },
    });
  });

  it("falls back to the sector ETFs when the preset lists fail or omit them", async () => {
    const failing = gatewayWith(
      async () => mapFixture(),
      async () => {
        throw new Error("offline");
      }
    );
    const container = await render(failing);
    expect(await universeOptionValues(container)).toHaveLength(2);
    const empty = gatewayWith(
      async () => mapFixture(),
      async () => []
    );
    await render(empty);
    return expect(empty.map).toHaveBeenLastCalledWith({
      timeframe: "weekly",
      universe: { kind: "sectors" },
    });
  });

  it("ignores presets that arrive after the page closed", async () => {
    let resolve: (presets: readonly SectorRotationUniversePreset[]) => void =
      () => undefined;
    const gateway = gatewayWith(
      async () => mapFixture(),
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    await render(gateway);
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => {
      resolve([SECTORS_PRESET]);
      return await flush();
    });
    return expect(gateway.universes).toHaveBeenCalledTimes(1);
  });

  it("changes table values with the scrubber and the tail length", async () => {
    const container = await render(gatewayWith(async () => mapFixture()));
    await scrub(container, 1);
    expect(container.textContent).toContain("Date 2026-10-16");
    expect(row(container, "XLK").slice(2)).toEqual([
      "99.80",
      "100.80",
      "Improving",
      "2 weeks",
      "2026-10-09",
    ]);
    expect(row(container, "XLE").slice(4)).toEqual([
      "Lagging",
      "1 week",
      "2026-10-16",
    ]);
    await scrub(container, 0);
    expect(row(container, "XLE")[2]).toBe("No data on this date");
    await chooseTail(container, 5);
    return expect(container.querySelector("figcaption")?.textContent).toContain(
      "Tails show up to 5 weeks to 2026-10-09"
    );
  });

  it("plays one date per step, pauses, stops at the end and restarts", async () => {
    vi.useFakeTimers();
    const container = await render(gatewayWith(async () => mapFixture()));
    const range = () =>
      container.querySelector('input[type="range"]') as HTMLInputElement;
    // At the latest date, Play starts again from the first date.
    await click(button(container, "Play"));
    expect(range().value).toBe("0");
    await act$(() => vi.advanceTimersByTime(PLAY_STEP_MS));
    expect(range().value).toBe("1");
    await click(button(container, "Pause"));
    await act$(() => vi.advanceTimersByTime(PLAY_STEP_MS * 3));
    expect(range().value).toBe("1");
    await click(button(container, "Play"));
    await act$(() => vi.advanceTimersByTime(PLAY_STEP_MS));
    await act$(() => vi.advanceTimersByTime(PLAY_STEP_MS));
    expect(range().value).toBe("3");
    expect(button(container, "Play")).toBeTruthy();
    // Moving the scrubber stops playback.
    await click(button(container, "Play"));
    await scrub(container, 2);
    await act$(() => vi.advanceTimersByTime(PLAY_STEP_MS * 2));
    return expect(range().value).toBe("2");
  });

  it("highlights a series from its table row", async () => {
    const container = await render(gatewayWith(async () => mapFixture()));
    const xle = container.querySelector('[data-row="XLE"]');
    await act$(() =>
      xle?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
    );
    expect(xle?.className).toContain("bg-muted");
    expect(container.querySelector("[data-tooltip]")).not.toBeNull();
    await act$(() =>
      xle?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }))
    );
    expect(container.querySelector("[data-tooltip]")).toBeNull();
    const ticker = container.querySelector<HTMLAnchorElement>(
      '[data-row="XLK"] a[data-slot="ticker-link"]'
    );
    await act$(() => ticker?.focus());
    expect(container.querySelector('[data-row="XLK"]')?.className).toContain(
      "bg-muted"
    );
    expect(container.querySelector("[data-tooltip]")?.textContent).toContain(
      "XLK"
    );
    await act$(() => ticker?.blur());
    return expect(container.querySelector("[data-tooltip]")).toBeNull();
  });

  it("renders a calm read-only viewer notice on HTTP 403 forbidden without a red error alert", async () => {
    const container = await render(
      gatewayWith(async () => {
        throw Object.assign(new Error("Forbidden"), {
          code: "FORBIDDEN",
          status: 403,
        });
      })
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Status:Read-only viewer"
    );
    expect(
      container.querySelector('[data-viewer-restricted="sector-rotation"]')
        ?.textContent
    ).toContain("Read-only viewer snapshot");
  });

  it("reports an empty map", async () => {
    const container = await render(
      gatewayWith(async () => mapFixture({ series: [] }))
    );
    expect(container.textContent).toContain(
      "No points to draw for this list yet."
    );
    expect(container.querySelector('svg[role="img"]')).toBeNull();
    return expect(container.querySelector('[data-slot="kpi-row"]')).toBeNull();
  });

  it("shows loading, the not-collected notice and retries", async () => {
    let fail = true;
    const gateway = gatewayWith(async () => {
      if (fail)
        throw Object.assign(new Error("Sector rotation not yet collected"), {
          code: "NOT_FOUND",
        });
      return mapFixture();
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-19T14:05:30.000Z"));
    const container = await render(gateway);
    // One trailing full stop of the message is dropped before the separator.
    expect(container.querySelector('[role="alert"] p')?.textContent).toBe(
      "Sector rotation load failed: Sector rotation not yet collected. The nightly job fills it after the US close · 14:05 UTC · try again after the nightly run"
    );
    expect(container.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Status:Load failed 14:05 UTC"
    );
    fail = false;
    await click(button(container, "Try again"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    // A retry can help after a server error; a storage error already names its next step.
    const serverError = await render(
      gatewayWith(async () => {
        throw Object.assign(new Error("Map read failed"), {
          code: "INTERNAL_SERVER_ERROR",
        });
      })
    );
    expect(serverError.querySelector('[role="alert"] p')?.textContent).toBe(
      "Sector rotation load failed: Map read failed · 14:05 UTC · press Try again"
    );
    const noStorage = await render(
      gatewayWith(async () => {
        throw Object.assign(
          new Error(
            "Sector rotation storage is not configured on this server; ask the operator"
          ),
          { code: "STORAGE_ERROR" }
        );
      })
    );
    expect(noStorage.querySelector('[role="alert"] p')?.textContent).toBe(
      "Sector rotation load failed: Sector rotation storage is not configured on this server; ask the operator · 14:05 UTC"
    );
    // A rejected request names the input that the user can change.
    const rejected = await render(
      gatewayWith(async () => {
        throw Object.assign(new Error("Too many symbols."), {
          code: "BAD_REQUEST",
        });
      })
    );
    expect(rejected.querySelector('[role="alert"] p')?.textContent).toBe(
      "Sector rotation load failed: Too many symbols · 14:05 UTC · change the ticker list"
    );
    // The server message already holds a time: the failure clock is not repeated.
    const timedOut = await render(
      gatewayWith(async () => {
        throw Object.assign(
          new Error(
            "Sector rotation request timed out at 13:58 UTC. Nothing was changed."
          ),
          { code: "UNAVAILABLE" }
        );
      })
    );
    const timedOutText =
      timedOut.querySelector('[role="alert"] p')?.textContent ?? "";
    expect(timedOutText).toBe(
      "Sector rotation load failed: Sector rotation request timed out at 13:58 UTC. Nothing was changed · press Try again"
    );
    expect(timedOutText.match(/\d{2}:\d{2} UTC/gu)).toEqual(["13:58 UTC"]);
    expect(timedOut.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Status:Load failed 14:05 UTC"
    );
    const loading = await render(
      gatewayWith(() => new Promise<never>(() => undefined))
    );
    return expect(
      loading.querySelector('[role="status"]')?.textContent
    ).toContain("Loading sector rotation…");
  });

  it("keeps only the answer of the newest request", async () => {
    const pending: {
      resolve: (map: SectorRotationMapOutput) => void;
      reject: (error: Error) => void;
    }[] = [];
    const gateway = gatewayWith(
      () =>
        new Promise((resolve, reject) => {
          pending.push({ reject, resolve });
        })
    );
    const container = await render(gateway);
    await click(button(container, "Daily"));
    await click(button(container, "Weekly"));
    await act$(() => {
      pending[0]?.resolve(mapFixture({ asOf: "2026-01-01" }));
      pending[1]?.reject(new Error("stale failure"));
    });
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    await act$(() => pending[2]?.resolve(mapFixture()));
    expect(container.textContent).toContain("As of 2026-10-30");
    return expect(container.textContent).not.toContain("stale failure");
  });

  it("reloads stored sector rotation and sector breadth when background collector jobs finish", async () => {
    vi.useFakeTimers();
    const mapCalls = vi.fn(async () => mapFixture());
    const breadthCalls = vi.fn(async () => {
      throw new Error("not collected");
    });
    let poll = 0;
    const queuedSr = {
      collector: "sector_rotation" as const,
      createdAt: "2026-12-21T05:00:00.000Z",
      error: null,
      finishedAt: null,
      id: "sr-1",
      requestedBy: "op@vertex.test",
      result: null,
      startedAt: null,
      status: "queued" as const,
      trigger: "operator" as const,
      updatedAt: "2026-12-21T05:00:00.000Z",
    };
    const collectorJobsGateway = {
      enqueue: vi.fn(async () => ({ deduplicated: false, job: queuedSr })),
      latest: vi.fn(async () => {
        poll += 1;
        if (poll === 1) {
          return {
            jobs: { flow: null, sector_breadth: null, sector_rotation: null },
          };
        }
        return {
          jobs: {
            flow: null,
            sector_breadth: {
              ...queuedSr,
              collector: "sector_breadth" as const,
              finishedAt: "2026-12-21T05:00:05.000Z",
              id: "sb-1",
              status: "succeeded" as const,
            },
            sector_rotation: {
              ...queuedSr,
              finishedAt: "2026-12-21T05:00:04.000Z",
              status: "succeeded" as const,
            },
          },
        };
      }),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <SectorRotationWorkspace
          breadthGateway={{ calendar: breadthCalls }}
          collectorJobsGateway={collectorJobsGateway}
          gateway={{
            map: mapCalls,
            universes: async () => [SECTORS_PRESET],
          }}
        />
      );
      await flush();
    });
    const beforeMap = mapCalls.mock.calls.length;
    const beforeBreadth = breadthCalls.mock.calls.length;
    const btn = container.querySelector(
      "[data-collector-enqueue='sector_rotation']"
    ) as HTMLButtonElement;
    await act(async () => {
      btn.click();
      await flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
      await flush();
    });
    expect(mapCalls.mock.calls.length).toBeGreaterThan(beforeMap);
    expect(breadthCalls.mock.calls.length).toBeGreaterThan(beforeBreadth);

    // On a custom universe, sector_rotation completion does not refetch custom tickers
    let customPoll = 0;
    const customMap = vi.fn(async () => mapFixture({ universe: "custom" }));
    const customContainer = document.createElement("div");
    document.body.append(customContainer);
    const customRoot = createRoot(customContainer);
    roots.push(customRoot);
    await act(async () => {
      customRoot.render(
        <SectorRotationWorkspace
          breadthGateway={{ calendar: breadthCalls }}
          collectorJobsGateway={{
            enqueue: vi.fn(async () => ({
              deduplicated: false,
              job: queuedSr,
            })),
            latest: vi.fn(async () => {
              customPoll += 1;
              return {
                jobs: {
                  flow: null,
                  sector_breadth: null,
                  sector_rotation:
                    customPoll === 1
                      ? null
                      : {
                          ...queuedSr,
                          finishedAt: "2026-12-21T05:00:08.000Z",
                          id: "sr-custom",
                          status: "succeeded" as const,
                        },
                },
              };
            }),
          }}
          gateway={{
            map: customMap,
            universes: async () => [SECTORS_PRESET, WATCHLIST],
          }}
          initial={{
            tailLength: 10,
            timeframe: "weekly",
            universeId: "watchlist",
          }}
        />
      );
      await flush();
    });
    const customBefore = customMap.mock.calls.length;
    const customBtn = customContainer.querySelector(
      "[data-collector-enqueue='sector_rotation']"
    ) as HTMLButtonElement;
    await act(async () => {
      customBtn.click();
      await flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
      await flush();
    });
    expect(customMap.mock.calls.length).toBe(customBefore);
  });

  return it("creates the browser gateway when none is supplied", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      })
    );
    try {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      await act(async () => {
        root.render(<SectorRotationWorkspace />);
        for (let index = 0; index < 200; index += 1) await Promise.resolve();
      });
      return expect(container.textContent).toMatch(
        /Loading sector rotation|Sector rotation load failed/u
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
