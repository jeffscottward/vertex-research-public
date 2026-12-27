// @vitest-environment jsdom
import type { FinvizStockOutput } from "@darkfactory/api";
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

import { createFakeFinvizGateway, FAKE_NOW } from "./fake-gateways.ts";
import {
  createBrowserFinvizGateway,
  FINVIZ_BUSY_RETRIES,
  FINVIZ_BUSY_RETRY_MS,
  type FinvizGateway,
  loadFinvizStock,
} from "./finviz-client.ts";
import { FinvizTab } from "./finviz-tab.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(FAKE_NOW.getTime() + 7_500_000) });
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sample = async (): Promise<FinvizStockOutput> =>
  await createFakeFinvizGateway().stock({ symbol: "ACME" });

const mount = async (gateway?: FinvizGateway) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(<FinvizTab gateway={gateway} symbol="ACME" />);
    await vi.advanceTimersByTimeAsync(0);
  });
  return container;
};

const answers = (...outputs: (FinvizStockOutput | Error)[]) => {
  const stock = vi.fn<FinvizGateway["stock"]>();
  for (const output of outputs)
    if (output instanceof Error) stock.mockRejectedValueOnce(output);
    else stock.mockResolvedValueOnce(output);
  return { stock };
};

const failure = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

const block = (container: HTMLElement, id: string): string =>
  container.querySelector(`[data-openbb-block="finviz-${id}"]`)?.textContent ??
  "";

const press = async (container: HTMLElement) => {
  const button = container.querySelector("button");
  expect(button?.textContent).toBe("Try again");
  await act(async () => {
    button?.click();
    await vi.advanceTimersByTimeAsync(0);
  });
};

