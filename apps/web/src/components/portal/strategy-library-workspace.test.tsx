// @vitest-environment jsdom
import type {
  StrategyGetOutput,
  StrategyOutput,
  StrategySummaryOutput,
} from "@darkfactory/api";
import { act, type ReactElement } from "react";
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

import type { StrategyLibraryGateway } from "./agent-ops-client.tsx";
import {
  descriptionLinks,
  groupBySection,
  parseParamsJson,
  presetExportText,
  presetValuesFromForm,
} from "./strategy-library-model.ts";
import {
  SEARCH_DEBOUNCE_MS,
  StrategyLibraryWorkspace,
} from "./strategy-library-workspace.tsx";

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
  } else testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
  return;
});
const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  return;
});

const flush = async () => ({
  ...(await (async () => {
    const results = {};
    for (let i = 0; i < 20; i += 1)
      Object.assign(results, await Promise.resolve());
    return results;
  })()),
});
const at = new Date("2026-01-02T03:04:05.000Z");

const mount = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
    return await flush();
  });
  return container;
};

const button = (
  label: string,
  scope: ParentNode = document
): HTMLButtonElement => {
  const found = [...scope.querySelectorAll("button")].find((node) => {
    return (
      node.getAttribute("aria-label") === label ||
      node.textContent?.trim() === label
    );
  });
  if (found === undefined) throw new Error(`Missing button ${label}`);
  return found;
};

const click = async (element: HTMLElement) => {
  return await act(async () => {
    element.click();
    return await flush();
  });
};

const setValue = async (element: HTMLElement, value: string) => {
  if (element.dataset["slot"] === "segmented-pills") {
    const btn = element.querySelector<HTMLButtonElement>(
      `button[data-value="${value}"]`
    );
    if (btn === null) throw new Error(`Missing pill ${value}`);
    return await act(async () => {
      btn.click();
      return await flush();
    });
  }
  return await act(async () => {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    return await flush();
  });
};

const lookback = {
  default: 20,
  max: 250,
  min: 5,
  name: "lookback",
  step: 1,
  title: "Lookback bars",
  type: "integer" as const,
};
const venue = {
  default: "cme",
  name: "venue",
  options: ["cme", "cboe"],
  title: "Venue",
  type: "choice" as const,
};
const stops = {
  default: true,
  name: "use_stops",
  title: "Use stops",
  type: "boolean" as const,
};

const summary = (
  overrides: Partial<StrategySummaryOutput> = {}
): StrategySummaryOutput => ({
  backtestCount: 0,
  createdAt: at,
  description: "Forward filtering only.",
  externalValidation: null,
  favorite: false,
  id: "s-hmm",
  kind: "python",
  latestBacktest: null,
  name: "HMM forward filter",
  params: [],
  presetCount: 0,
  priority: "normal",
  section: null,
  slug: "hmm",
  sourceRef: "services/research/strategies/hmm.py",
  status: "researching",
  tags: ["regime"],
  updatedAt: at,
  vertexStudy: null,
  ...overrides,
});

const rows = (): StrategySummaryOutput[] => [
  summary(),
  summary({
    backtestCount: 1,
    id: "s-jump",
    latestBacktest: {
      cagr: 0.05,
      createdAt: at,
      id: "bt-1",
      maxDrawdown: -0.08,
      sharpe: 1.234,
      totalReturn: 0.1,
    },
    name: "Jump model",
    section: "Regime",
    slug: "jump",
  }),
  summary({
    favorite: true,
    id: "s-wheel",
    name: "Options wheel",
    section: "Options",
    slug: "wheel",
  }),
];

const detailFor = (
  row: StrategySummaryOutput,
  extra: Partial<StrategyGetOutput> = {}
): StrategyGetOutput => ({
  backtests: [],
  presets: [],
  strategy: row,
  ...extra,
});

const toStrategy = (row: StrategySummaryOutput): StrategyOutput => {
  const {
    presetCount: _p,
    backtestCount: _b,
    latestBacktest: _l,
    vertexStudy: _v,
    ...rest
  } = row;
  return rest;
};

