// @vitest-environment jsdom
import type {
  ValuationScanListInput,
  ValuationScanListOutput,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  LAB_VALUATION_SCAN,
  labValuationScanGateway,
} from "../../lab/fixtures/lenses.ts";
import type { ValuationScanGateway } from "./valuation-scan-client.ts";

vi.mock("./valuation-scan-client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./valuation-scan-client.ts")>()),
  createBrowserValuationScanGateway: () => labValuationScanGateway,
}));

import { ValuationScanSection } from "./valuation-scan-section.tsx";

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
  for (let index = 0; index < 5; index += 1) await act(tick);
};

const mount = async (gateway?: ValuationScanGateway) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      gateway === undefined ? (
        <ValuationScanSection />
      ) : (
        <ValuationScanSection gateway={gateway} />
      )
    )
  );
  await settle();
  return { container, root };
};

const fakeGateway = (
  answer: (
    input: ValuationScanListInput
  ) => Promise<ValuationScanListOutput> = async () => LAB_VALUATION_SCAN
) => {
  const list = vi.fn(answer);
  return { gateway: { list } satisfies ValuationScanGateway, list };
};

const bodyRows = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLTableRowElement>("tbody tr"),
];

const symbols = (container: HTMLElement) =>
  bodyRows(container).map(
    (row) => row.querySelector("th a")?.textContent ?? ""
  );

const radio = (container: HTMLElement, group: string, value: string) =>
  container.querySelector<HTMLButtonElement>(
    `[aria-label="${group}"] [data-value="${value}"]`
  );

const checkbox = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("label")]
    .find((element) => element.textContent?.includes(label))
    ?.querySelector("input");

const click = async (element: HTMLElement | null | undefined) => {
  await act(async () => element?.click());
  await settle();
};

const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === text
  );