describe("FinvizTab", () => {
  it("shows every part with its source and read time", async () => {
    const container = await mount(createFakeFinvizGateway());
    const source = container.querySelector("[data-finviz-source]");
    expect(source?.textContent).toContain("Source: Made-up Finviz data");
    expect(source?.textContent).toContain("04 Nov 2026 15:00 UTC (2h 5m ago)");
    expect(source?.textContent).toContain("Research only");
    expect(source?.querySelector("a")?.getAttribute("href")).toBe(
      "https://finviz.com/stock?t=ACME"
    );
    expect(container.querySelector("[data-finviz-again]")).toBeNull();
    expect(container.querySelector("h2")?.textContent).toBe("ACME Example Inc");
    expect(block(container, "valuation")).toContain("P/E18.20");
    // Two Finviz fields share the label "EPS next Y": the explanation tells them apart.
    const estimates = block(container, "estimates_and_targets");
    expect(estimates).toContain("EPS next Y (EPS estimate for next year)3.60");
    expect(estimates).toContain("EPS next Y (EPS growth next year)12.50%");
    expect(
      [
        ...container.querySelectorAll(
          '[data-openbb-block="finviz-peers"] a, [data-openbb-block="finviz-held-by"] a'
        ),
      ].map((link) => link.getAttribute("href"))
    ).toEqual(["/stock/AAPL", "/stock/MSFT", "/stock/SPY", "/stock/VTI"]);
    expect(
      container
        .querySelector('[aria-label^="Earnings per share, annual"]')
        ?.getAttribute("aria-label")
    ).toContain("2022 -0.4, 2023 1.1");
    expect(
      container.querySelectorAll(
        '[data-openbb-block="finviz-financials"] svg[role="img"]'
      )
    ).toHaveLength(6);
    expect(block(container, "analyst-actions")).toContain("$40 → $50");
    expect(block(container, "holders")).toContain("9.10%");
    expect(
      container
        .querySelector('[aria-label="SEC Form 4, DOE JANE, Oct 20 \'26"]')
        ?.getAttribute("href")
    ).toBe("https://www.sec.gov/Archives/edgar/data/1/form4.xml");
  });

  it("tells a missing part from one that could not be read", async () => {
    const data = await sample();
    const [trade] = data.detail.insiderTrades;
    if (trade === undefined) throw new Error("The sample has one trade");
    const container = await mount(
      answers({
        ...data,
        detail: {
          ...data.detail,
          analystActions: [],
          financials: null,
          heldBy: [],
          holders: { funds: [], managers: [] },
          insiderTrades: [{ ...trade, filingUrl: null }],
          peers: [],
          unreadParts: ["peers", "financials", "funds"],
        },
      })
    );
    const unread = "This part of the Finviz page could not be read";
    expect(block(container, "peers")).toContain(unread);
    expect(block(container, "financials")).toContain(unread);
    for (const id of ["held-by", "analyst-actions"])
      expect(block(container, id)).toContain("Not on the Finviz page");
    // Managers and funds are read apart.
    expect(block(container, "holders")).toContain(
      `Not on the Finviz page${unread}`
    );
    expect(block(container, "insider-trades")).toContain("No SEC link");
  });

  it("marks an old copy with the reason and reads again on request", async () => {
    const data = await sample();
    const gateway = answers(
      { ...data, staleReason: "Finviz did not answer. Next try after 16:00" },
      data
    );
    const container = await mount(gateway);
    expect(container.querySelector("[data-finviz-again]")?.textContent).toBe(
      "This is an old copy. Finviz did not answer. Next try after 16:00.Try again"
    );
    await press(container);
    expect(container.querySelector("[data-finviz-again]")).toBeNull();
    expect(gateway.stock).toHaveBeenCalledTimes(2);
  });

  it("keeps the last answer on the page when a new read fails", async () => {
    const data = await sample();
    const container = await mount(
      answers(
        { ...data, staleReason: "Finviz did not answer" },
        failure("STORAGE_ERROR", "down")
      )
    );
    await press(container);
    expect(container.querySelector("[data-finviz-again]")?.textContent).toBe(
      "This is an old copy. The last read failed. STORAGE_ERROR: downTry again"
    );
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(container.textContent).toContain("ACME Example Inc");
  });

  it("keeps the button in its place while it reads again, also without an answer", async () => {
    const data = await sample();
    const stock = vi
      .fn<FinvizGateway["stock"]>(() => new Promise(() => undefined))
      .mockResolvedValueOnce({ ...data, staleReason: "Finviz refused" });
    const container = await mount({ stock });
    await press(container);
    const again = container.querySelector("[data-finviz-again]");
    expect(again?.textContent).toContain("Reading again…");
    const button = again?.querySelector("button");
    button?.focus();
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    await press(container);
    expect(stock).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(again?.textContent).toContain("No answer yet.");
    expect(button?.getAttribute("aria-disabled")).toBe("false");
    expect(container.textContent).toContain("ACME Example Inc");
  });

  it("keeps the button while it reads again after a failed first read", async () => {
    const stock = vi
      .fn<FinvizGateway["stock"]>(() => new Promise(() => undefined))
      .mockRejectedValueOnce(failure("UNAVAILABLE", "Finviz refused"));
    const container = await mount({ stock });
    const button = container.querySelector("button");
    await press(container);
    expect(container.querySelector("button")).toBe(button);
    expect(container.querySelector("[data-finviz-again]")?.textContent).toBe(
      "Reading again…Try again"
    );
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("ignores a late answer of an older read", async () => {
    const data = await sample();
    // Promise.withResolvers is outside the ES2023 lib of this package.
    let resolveLate: (output: FinvizStockOutput) => void = () => undefined;
    const late = new Promise<FinvizStockOutput>((resolve) => {
      resolveLate = resolve;
    });
    const stock = vi
      .fn<FinvizGateway["stock"]>()
      .mockResolvedValueOnce({ ...data, staleReason: "Finviz refused" })
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce(data);
    const container = await mount({ stock });
    await press(container);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await press(container);
    expect(container.querySelector("[data-finviz-again]")).toBeNull();
    await act(async () => {
      resolveLate({
        ...data,
        detail: { ...data.detail, name: "Older answer" },
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(container.textContent).not.toContain("Older answer");
  });

  it("explains the field names in text", async () => {
    const container = await mount(createFakeFinvizGateway());
    expect(container.querySelector("details")?.textContent).toContain(
      "ROEReturn on Equity (ttm)"
    );
  });

  it("stops asking when the tab closes", async () => {
    const stock = vi.fn<FinvizGateway["stock"]>(async () => {
      throw failure("BUSY", "Another read");
    });
    await mount({ stock });
    expect(stock).toHaveBeenCalledTimes(1);
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await vi.advanceTimersByTimeAsync(10 * FINVIZ_BUSY_RETRY_MS);
    expect(stock).toHaveBeenCalledTimes(1);
  });

  it("shows the reason of a failure and reads again on request", async () => {
    const container = await mount(
      answers(failure("UNAVAILABLE", "Finviz refused"), await sample())
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Finviz data for ACME unavailable. UNAVAILABLE: Finviz refused"
    );
    await press(container);
    expect(container.textContent).toContain("ACME Example Inc");
  });

  it("asks again while another read runs", async () => {
    const container = await mount(
      answers(failure("BUSY", "Another read"), await sample())
    );
    expect(container.textContent).toContain("Loading Finviz data for ACME…");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FINVIZ_BUSY_RETRY_MS);
    });
    expect(container.textContent).toContain("ACME Example Inc");
  });

  it("uses the oRPC procedure on the page origin by default", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ json: {} }, { status: 503 }));
    await mount();
    await createBrowserFinvizGateway()
      .stock({ symbol: "ACME" })
      .catch(() => undefined);
    const urls = fetchSpy.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input)
    );
    expect(urls).toHaveLength(2);
    for (const url of urls) expect(url).toContain("finviz/stock");
  });
});

describe("loadFinvizStock", () => {
  it("stops asking when the server stays busy", async () => {
    const stock = vi.fn<FinvizGateway["stock"]>(async () => {
      throw failure("BUSY", "Another read");
    });
    const result = loadFinvizStock(
      { stock },
      "ACME",
      new AbortController().signal
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(
      FINVIZ_BUSY_RETRIES * FINVIZ_BUSY_RETRY_MS
    );
    expect(await result).toMatchObject({ code: "BUSY" });
    expect(stock).toHaveBeenCalledTimes(FINVIZ_BUSY_RETRIES + 1);
  });
});