const gatewayWith = (
  overrides: Partial<StrategyLibraryGateway> = {}
): StrategyLibraryGateway & {
  [K in keyof StrategyLibraryGateway]: ReturnType<typeof vi.fn>;
} => {
  return {
    create: vi.fn(async (input) =>
      toStrategy(summary({ id: "s-new", kind: input.kind, name: input.name }))
    ),
    get: vi.fn(async (id: string) =>
      detailFor(rows().find((row) => row.id === id) ?? summary({ id }))
    ),
    list: vi.fn(async () => rows()),
    removePreset: vi.fn(async () => undefined),
    savePreset: vi.fn(async (input) => ({
      createdAt: at,
      id: "p-1",
      name: input.name,
      strategyId: input.strategyId,
      updatedAt: at,
      values: input.values,
    })),
    update: vi.fn(async (input) =>
      toStrategy(summary({ favorite: input.favorite ?? false, id: input.id }))
    ),
    ...overrides,
  } as unknown as StrategyLibraryGateway & {
    [K in keyof StrategyLibraryGateway]: ReturnType<typeof vi.fn>;
  };
};

describe("strategy library board", () => {
  it("groups by section with Unsorted last and shows derived latest-backtest stats", async () => {
    const container = await mount(
      <StrategyLibraryWorkspace
        gateway={gatewayWith()}
        initialStrategyId={null}
      />
    );
    expect(
      [...container.querySelectorAll("[data-section]")].map((node) =>
        node.getAttribute("data-section")
      )
    ).toEqual(["Options", "Regime", "Unsorted"]);
    const jump = container.querySelector('[data-strategy-row="s-jump"]')!;
    expect(jump.querySelector('[data-col="sharpe"]')?.textContent).toBe("1.23");
    expect(jump.querySelector('[data-col="return"]')?.textContent).toBe(
      "10.00%"
    );
    expect(
      container.querySelector('[data-strategy-row="s-hmm"] [data-col="sharpe"]')
        ?.textContent
    ).toBe("—");
    expect(
      container.querySelector('[data-strategy-row="s-hmm"]')?.textContent
    ).not.toContain("Not reported");
    return expect(
      container
        .querySelector('[data-strategy-row="s-wheel"] [data-favorite]')
        ?.getAttribute("aria-pressed")
    ).toBe("true");
  });

  it("sends status, favorites, sort and debounced search filters to the API", async () => {
    vi.useFakeTimers();
    try {
      const gateway = gatewayWith();
      const container = await mount(
        <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
      );
      expect(gateway.list).toHaveBeenLastCalledWith({ sort: "updated" });
      await setValue(
        container.querySelector<HTMLSelectElement>(
          '[aria-label="Status filter"]'
        )!,
        "researching"
      );
      await click(button("Favorites only"));
      await setValue(
        container.querySelector<HTMLSelectElement>(
          '[aria-label="Sort strategies"]'
        )!,
        "sharpe"
      );
      expect(gateway.list).toHaveBeenLastCalledWith({
        favorite: true,
        sort: "sharpe",
        status: "researching",
      });
      const source = container.querySelector<HTMLElement>(
        '[aria-label="Source filter"]'
      )!;
      expect(
        [...source.querySelectorAll("button")].map((b) => b.textContent)
      ).toContain("QuantJourney");
      await setValue(source, "quantjourney");
      expect(gateway.list).toHaveBeenLastCalledWith({
        favorite: true,
        sort: "sharpe",
        status: "researching",
        tag: "quantjourney",
      });
      await setValue(source, "");
      await setValue(
        container.querySelector<HTMLInputElement>(
          '[aria-label="Search strategies"]'
        )!,
        " jump "
      );
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
        return await flush();
      });
      expect(gateway.list).toHaveBeenLastCalledWith({
        favorite: true,
        search: "jump",
        sort: "sharpe",
        status: "researching",
      });
      expect(button("Favorites only").getAttribute("aria-pressed")).toBe(
        "true"
      );
      // The pressed state changes colour only; a weight change shifts layout.
      return expect(button("Favorites only").className).not.toMatch(
        /font-(medium|semibold|bold)/
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("toggles a favorite through update and switches to the card view", async () => {
    const gateway = gatewayWith();
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    await click(
      button(
        "Favorite HMM forward filter",
        container.querySelector('[data-strategy-row="s-hmm"]')!
      )
    );
    expect(gateway.update).toHaveBeenCalledWith({
      favorite: true,
      id: "s-hmm",
    });
    expect(container.textContent).toContain("Favorited HMM forward filter.");
    await click(button("Cards"));
    expect(container.querySelectorAll("[data-strategy-card]")).toHaveLength(3);
    return expect(container.querySelector("[data-strategy-row]")).toBeNull();
  });

  it("shows the Vertex result before the external claim in rows and cards", async () => {
    const external = {
      claimedMethod: "10,500 strategies ranked by total net R.",
      claimedMetrics: [{ label: "Rank", value: "1 of 10,500" }],
      publishedOn: "2026-09-24",
      sourceAuthor: "Lil Fish, YouTube",
      sourceTitle: "I Backtested 10,000 Strategies",
      sourceUrl: "https://youtu.be/XLMG6-SATRk",
    };
    const studied = summary({
      externalValidation: external,
      id: "s-study",
      name: "Volume spike breakout",
      slug: "volume-spike-breakout",
      tags: ["backtest-study", "externally-pre-validated"],
      vertexStudy: { kind: "strategy-backtest", verdict: "no-edge" },
    });
    const tagged = summary({
      externalValidation: external,
      id: "s-failed",
      name: "Tagged failed",
      slug: "tagged-failed",
      tags: ["failed"],
    });
    const pending = summary({
      id: "s-pending",
      name: "Pending study",
      slug: "pending-study",
      tags: ["quantconnect-idea"],
    });
    const gateway = gatewayWith({
      list: vi.fn(async () => [studied, tagged, pending, ...rows()]),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    const badges = (selector: string) =>
      [...container.querySelectorAll(`${selector} [data-strategy-badge]`)].map(
        (badge) => badge.textContent
      );
    expect(badges('[data-strategy-row="s-study"]')).toEqual([
      "Vertex study: No edge (Vertex research result, not a trading signal)",
      "Externally pre-validated (source claim, not validated by Vertex)",
    ]);
    expect(badges('[data-strategy-row="s-failed"]')).toEqual([
      "Tested, failed (Vertex result from the failed tag)",
      "Externally pre-validated (source claim, not validated by Vertex)",
    ]);
    expect(badges('[data-strategy-row="s-pending"]')).toEqual([
      "Vertex study: see Backtests tab (Vertex study result on the Backtests tab)",
    ]);
    expect(badges('[data-strategy-row="s-hmm"]')).toEqual([]);
    const result = container.querySelector(
      '[data-strategy-row="s-study"] [data-strategy-vertex-result]'
    );
    expect(result?.getAttribute("data-strategy-vertex-result")).toBe("no-edge");
    expect(result?.getAttribute("data-strategy-vertex-result-source")).toBe(
      "study"
    );
    expect(result?.hasAttribute("data-strategy-external-validation")).toBe(
      false
    );
    expect(result?.getAttribute("title")).toContain(
      "it gives no trading authority"
    );
    expect(
      container.querySelectorAll("[data-strategy-external-validation]")
    ).toHaveLength(2);
    await click(button("Cards"));
    expect(badges('[data-strategy-card="s-study"]')).toEqual([
      "Vertex study: No edge (Vertex research result, not a trading signal)",
      "Externally pre-validated (source claim, not validated by Vertex)",
    ]);
    expect(badges('[data-strategy-card="s-failed"]')[0]).toBe(
      "Tested, failed (Vertex result from the failed tag)"
    );
  });

  it("shows the High priority and Externally pre-validated badges in rows and cards, and none otherwise", async () => {
    const claimed = summary({
      externalValidation: {
        claimedMethod: "10,500 strategies ranked by total net R.",
        claimedMetrics: [{ label: "Rank", value: "1 of 10,500" }],
        publishedOn: "2026-09-24",
        sourceAuthor: "Lil Fish, YouTube",
        sourceTitle: "I Backtested 10,000 Strategies",
        sourceUrl: "https://youtu.be/XLMG6-SATRk",
      },
      id: "s-spike",
      name: "Volume spike breakout",
      priority: "high",
      section: "Reel ideas",
      slug: "volume-spike-breakout",
      tags: ["research-only", "externally-pre-validated"],
    });
    const urgent = summary({
      id: "s-urgent",
      name: "Urgent",
      priority: "high",
    });
    const gateway = gatewayWith({
      list: vi.fn(async () => [claimed, urgent, ...rows()]),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    const badges = (selector: string) =>
      [...container.querySelectorAll(`${selector} [data-strategy-badge]`)].map(
        (badge) => badge.textContent
      );
    expect(badges('[data-strategy-row="s-spike"]')).toEqual([
      "High priority",
      "Externally pre-validated (source claim, not validated by Vertex)",
    ]);
    // Plain text, no pill: priority beside the name, the external claim in its own column.
    const spike = container.querySelector('[data-strategy-row="s-spike"]');
    const cellText = (id: string, column: string) =>
      container.querySelector(
        `[data-strategy-row="${id}"] [data-col="${column}"]`
      )?.textContent;
    expect(
      spike
        ?.querySelector('th[scope="row"]')
        ?.querySelectorAll('[data-strategy-priority="high"]')
    ).toHaveLength(1);
    expect(cellText("s-spike", "external-claim")).toBe(
      "Externally pre-validated (source claim, not validated by Vertex)"
    );
    expect(cellText("s-spike", "vertex-result")).toBe("—");
    expect(spike?.querySelector('[data-slot="badge"]')).toBeNull();
    // The list has no tag column; the detail Overview tab shows the tags.
    const headers = [...container.querySelectorAll('th[scope="col"]')].map(
      (header) => header.textContent
    );
    expect(headers).toContain("Vertex result");
    expect(headers).toContain("External claim");
    expect(headers).not.toContain("Tags");
    expect(spike?.textContent).not.toContain("research-only");
    expect(cellText("s-hmm", "vertex-result")).toBe("—");
    expect(cellText("s-hmm", "external-claim")).toBe("—");
    expect(badges('[data-strategy-row="s-urgent"]')).toEqual(["High priority"]);
    expect(badges('[data-strategy-row="s-hmm"]')).toEqual([]);
    expect(
      container.querySelector(
        '[data-strategy-row="s-hmm"] [data-strategy-badges]'
      )
    ).toBeNull();
    expect(container.querySelectorAll("[data-strategy-badge]")).toHaveLength(3);
    expect(
      container.querySelectorAll('[data-strategy-priority="high"]')
    ).toHaveLength(2);
    expect(
      container.querySelector(
        '[data-strategy-row="s-spike"] [data-strategy-external-validation]'
      )?.textContent
    ).toBe("Externally pre-validated (source claim, not validated by Vertex)");
    expect(
      container.querySelectorAll("[data-strategy-external-validation]")
    ).toHaveLength(1);
    await click(button("Cards"));
    expect(badges('[data-strategy-card="s-spike"]')).toEqual([
      "High priority",
      "Externally pre-validated (source claim, not validated by Vertex)",
    ]);
    expect(badges('[data-strategy-card="s-urgent"]')).toEqual([
      "High priority",
    ]);
    expect(badges('[data-strategy-card="s-jump"]')).toEqual([]);
    expect(
      container.querySelector(
        '[data-strategy-card="s-jump"] [data-strategy-badges]'
      )
    ).toBeNull();
    const spikeCard = container.querySelector('[data-strategy-card="s-spike"]');
    expect(spikeCard?.querySelector('[data-slot="badge"]')).toBeNull();
    expect(spikeCard?.textContent).not.toContain("research-only");
    expect(
      container.querySelectorAll(
        '[data-strategy-card="s-spike"] [data-strategy-priority="high"], [data-strategy-card="s-spike"] [data-strategy-external-validation]'
      )
    ).toHaveLength(2);
    expect(
      container.querySelector(
        '[data-strategy-card="s-spike"] [data-strategy-external-validation] .sr-only'
      )?.textContent
    ).toBe(" (source claim, not validated by Vertex)");
    // The board lists; it offers no arm, order or deploy control for the row.
    const card = container.querySelector('[data-strategy-card="s-spike"]')!;
    return expect(
      [...card.querySelectorAll("button, a")].map(
        (control) => control.getAttribute("aria-label") ?? control.textContent
      )
    ).toEqual(["Volume spike breakout", "Favorite Volume spike breakout"]);
  });

  it("explains a storage error with the migrations to apply", async () => {
    const gateway = gatewayWith({
      list: vi.fn(async () => Promise.reject({ code: "STORAGE_ERROR" })),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    return expect(container.textContent).toContain(
      "Strategy library storage unavailable (503): its tables or columns are missing, or a stored value is invalid. Apply the pending strategy-library migrations (0019, 0065)."
    );
  });

  it("shows the cause the server names for a storage error", async () => {
    const notConfigured =
      "Strategy library storage is not configured on this server; nothing was saved. Set the database connection, then retry.";
    const gateway = gatewayWith({
      list: vi.fn(async () =>
        Promise.reject({ code: "STORAGE_ERROR", message: notConfigured })
      ),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    return expect(container.textContent).toContain(notConfigured);
  });

  it("links the source dashboard and code named in a description", async () => {
    const linked = summary({
      description:
        "Re-run in Vertex. Dashboard: https://backtester.quantjourney.cloud/strategies/w01. GitHub: https://github.com/QuantJourneyOrg/quantjourney-bt/blob/main/strategies/w01.py",
      id: "s-qj",
      name: "QuantJourney W01",
    });
    const gateway = gatewayWith({
      get: vi.fn(async () => detailFor(linked)),
      list: vi.fn(async () => [linked]),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    await click(button("Cards"));
    const card = container.querySelector('[data-strategy-card="s-qj"]')!;
    const links = [...card.querySelectorAll("[data-strategy-links] a")];
    expect(links.map((link) => link.textContent)).toEqual([
      "backtester.quantjourney.cloud",
      "github.com",
    ]);
    expect(links[0]?.getAttribute("href")).toBe(
      "https://backtester.quantjourney.cloud/strategies/w01"
    );
    expect(links[1]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[1]?.getAttribute("target")).toBe("_blank");
    await click(
      card.querySelector<HTMLAnchorElement>('a[href="/library?id=s-qj"]')!
    );
    return expect(
      container.querySelectorAll(
        '[data-strategy-detail="s-qj"] [data-strategy-links] a'
      )
    ).toHaveLength(2);
  });

  it("creates a strategy and opens it", async () => {
    const gateway = gatewayWith();
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    await click(button("Open Detail"));
    expect(gateway.get).toHaveBeenCalled();
    await click(button("Cards"));
    await click(button("Rows"));
    const empty = await mount(
      <StrategyLibraryWorkspace
        gateway={gatewayWith({ list: vi.fn(async () => []) })}
        initialStrategyId={null}
      />
    );
    expect(empty.textContent).toContain("No strategies match.");
    await click(button("+ New Strategy"));
    await click(
      container.querySelector(
        'button[aria-label="Close New strategy"]'
      ) as HTMLElement
    );
    await click(button("+ New Strategy"));
    await click(button("Create strategy"));
    expect(container.textContent).toContain("Name is required.");
    expect(gateway.create).not.toHaveBeenCalled();
    await setValue(
      container.querySelector<HTMLInputElement>(
        '[aria-label="Strategy name"]'
      )!,
      "Mean reversion"
    );
    await setValue(
      container.querySelector<HTMLSelectElement>(
        '[aria-label="Strategy kind"]'
      )!,
      "native"
    );
    await setValue(
      container.querySelector<HTMLInputElement>(
        '[aria-label="Strategy section"]'
      )!,
      "Equities"
    );
    await click(button("Create strategy"));
    expect(gateway.create).toHaveBeenCalledWith({
      description: "",
      kind: "native",
      name: "Mean reversion",
      section: "Equities",
    });
    expect(gateway.get).toHaveBeenCalledWith("s-new");
    expect(
      container.querySelector('[data-strategy-detail="s-new"]')
    ).not.toBeNull();
    return expect(window.location.search).toBe("?id=s-new");
  });

  return it("shows operator denial", async () => {
    const gateway = gatewayWith({
      list: vi.fn(async () => {
        throw Object.assign(new Error("x"), { code: "FORBIDDEN" });
      }),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} initialStrategyId={null} />
    );
    return expect(
      container.querySelector('[data-operator-access="required"]')
    ).not.toBeNull();
  });
});

describe("strategy detail", () => {
  it("names the missing latest backtest instead of a dash", async () => {
    const row = rows()[0]!;
    window.history.replaceState(
      null,
      "",
      `/library?id=${row.id}&tab=backtests`
    );
    const gateway = gatewayWith({
      get: vi.fn(async () => detailFor(row)),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} />
    );
    expect(
      container.querySelector("[data-latest-summary]")?.textContent
    ).toContain("No linked backtest with an equity report");
  });

  it("opens from ?id=&tab=, supports arrow-key tabs and saves the overview", async () => {
    window.history.replaceState(null, "", "/library?id=s-jump&tab=backtests");
    const backtest = {
      createdAt: at,
      dataSource: "fixture",
      foldCount: 0,
      id: "bt-1",
      instruments: "SPY",
      isSplit: null,
      maxDrawdown: -0.08,
      metrics: { sharpe: 0.7 },
      notes: null,
      paperId: null,
      periodEnd: "2020-12-31",
      periodStart: "2020-01-01",
      pointCount: 10,
      strategy: "jump v1",
      strategyId: "s-jump",
      taskId: "task-1",
      taskTitle: "Backtest jump",
      tradeCount: 3,
    };
    const gateway = gatewayWith({
      get: vi.fn(async () => detailFor(rows()[1]!, { backtests: [backtest] })),
    });
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} />
    );
    const section = container.querySelector('[data-strategy-detail="s-jump"]')!;
    expect(
      section.querySelector('[role="tab"][aria-selected="true"]')?.textContent
    ).toBe("Backtests");
    const link = section.querySelector<HTMLAnchorElement>(
      '[data-linked-backtest="bt-1"] a'
    )!;
    expect(link.getAttribute("href")).toBe("/backtests?id=bt-1");
    const rerun = section.querySelector<HTMLAnchorElement>(
      '[data-strategy-rerun="s-jump"]'
    );
    expect(rerun?.textContent).toBe("Re-run on Core 7 futures");
    expect(rerun?.getAttribute("href")).toBe(
      "/backtest-runs?strategy=s-jump&universe=core7-futures"
    );
    expect(
      section.querySelector("[data-latest-summary]")?.textContent
    ).toContain("Sharpe 1.23");

    const tablist = section.querySelector<HTMLElement>('[role="tablist"]')!;
    await act(async () => {
      tablist.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Home" })
      );
      return await flush();
    });
    expect(
      section.querySelector('[role="tab"][aria-selected="true"]')?.textContent
    ).toBe("Overview");
    expect(document.activeElement?.id).toBe("strategy-tab-overview");
    expect(window.location.search).toBe("?id=s-jump");
    await act(async () => {
      tablist.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" })
      );
      return await flush();
    });
    expect(window.location.search).toBe("?id=s-jump&tab=backtests");
    await act(async () => {
      tablist.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
      );
      return await flush();
    });

    const form = section.querySelector<HTMLFormElement>(
      "[data-strategy-overview-form]"
    )!;
    await setValue(
      form.querySelector<HTMLSelectElement>('[aria-label="Status"]')!,
      "backtested"
    );
    const inputs = form.querySelectorAll<HTMLInputElement>("input");
    await setValue(inputs[2]!, " regime, hmm ,, ");
    await click(button("Save overview", section));
    expect(gateway.update).toHaveBeenCalledWith({
      description: "Forward filtering only.",
      id: "s-jump",
      name: "Jump model",
      section: "Regime",
      sourceRef: "services/research/strategies/hmm.py",
      status: "backtested",
      tags: ["regime", "hmm"],
    });
    return expect(section.textContent).toContain("Saved.");
  });

  it("edits the params schema as JSON and shows server validation errors", async () => {
    const failure = Object.assign(new Error("x"), {
      code: "VALIDATION_ERROR",
      message: "params[0].default must be at most 250",
    });
    const gateway = gatewayWith({
      get: vi.fn(async () => detailFor(summary({ params: [lookback] }))),
      update: vi
        .fn()
        .mockRejectedValueOnce(failure)
        .mockResolvedValue(toStrategy(summary({ params: [lookback] }))),
    });
    window.history.replaceState(null, "", "/library?id=s-hmm&tab=parameters");
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} />
    );
    expect(
      container.querySelector('[data-param="lookback"]')?.textContent
    ).toContain("Lookback bars");
    const editor = container.querySelector<HTMLTextAreaElement>(
      '[aria-label="Params schema JSON"]'
    )!;
    expect(JSON.parse(editor.value)).toEqual([lookback]);
    await setValue(editor, "{not json");
    await click(button("Save schema"));
    expect(container.textContent).toContain("Invalid JSON");
    expect(gateway.update).not.toHaveBeenCalled();
    await setValue(editor, JSON.stringify([{ ...lookback, default: 999 }]));
    await click(button("Save schema"));
    expect(gateway.update).toHaveBeenCalledWith({
      id: "s-hmm",
      params: [{ ...lookback, default: 999 }],
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Rejected: params[0].default must be at most 250"
    );
    await click(button("Save schema"));
    return expect(container.textContent).toContain("Schema saved.");
  });

  return it("saves a preset from typed inputs, copies it as text and deletes it", async () => {
    const preset = {
      createdAt: at,
      id: "p-1",
      name: "fast",
      strategyId: "s-hmm",
      updatedAt: at,
      values: { lookback: 10, use_stops: false, venue: "cboe" },
    };
    const gateway = gatewayWith({
      get: vi.fn(async () =>
        detailFor(summary({ params: [lookback, venue, stops] }), {
          presets: [preset],
        })
      ),
    });
    window.history.replaceState(null, "", "/library?id=s-hmm&tab=parameters");
    const container = await mount(
      <StrategyLibraryWorkspace gateway={gateway} />
    );
    const form =
      container.querySelector<HTMLFormElement>("[data-preset-form]")!;
    const number = form.querySelector<HTMLInputElement>(
      "#preset-param-lookback"
    )!;
    expect(number.type).toBe("number");
    expect(number.min).toBe("5");
    expect(number.max).toBe("250");
    expect(
      form.querySelector<HTMLSelectElement>("#preset-param-venue")!.value
    ).toBe("cme");
    expect(
      form.querySelector<HTMLInputElement>("#preset-param-use_stops")!.checked
    ).toBe(true);
    await click(button("Save preset", form));
    expect(container.textContent).toContain("Preset name is required.");
    await setValue(
      form.querySelector<HTMLInputElement>("input:not([id])")!,
      "slow"
    );
    await setValue(number, "60");
    await setValue(
      form.querySelector<HTMLSelectElement>("#preset-param-venue")!,
      "cboe"
    );
    await click(
      form.querySelector<HTMLInputElement>("#preset-param-use_stops")!
    );
    await click(button("Save preset", form));
    expect(gateway.savePreset).toHaveBeenCalledWith({
      name: "slow",
      strategyId: "s-hmm",
      values: { lookback: 60, use_stops: false, venue: "cboe" },
    });
    expect(container.textContent).toContain("Saved preset slow.");

    await click(button("Copy fast"));
    expect(
      container.querySelector('[data-preset-export="fast"]')?.textContent
    ).toBe("# hmm preset fast\nlookback=10\nvenue=cboe\nuse_stops=false");
    await click(button("Load fast"));
    expect(number.value).toBe("10");
    await click(button("Delete fast"));
    expect(gateway.removePreset).toHaveBeenCalledWith("s-hmm", "p-1");
    return expect(container.textContent).toContain("Deleted preset fast.");
  });
});

describe("strategy library helpers", () =>
  it("groups sections, parses schema JSON and converts preset form values", () => {
    expect(groupBySection(rows()).map((group) => group.label)).toEqual([
      "Options",
      "Regime",
      "Unsorted",
    ]);
    // A section with a high-priority strategy comes first, also the unsorted one.
    expect(
      groupBySection(
        rows().map((row) =>
          row.id === "s-jump" ? { ...row, priority: "high" as const } : row
        )
      ).map((group) => group.label)
    ).toEqual(["Regime", "Options", "Unsorted"]);
    expect(
      groupBySection(
        rows().map((row) =>
          row.section === null ? { ...row, priority: "high" as const } : row
        )
      ).map((group) => group.label)
    ).toEqual(["Unsorted", "Options", "Regime"]);
    expect(descriptionLinks(null)).toEqual([]);
    expect(
      descriptionLinks(
        "See https://a.test/x, https://a.test/x; http://b.test and https://[bad."
      )
    ).toEqual([{ label: "a.test", url: "https://a.test/x" }]);
    expect(parseParamsJson("")).toEqual([]);
    expect(parseParamsJson("{}")).toBe("Params schema must be a JSON array.");
    expect(
      presetValuesFromForm([lookback, stops], {
        lookback: "12",
        use_stops: false,
      })
    ).toEqual({ lookback: 12, use_stops: false });
    expect(presetValuesFromForm([lookback], { lookback: "1.5" })).toBe(
      "Lookback bars must be a whole number."
    );
    expect(presetValuesFromForm([lookback], { lookback: " " })).toBe(
      "Lookback bars is required."
    );
    return expect(
      presetExportText(
        "x",
        {
          createdAt: at,
          id: "p",
          name: "n",
          strategyId: "s",
          updatedAt: at,
          values: { lookback: 2, z: 1 },
        },
        [lookback]
      )
    ).toBe("# x preset n\nlookback=2\nz=1");
  }));