describe("whole-market valuation scan section", () => {
  it("shows the run, the rows and flags insider buying", async () => {
    const { gateway, list } = fakeGateway();
    const { container } = await mount(gateway);
    expect(list).toHaveBeenCalledWith({
      insider: "any",
      limit: 500,
      list: "fullAndWide",
      priceToSalesUnder: "2",
      smallCapOnly: false,
    });
    expect(container.querySelector("h2")?.textContent).toBe("Whole market");
    expect(container.querySelector("caption")?.textContent).toBe(
      "Whole market scan"
    );
    expect(symbols(container)).toEqual(["SIF", "WGO", "GIII"]);
    expect(container.textContent).toContain(
      "Scan of 2026-12-14: 2 full, 1 wide, 4100 outside, 900 missing data"
    );
    expect(container.textContent).toContain("3 stocks match the filters.");
    expect(container.textContent).toContain(
      "Insider buying: open-market purchases (SEC Form 4, code P) in the last 30 days."
    );
    expect(container.textContent).toContain("Data: Demo scan (fake data).");
    expect(container.textContent).toContain("Research only");

    const [sif, wgo, giii] = bodyRows(container);
    expect(sif?.dataset["insider"]).toBe("buying");
    expect(sif?.textContent).toContain("Insider buying");
    expect(sif?.textContent).toContain("Cluster");
    expect(sif?.textContent).toContain("3 buyers, $412K, last 2026-12-12");
    expect(sif?.textContent).toContain("Full screen");
    expect(sif?.textContent).toContain("TTM to 2026-09-30, balance 2026-09-30");
    expect(sif?.textContent).toContain(
      "Demo sector (fake) · Demo industry (fake)"
    );
    expect(wgo?.dataset["insider"]).toBeUndefined();
    expect(wgo?.textContent).toContain("None in window");
    expect(wgo?.textContent).toContain("(under $5B)");
    expect(giii?.textContent).not.toContain("Cluster");
    expect(giii?.textContent).toContain("1 buyer, at least $95K");
    expect(giii?.textContent).toContain("Wide net");
    // GIII fails only P/B < 5 (8.30): that cell is marked.
    const failed = [
      ...(giii?.querySelectorAll<HTMLElement>(".text-destructive") ?? []),
    ].map((cell) => cell.title);
    expect(failed).toEqual(["P/B < 5: fail"]);
  });

  it("refetches on each filter change with the chosen filters", async () => {
    const { gateway, list } = fakeGateway();
    const { container } = await mount(gateway);
    await click(checkbox(container, "P/S under 1"));
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ priceToSalesUnder: "1" })
    );
    await click(radio(container, "Insider buying filter", "buying"));
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ insider: "buying", priceToSalesUnder: "1" })
    );
    await click(radio(container, "List", "full"));
    await click(checkbox(container, "Under $5B only"));
    expect(list).toHaveBeenLastCalledWith({
      insider: "buying",
      limit: 500,
      list: "full",
      priceToSalesUnder: "1",
      smallCapOnly: true,
    });
    await click(checkbox(container, "P/S under 1"));
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ priceToSalesUnder: "2" })
    );
    expect(list).toHaveBeenCalledTimes(6);
    expect(radio(container, "List", "full")?.getAttribute("aria-checked")).toBe(
      "true"
    );
  });

  it("drops an answer for older filters and keeps the table while loading", async () => {
    const pending: Deferred<ValuationScanListOutput>[] = [];
    const { gateway } = fakeGateway(() => {
      const handle = deferred<ValuationScanListOutput>();
      pending.push(handle);
      return handle.promise;
    });
    const { container } = await mount(gateway);
    expect(container.textContent).toContain("Loading the whole-market scan…");
    pending[0]?.resolve(LAB_VALUATION_SCAN);
    await settle();
    expect(symbols(container)).toEqual(["SIF", "WGO", "GIII"]);

    await click(radio(container, "List", "wide"));
    await click(radio(container, "List", "full"));
    // While the next answer loads, the last table stays (dimmed and busy).
    expect(container.textContent).toContain("Loading…");
    expect(
      container.querySelector('[aria-busy="true"]')?.querySelector("table")
    ).not.toBeNull();
    const [sif] = LAB_VALUATION_SCAN.rows;
    if (sif === undefined) throw new Error("lab scan has rows");
    pending[2]?.resolve({ ...LAB_VALUATION_SCAN, matched: 1, rows: [sif] });
    await settle();
    expect(symbols(container)).toEqual(["SIF"]);
    // The answer for "wide" arrives late and is dropped.
    pending[1]?.resolve(LAB_VALUATION_SCAN);
    pending[1]?.reject(new Error("late"));
    await settle();
    expect(symbols(container)).toEqual(["SIF"]);
    expect(container.textContent).toContain("1 stock matches the filters.");
    expect(container.textContent).not.toContain("Loading…");
  });

  it("drops a late failure for older filters", async () => {
    const pending: Deferred<ValuationScanListOutput>[] = [];
    const { gateway } = fakeGateway(() => {
      const handle = deferred<ValuationScanListOutput>();
      pending.push(handle);
      return handle.promise;
    });
    const { container } = await mount(gateway);
    await click(radio(container, "List", "wide"));
    pending[1]?.resolve(LAB_VALUATION_SCAN);
    pending[0]?.reject(new Error("late"));
    await settle();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(symbols(container)).toEqual(["SIF", "WGO", "GIII"]);
  });

  it("says when no scan is stored yet", async () => {
    const { gateway } = fakeGateway(async () => ({
      ...LAB_VALUATION_SCAN,
      matched: 0,
      rows: [],
      run: null,
    }));
    const { container } = await mount(gateway);
    expect(container.textContent).toContain("No whole-market scan stored yet");
    expect(container.querySelector("table")).toBeNull();
    expect(container.textContent).not.toContain("Data:");
  });

  it("says when no stock matches the filters, or the previous ones", async () => {
    let calls = 0;
    const { gateway } = fakeGateway(async () => {
      calls += 1;
      if (calls === 2) throw new Error("Busy");
      return { ...LAB_VALUATION_SCAN, matched: 0, rows: [] };
    });
    const { container } = await mount(gateway);
    expect(container.textContent).toContain(
      "No stock in the 2026-12-14 scan matches these filters."
    );
    await click(checkbox(container, "P/S under 1"));
    expect(container.textContent).toContain(
      "No stock in the 2026-12-14 scan matches the previous filters."
    );
  });

  it("warns when insider data cannot be read or is behind", async () => {
    const { gateway } = fakeGateway(async () => ({
      ...LAB_VALUATION_SCAN,
      insider: { ...LAB_VALUATION_SCAN.insider, available: false },
    }));
    const { container } = await mount(gateway);
    const note = container.querySelector('[data-tone="warning"]');
    expect(note?.textContent).toContain("Insider data could not be read");
    // A row without an insider flag does not claim "none in window" when Form 4 was not read.
    const wgo = bodyRows(container)[1];
    expect(wgo?.textContent).toContain("Form 4 data not read");
    expect(wgo?.textContent).not.toContain("None in window");

    const late = fakeGateway(async () => ({
      ...LAB_VALUATION_SCAN,
      insider: { ...LAB_VALUATION_SCAN.insider, overdue: true },
    }));
    const behind = await mount(late.gateway);
    expect(
      behind.container.querySelector('[data-tone="warning"]')?.textContent
    ).toContain("The Form 4 data is behind (newest complete day 2026-12-13)");
  });

  it("reports a failure, retries and keeps the last answer", async () => {
    let calls = 0;
    const { gateway, list } = fakeGateway(async () => {
      calls += 1;
      if (calls === 2) throw new Error("Valuation scan storage busy");
      return LAB_VALUATION_SCAN;
    });
    const { container } = await mount(gateway);
    await click(radio(container, "List", "wide"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not read the whole-market scan: Valuation scan storage busy"
    );
    expect(symbols(container)).toEqual(["SIF", "WGO", "GIII"]);
    // The table is the answer for "Full and wide": the summary says so instead of a count.
    expect(container.textContent).toContain(
      "Showing results for the previous filters."
    );
    expect(container.textContent).not.toContain("stocks match the filters");
    await click(button(container, "Retry"));
    expect(list).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ list: "wide" })
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("3 stocks match the filters.");
    expect(container.textContent).not.toContain("previous filters");
  });

  it("offers no retry when asking again cannot help", async () => {
    const { gateway } = fakeGateway(async () => {
      throw Object.assign(new Error("Invalid request"), {
        code: "BAD_REQUEST",
      });
    });
    const { container } = await mount(gateway);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not read the whole-market scan: Invalid request"
    );
    expect(button(container, "Retry")).toBeUndefined();
    expect(container.querySelector("table")).toBeNull();
    expect(container.textContent).not.toContain("Loading");
  });

  it("drops an answer that arrives after the page closed", async () => {
    const handle = deferred<ValuationScanListOutput>();
    const { gateway } = fakeGateway(() => handle.promise);
    const { container, root } = await mount(gateway);
    await act(async () => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    handle.resolve(LAB_VALUATION_SCAN);
    await settle();
    expect(container.textContent).toBe("");
  });

  it("shows a rule cell without a value as no data", async () => {
    const [sif] = LAB_VALUATION_SCAN.rows;
    if (sif === undefined) throw new Error("lab scan has rows");
    const { gateway } = fakeGateway(async () => ({
      ...LAB_VALUATION_SCAN,
      matched: 1,
      rows: [{ ...sif, rules: [], underFiveBillion: null }],
    }));
    const { container } = await mount(gateway);
    const cells = [...(bodyRows(container)[0]?.querySelectorAll("td") ?? [])];
    expect(cells.slice(1, 5).map((cell) => cell.textContent)).toEqual([
      "no data",
      "no data",
      "no data",
      "no data",
    ]);
    expect(cells[1]?.title).toBe("P/S < 2: noData");
    expect(container.textContent).not.toContain("(under $5B)");
  });

  it("uses the browser gateway when none is given", async () => {
    const { container } = await mount();
    expect(symbols(container)).toEqual(["SIF", "WGO", "GIII"]);
  });
});
