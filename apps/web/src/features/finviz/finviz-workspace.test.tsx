// @vitest-environment jsdom
import type { FinvizListOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createFakeFinvizGateway } from "../stock-detail/fake-gateways.ts";
import type { FinvizGateway } from "./finviz-client.ts";
import type { FinvizView } from "./finviz-views.ts";
import { FinvizWorkspace } from "./finviz-workspace.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  window.history.replaceState(null, "", "/finviz");
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const mount = async (initial: FinvizView, gateway?: FinvizGateway) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(<FinvizWorkspace gateway={gateway} initial={initial} />)
  );
  return container;
};

const spied = () => {
  const fake = createFakeFinvizGateway();
  return {
    industries: vi.fn(fake.industries),
    list: vi.fn(fake.list),
    stock: vi.fn(fake.stock),
  };
};

const press = async (container: HTMLElement, name: string) => {
  const button = [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name
  );
  if (button === undefined) throw new Error(`No button ${name}`);
  await act(async () => button.click());
};

const headers = (container: HTMLElement): string[] =>
  [...container.querySelectorAll("thead th")].map(
    ({ textContent }) => textContent ?? ""
  );

const listOf = async (
  change: Partial<FinvizListOutput["detail"]>
): Promise<FinvizGateway> => {
  const fake = createFakeFinvizGateway();
  const output = await fake.list({ list: "upgrades" });
  return {
    ...fake,
    list: async () => ({
      ...output,
      detail: { ...output.detail, ...change },
    }),
  };
};

describe("FinvizWorkspace", () => {
  it("shows a list with its source, its total and the analyst actions", async () => {
    const container = await mount("upgrades", spied());
    expect(
      container.querySelector("[data-finviz-source]")?.textContent
    ).toContain("Source: Made-up Finviz data");
    expect(
      container.querySelector("[data-finviz-source] a")?.getAttribute("href")
    ).toBe("https://finviz.com/screener/stocks?v=340&s=n_upgrades");
    const list = container.querySelector('[data-finviz-list="upgrades"]');
    expect(list?.textContent).toContain("The first 5 of 48 names");
    expect(list?.textContent).toContain(
      "11/03/2026 · Example Bank · Upgrade · Hold → Buy"
    );
    expect(list?.querySelector("tbody a")?.getAttribute("href")).toBe(
      "/stock/ACME"
    );
    expect(headers(container)).toEqual([
      "Ticker",
      "Company",
      "Analyst action",
      "Industry",
      "Country",
      "Market cap",
      "Price",
      "Change",
      "Volume",
      "Volume / average",
    ]);
    expect(list?.textContent).toContain("5.00");
  });

  it("reads one page per view and keeps the view in the address", async () => {
    const gateway = spied();
    const container = await mount("upgrades", gateway);
    await press(container, "Unusual volume");
    expect(window.location.search).toBe("?view=unusual_volume");
    expect(headers(container)).not.toContain("Analyst action");
    await press(container, "Chart patterns");
    expect(window.location.search).toBe("?view=channel_up");
    expect(gateway.list.mock.calls).toEqual([
      [{ list: "upgrades" }],
      [{ list: "unusual_volume" }],
      [{ list: "channel_up" }],
    ]);
    expect(gateway.industries).not.toHaveBeenCalled();
    await press(container, "Upgrades");
    expect(window.location.search).toBe("");
  });

  it("ignores a late answer of a view that was left", async () => {
    const fake = createFakeFinvizGateway();
    const late = await fake.list({ list: "upgrades" });
    // Promise.withResolvers is outside the ES2023 lib of this package.
    let resolveLate: (output: FinvizListOutput) => void = () => undefined;
    const container = await mount("upgrades", {
      ...fake,
      list: ({ list }) =>
        list === "upgrades"
          ? new Promise((resolve) => {
              resolveLate = resolve;
            })
          : fake.list({ list }),
    });
    expect(container.textContent).toContain("Loading Finviz list Upgrades…");
    await press(container, "Downgrades");
    await act(async () => resolveLate(late));
    expect(
      container.querySelector('[data-finviz-list="downgrades"]')
    ).not.toBeNull();
    expect(container.querySelector('[data-finviz-list="upgrades"]')).toBeNull();
  });

  it("asks no more for a busy view that was left", async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeFinvizGateway();
      const list = vi.fn<FinvizGateway["list"]>(async () => {
        throw Object.assign(new Error("Another read"), { code: "BUSY" });
      });
      const container = await mount("upgrades", { ...fake, list });
      expect(list).toHaveBeenCalledTimes(1);
      await press(container, "Industry valuation");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(list).toHaveBeenCalledTimes(1);
      expect(
        container.querySelector("[data-finviz-industries]")
      ).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("selects a chart pattern, which has no price", async () => {
    const gateway = spied();
    const container = await mount("channel_up", gateway);
    expect(container.textContent).toContain(
      "Finviz gives no price on this page."
    );
    expect(headers(container)).toEqual([
      "Ticker",
      "Company",
      "Industry",
      "Country",
      "Market cap",
    ]);
    const select = container.querySelector("select");
    expect(select?.options).toHaveLength(17);
    await act(async () => {
      if (select === null) throw new Error("No pattern control");
      select.value = "double_top";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(gateway.list).toHaveBeenLastCalledWith({ list: "double_top" });
    expect(window.location.search).toBe("?view=double_top");
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe(
      "Chart patterns"
    );
  });

  it("sorts a list by ticker and by the firm of its analyst action", async () => {
    const { detail } = await createFakeFinvizGateway().list({
      list: "upgrades",
    });
    const firms = ["Beta Bank", "Alpha Bank"];
    const rows = detail.rows.slice(0, 2).map((row, index) => ({
      ...row,
      analystActions: row.analystActions.map((action) => ({
        ...action,
        firm: firms[index] ?? "",
      })),
    }));
    const container = await mount("upgrades", await listOf({ rows, total: 2 }));
    const tickers = () =>
      [...container.querySelectorAll("tbody th")].map(
        ({ textContent }) => textContent
      );
    await press(container, "Analyst action");
    expect(tickers()).toEqual(["BETA", "ACME"]);
    await press(container, "Ticker");
    expect(tickers()).toEqual(["ACME", "BETA"]);
  });

  it("sorts the industries without a new read", async () => {
    const gateway = spied();
    const container = await mount("industries", gateway);
    expect(container.querySelector("select")).toBeNull();
    const first = () =>
      [...container.querySelectorAll("tbody tr")].map(
        (row) => row.querySelector("th")?.textContent
      );
    expect(first()).toEqual([
      "Example Airlines",
      "Example Banks",
      "Example Software",
    ]);
    await press(container, "P/E");
    await press(container, "P/E");
    // No P/E stays last.
    expect(first()).toEqual([
      "Example Banks",
      "Example Airlines",
      "Example Software",
    ]);
    expect(container.textContent).toContain("None");
    expect(gateway.industries).toHaveBeenCalledTimes(1);
  });

  it("says when a list is empty, complete, or without an analyst action", async () => {
    const empty = await mount("upgrades", await listOf({ rows: [], total: 0 }));
    expect(empty.querySelector("[data-empty]")?.textContent).toBe(
      "This Finviz list has no names now."
    );
    const { detail } = await createFakeFinvizGateway().list({
      list: "upgrades",
    });
    const [row] = detail.rows;
    if (row === undefined) throw new Error("The fake list has rows");
    const one = await mount(
      "upgrades",
      await listOf({ rows: [{ ...row, analystActions: [] }], total: 1 })
    );
    expect(
      one.querySelector('[data-finviz-list="upgrades"]')?.textContent
    ).toContain("1 name. Prices");
    expect(one.textContent).toContain("Not on the Finviz page");
  });

  it("shows the reason when Finviz cannot be read", async () => {
    const refused = Object.assign(new Error("Finviz refused"), {
      code: "UNAVAILABLE",
    });
    const container = await mount("industries", {
      ...createFakeFinvizGateway(),
      industries: async () => {
        throw refused;
      },
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Industry valuation unavailable. UNAVAILABLE: Finviz refused"
    );
  });

  it("uses the browser gateway by default", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ json: {} }, { status: 503 }));
    await mount("new_highs");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [input] = fetchSpy.mock.calls[0] ?? [];
    if (!(input instanceof Request)) throw new Error("No request was sent");
    expect(input.url).toContain("finviz/list");
    expect(await input.clone().text()).toContain('"new_highs"');
  });
});
