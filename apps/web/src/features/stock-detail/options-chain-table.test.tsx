// @vitest-environment jsdom
import type { OptionContract, OptionsChainOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createFakeOptionsChainGateway } from "./fake-gateways.ts";
import {
  atmIndex,
  cellTitle,
  formatCell,
  OptionsChainTable,
  windowRows,
} from "./options-chain-table.tsx";

// Higher-order Greeks are not under test here.
const HIGHER_ORDER = {
  charm: 0,
  color: 0,
  dualDelta: 0,
  dualGamma: 0,
  epsilon: 0,
  speed: 0,
  ultima: 0,
  vanna: 0,
  vera: 0,
  veta: 0,
  vomma: 0,
  zomma: 0,
} as const;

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

const render = async (chain: OptionsChainOutput, strikes: 10 | 20 | "all") => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(<OptionsChainTable chain={chain} strikes={strikes} />)
  );
  return container;
};

const contract: OptionContract = {
  ask: 1.4,
  bid: 1.3,
  change: null,
  contractSymbol: "DEMO261106C00100000",
  flow: null,
  greeks: {
    ...HIGHER_ORDER,
    delta: 0.5234,
    gamma: 0.019_12,
    lambda: 38.77,
    rho: 0.0031,
    theta: -0.1834,
    vega: 0.0312,
  },
  inTheMoney: false,
  iv: 0.2815,
  last: null,
  lastTradeAt: null,
  openInterest: 12_345,
  sources: {
    delta: "model",
    iv: "yahoo",
    openInterest: "yahoo",
    quote: "yahoo",
  },
  volume: null,
};

const chain = async () =>
  await createFakeOptionsChainGateway().chain({ symbol: "NVDA" });

describe("formatCell", () => {
  it("formats quotes, counts, IV and Greeks", () => {
    expect(formatCell(contract, "bid")).toBe("1.30");
    expect(formatCell(contract, "last")).toBe("no trade");
    expect(formatCell(contract, "openInterest")).toBe("12,345");
    expect(formatCell(contract, "volume")).toBe("no volume");
    expect(formatCell(contract, "iv")).toBe("28.1%");
    expect(formatCell({ ...contract, iv: null }, "iv")).toBe("no IV");
    expect(formatCell(contract, "delta")).toBe("0.523");
    expect(formatCell(contract, "gamma")).toBe("0.0191");
    expect(formatCell(contract, "theta")).toBe("-0.183");
    expect(formatCell(contract, "lambda")).toBe("38.77");
    expect(
      formatCell(
        { ...contract, greeks: { ...contract.greeks!, lambda: -12.345 } },
        "lambda"
      )
    ).toBe("-12.35");
    expect(
      formatCell(
        { ...contract, greeks: { ...contract.greeks!, lambda: null } },
        "lambda"
      )
    ).toBe("no price");
    expect(formatCell({ ...contract, greeks: null }, "gamma")).toBe(
      "no greeks"
    );
    expect(formatCell({ ...contract, greeks: null }, "vega")).toBe("no greeks");
    expect(formatCell(null, "ask")).toBe("no contract");
    expect(formatCell({ ...contract, ask: null, bid: null }, "bid")).toBe(
      "no quote"
    );
    expect(formatCell({ ...contract, ask: null }, "ask")).toBe("no quote");
    expect(
      formatCell({ ...contract, openInterest: null }, "openInterest")
    ).toBe("no OI");
    expect(formatCell({ ...contract, volume: 1200 }, "volume")).toBe("1,200");
    expect(formatCell({ ...contract, last: 1.25 }, "last")).toBe("1.25");
    for (const key of ["delta", "theta", "rho", "lambda"] as const) {
      expect(formatCell({ ...contract, greeks: null }, key)).toBe("no greeks");
    }
    expect(
      formatCell(
        { ...contract, greeks: { ...contract.greeks!, theta: -0.000_04 } },
        "theta"
      )
    ).toBe("0.000");
  });

  it("formats higher-order Greeks to three significant digits", () => {
    const greeks = contract.greeks!;
    const withHigher = (values: Partial<typeof greeks>) => ({
      ...contract,
      greeks: { ...greeks, ...values },
    });
    expect(formatCell(withHigher({ vanna: 0.012_345 }), "vanna")).toBe(
      "0.0123"
    );
    expect(formatCell(withHigher({ speed: -0.000_012_34 }), "speed")).toBe(
      "-1.23e-5"
    );
    expect(formatCell(withHigher({ ultima: 1.234e-9 }), "ultima")).toBe(
      "1.23e-9"
    );
    expect(formatCell(withHigher({ charm: 0 }), "charm")).toBe("0");
    expect(formatCell(withHigher({ vega: 0.1234 }), "vega")).toBe("0.123");
    expect(formatCell({ ...contract, greeks: null }, "zomma")).toBe(
      "no greeks"
    );
    expect(cellTitle({ ...contract, greeks: null }, "color")).toBe(
      "Greeks not sent by the source"
    );
  });
});

describe("model price and gap", () => {
  const model = { gap: 0.054, price: 1.404 };

  it("shows two decimals and the sign of the gap, and names a missing value", () => {
    const priced = { ...contract, model };
    expect(formatCell(priced, "model")).toBe("1.40");
    expect(formatCell(priced, "gap")).toBe("+0.05");
    const gapText = (gap: number | null) =>
      formatCell({ ...contract, model: { ...model, gap } }, "gap");
    expect(gapText(-0.05)).toBe("-0.05");
    expect(gapText(-0.001)).toBe("0.00");
    expect(gapText(null)).toBe("no gap");
    expect(formatCell(contract, "model")).toBe("no model");
    expect(formatCell(contract, "gap")).toBe("no gap");
    expect(cellTitle(contract, "model")).toContain("six usable quotes");
    expect(cellTitle(contract, "gap")).toContain("needs a model price");
  });

  it("puts both columns after Ask in both column sets, with the not-proven note", async () => {
    const container = await render(await chain(), 10);
    const heads = () =>
      [
        ...container.querySelectorAll("[data-chain-layout=calls] thead abbr"),
      ].map((node) => node.textContent);
    expect(heads().slice(0, 4)).toEqual(["Bid", "Ask", "Model", "Gap"]);
    const higher = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Higher-order Greeks"
    );
    await act(async () => higher?.click());
    expect(heads().slice(0, 5)).toEqual(["Bid", "Ask", "Model", "Gap", "IV"]);
    const note = container.querySelector("[data-model-note]")?.textContent;
    expect(note).toContain("Not proven");
    expect(note).not.toMatch(/\b(?:buy|sell)\b/iu);
  });
});

describe("cellTitle", () => {
  it("names the full cause for a cell without a value, and nothing for a value", () => {
    expect(cellTitle(null, "bid")).toBe("No contract listed at this strike");
    expect(cellTitle(null, "delta")).toBe("No contract listed at this strike");
    expect(cellTitle({ ...contract, openInterest: null }, "openInterest")).toBe(
      "Open interest not sent by the source"
    );
    expect(cellTitle({ ...contract, iv: null }, "iv")).toBe(
      "IV not computed by the source"
    );
    for (const key of [
      "delta",
      "gamma",
      "theta",
      "vega",
      "rho",
      "lambda",
    ] as const) {
      expect(cellTitle({ ...contract, greeks: null }, key)).toBe(
        "Greeks not sent by the source"
      );
      expect(cellTitle(contract, key)).toBeUndefined();
    }
    expect(
      cellTitle(
        { ...contract, greeks: { ...contract.greeks!, lambda: null } },
        "lambda"
      )
    ).toBe("Lambda (Λ) needs a positive option price");
    const stored = {
      ...contract,
      greeks: { ...contract.greeks!, lambda: null },
      sources: { ...contract.sources, quote: "stored" as const },
    };
    expect(formatCell(stored, "lambda")).toBe("no live price");
    expect(cellTitle(stored, "lambda")).toBe(
      "Lambda (Λ) is not computed from a closing, off-hours or stored quote"
    );
    // The short reason says it all for a quote, a trade and a volume.
    expect(cellTitle({ ...contract, bid: null }, "bid")).toBeUndefined();
    expect(cellTitle(contract, "last")).toBeUndefined();
    expect(cellTitle(contract, "volume")).toBeUndefined();
    expect(cellTitle(contract, "openInterest")).toBeUndefined();
    expect(cellTitle(contract, "iv")).toBeUndefined();
  });
});

describe("strike window", () => {
  it("centers on the at-the-money strike", async () => {
    const data = await chain();
    const atm = atmIndex(data.rows, data.spot);
    expect(atm).toBe(20);
    expect(atmIndex(data.rows, null)).toBe(-1);
    expect(atmIndex([], 100)).toBe(-1);
    const near = windowRows(data.rows, atm, 10);
    expect(near).toHaveLength(10);
    expect(near.map((row) => row.strike)).toContain(data.rows[20]?.strike);
    expect(windowRows(data.rows, 0, 10)[0]).toBe(data.rows[0]);
    expect(windowRows(data.rows, 40, 10).at(-1)).toBe(data.rows[40]);
    expect(windowRows(data.rows, -1, 10)[0]).toBe(data.rows[15]);
    expect(windowRows(data.rows, atm, "all")).toHaveLength(41);
    expect(windowRows(data.rows.slice(0, 5), 2, 10)).toHaveLength(5);
  });
});

describe("OptionsChainTable", () => {
  it("shows calls, strike and puts side by side with all Greek columns", async () => {
    const data = await chain();
    const container = await render(data, 20);
    const split = container.querySelector("[data-chain-layout=split]");
    const heads = [
      ...(split?.querySelectorAll("thead tr:nth-child(2) th abbr") ?? []),
    ].map((node) => node.getAttribute("title"));
    for (const name of [
      "Delta",
      "Gamma",
      "Theta per day",
      "Implied volatility",
      "Open interest",
      "Bid",
      "Ask",
      "Last trade price",
      "Volume",
      "Rho per 1 rate point",
      "Vega per 1 volatility point",
      "Lambda (Λ) — % option move per 1% underlying move",
    ])
      expect(heads.filter((title) => title === name)).toHaveLength(2);
    expect(split?.querySelectorAll("tbody tr")).toHaveLength(20);
    const atm = split?.querySelector("tr[data-atm]");
    expect(atm?.textContent).toContain("ATM");
    expect(atm?.getAttribute("data-strike")).toBe(
      String(data.rows[20]?.strike)
    );
    // ITM shading: a low strike shades the call side, a high strike the put side.
    const rows = [...(split?.querySelectorAll("tbody tr") ?? [])];
    expect(rows[0]?.querySelector("td")?.className).toContain("bg-muted/50");
    expect(rows.at(-1)?.querySelector("td:last-child")?.className).toContain(
      "bg-muted/50"
    );
    // The middle strike column scrolls with the table; the one-side table pins it.
    expect(atm?.querySelector("th")?.className).not.toContain("sticky");
    expect(
      container.querySelector("[data-chain-layout=calls] tbody th")?.className
    ).toContain("sticky");
    expect(
      container.querySelector("[data-strike-count]")?.textContent
    ).toContain("Showing 20 of 41 strikes");
  });

  it("marks a bid and ask from IBKR with screen-reader text and a visible legend", async () => {
    const data = await chain();
    const container = await render(
      {
        ...data,
        rows: [
          {
            call: {
              ...contract,
              sources: { ...contract.sources, quote: "ibkr" },
            },
            put: contract,
            strike: 100,
          },
          { call: null, put: null, strike: 105 },
        ],
      },
      10
    );
    const row = container.querySelector(
      "[data-chain-layout=split] tbody tr[data-strike='100']"
    );
    const live = [
      ...(row?.querySelectorAll("td[data-quote-source=ibkr]") ?? []),
    ];
    // Only the call's bid and ask; the Yahoo put and the other columns stay unmarked.
    expect(live.map((cell) => cell.textContent)).toEqual([
      "1.40 (IBKR live quote)",
      "1.30 (IBKR live quote)",
    ]);
    for (const cell of live) {
      expect(cell.className).toContain("decoration-dotted");
      expect(cell.querySelector("span")?.className).toBe("sr-only");
      // The reason is text, not a hover title.
      expect(cell.hasAttribute("title")).toBe(false);
    }
    expect(row?.querySelectorAll("td span.sr-only")).toHaveLength(2);
    // 14 columns per side (including Model, Gap and Lambda).
    expect(row?.querySelectorAll("td")).toHaveLength(28);
    expect(
      container.querySelector("[data-strike-count] [data-quote-legend=split]")
        ?.textContent
    ).toBe(" A dotted underline marks an IBKR live quote.");
    const lab = await render(data, "all");
    expect(
      lab.querySelectorAll(
        "[data-chain-layout=split] td[data-quote-source=ibkr]"
      )
    ).toHaveLength(13 * 4);
  });

  it("marks a stored bid, ask, model and gap in italics, with its own legend", async () => {
    const data = await chain();
    const past = (quote: "ibkr" | "stored") => ({
      ...contract,
      model: { gap: 0.1, price: 1.45 },
      sources: { ...contract.sources, quote },
    });
    const container = await render(
      {
        ...data,
        rows: [{ call: past("stored"), put: past("ibkr"), strike: 100 }],
      },
      10
    );
    const cells = [
      ...container.querySelectorAll(
        "[data-chain-layout=split] td[data-quote-source=stored]"
      ),
    ];
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "+0.10 (stored quote)",
      "1.45 (stored quote)",
      "1.40 (stored quote)",
      "1.30 (stored quote)",
    ]);
    for (const cell of cells) expect(cell.className).toContain("italic");
    // The labels are absolute: their scroll box must be positioned, or they widen the page.
    const labels = [
      ...container.querySelectorAll("td[data-quote-source] span.sr-only"),
    ];
    // Split view: 4 stored and 2 IBKR labels. Side view (calls): the same 4 stored ones.
    expect(labels).toHaveLength(10);
    for (const label of labels)
      expect(label.closest(".relative")?.className).toContain(
        "overflow-x-auto"
      );
    // A cell without a value names no source.
    const bare = await render(
      {
        ...data,
        rows: [
          {
            call: {
              ...contract,
              sources: { ...contract.sources, quote: "stored" },
            },
            put: null,
            strike: 100,
          },
        ],
      },
      10
    );
    expect(
      bare.querySelectorAll(
        "[data-chain-layout=split] td[data-quote-source=stored]"
      )
    ).toHaveLength(2);
    const legend = (view: string) =>
      container.querySelector(`[data-quote-legend=${view}]`)?.textContent;
    expect(legend("split")).toBe(
      " A dotted underline marks an IBKR live quote. Italics mark a stored quote and its model price and gap."
    );
    expect(legend("call")).toBe(
      " Italics mark a stored quote and its model price and gap."
    );
  });

  it("marks a closing quote with its session date, and says when there was no bid", async () => {
    const data = await chain();
    const closing = (bid: number | null) => ({
      ...contract,
      bid,
      model: { gap: 0.1, price: 1.45 },
      sources: { ...contract.sources, quote: "closing" as const },
    });
    const closed: OptionsChainOutput = {
      ...data,
      closingQuotes: {
        message: "closed",
        pending: false,
        quoteCount: 2,
        sessionDate: "2026-11-03",
      },
      rows: [{ call: closing(1.3), put: closing(null), strike: 100 }],
    };
    const container = await render(closed, 10);
    const cells = [
      ...container.querySelectorAll(
        "[data-chain-layout=split] td[data-quote-source=closing]"
      ),
    ];
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "+0.10 (IBKR closing quote)",
      "1.45 (IBKR closing quote)",
      "1.40 (IBKR closing quote)",
      "1.30 (IBKR closing quote)",
      "1.40 (IBKR closing quote)",
      "1.45 (IBKR closing quote)",
      "+0.10 (IBKR closing quote)",
    ]);
    for (const cell of cells)
      expect(cell.className).toContain("decoration-dashed");
    expect(formatCell(closing(null), "bid")).toBe("no bid");
    expect(cellTitle(closing(null), "bid")).toBe(
      "IBKR had no bid for this contract at the close"
    );
    const { greeks } = contract;
    expect(
      formatCell(
        { ...closing(1.3), greeks: greeks && { ...greeks, lambda: null } },
        "lambda"
      )
    ).toBe("no live price");
    expect(
      container.querySelector("[data-quote-legend=split]")?.textContent
    ).toBe(
      " A dashed underline marks an IBKR closing quote of 2026-11-03, not live, and its model price and gap."
    );
    const { closingQuotes: _omitted, ...undated } = closed;
    expect(
      (await render(undated, 10)).querySelector("[data-quote-legend=split]")
        ?.textContent
    ).toContain("an IBKR closing quote, not live");
  });

  it("marks a quote from outside the session as such, not as a closing quote", async () => {
    const data = await chain();
    const offHours = (bid: number | null) => ({
      ...contract,
      bid,
      sources: { ...contract.sources, quote: "offHours" as const },
    });
    const container = await render(
      {
        ...data,
        rows: [{ call: offHours(1.3), put: offHours(null), strike: 100 }],
      },
      10
    );
    const cells = [
      ...container.querySelectorAll(
        "[data-chain-layout=split] td[data-quote-source=offHours]"
      ),
    ];
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell.className).toContain("decoration-wavy");
      expect(cell.textContent).toContain("(IBKR off-hours quote)");
    }
    expect(formatCell(offHours(null), "bid")).toBe("no bid");
    expect(cellTitle(offHours(null), "bid")).toBe(
      "IBKR had no bid for this contract when its quotes were read"
    );
    expect(
      container.querySelector("[data-quote-legend=split]")?.textContent
    ).toBe(
      " A wavy underline marks an IBKR quote from outside the regular session (not a closing quote), and its model price and gap."
    );
  });

  it("shows the legend only when a cell of the current view has an IBKR quote", async () => {
    const data = await chain();
    const legends = (container: HTMLElement) =>
      [...container.querySelectorAll("[data-quote-legend]")].map((node) => [
        node.getAttribute("data-quote-legend"),
        node.className,
      ]);
    const press = async (container: HTMLElement, label: string) => {
      const button = [...container.querySelectorAll("button")].find(
        (node) => node.textContent === label
      );
      await act(async () => button?.click());
    };
    const yahooOnly = await render(
      {
        ...data,
        rows: [
          { call: contract, put: contract, strike: 100 },
          { call: null, put: null, strike: 105 },
        ],
      },
      10
    );
    expect(legends(yahooOnly)).toEqual([]);
    expect(yahooOnly.querySelector("[data-quote-source]")).toBeNull();
    // Only a put has an IBKR quote: the wide view (both sides) shows the legend, the narrow
    // view shows it for Puts and not for Calls.
    const putOnly = await render(
      {
        ...data,
        rows: [
          {
            call: contract,
            put: {
              ...contract,
              sources: { ...contract.sources, quote: "ibkr" },
            },
            strike: 100,
          },
        ],
      },
      10
    );
    expect(legends(putOnly)).toEqual([["split", "hidden lg:inline"]]);
    await press(putOnly, "Puts");
    expect(legends(putOnly)).toEqual([
      ["split", "hidden lg:inline"],
      ["put", "lg:hidden"],
    ]);
    expect(putOnly.querySelector("[data-quote-legend=put]")?.textContent).toBe(
      " A dotted underline marks an IBKR live quote."
    );
    await press(putOnly, "Calls");
    expect(legends(putOnly)).toEqual([["split", "hidden lg:inline"]]);
    // Only a call: the narrow view opens on Calls and shows it.
    const callOnly = await render(
      {
        ...data,
        rows: [
          {
            call: {
              ...contract,
              sources: { ...contract.sources, quote: "ibkr" },
            },
            put: contract,
            strike: 100,
          },
        ],
      },
      10
    );
    expect(legends(callOnly)).toEqual([
      ["split", "hidden lg:inline"],
      ["call", "lg:hidden"],
    ]);
    await press(callOnly, "Puts");
    expect(legends(callOnly)).toEqual([["split", "hidden lg:inline"]]);
  });

  it("switches to the higher-order Greek columns and back", async () => {
    const data = await chain();
    const container = await render(data, 10);
    const titles = () =>
      [
        ...(container.querySelectorAll(
          "[data-chain-layout=split] thead tr:nth-child(2) th abbr"
        ) ?? []),
      ].map((node) => node.getAttribute("title") ?? "");
    const button = (text: string) =>
      [...container.querySelectorAll("button")].find(
        (node) => node.textContent === text
      );
    expect(titles()).toContain("Delta");
    expect(titles().some((title) => title.startsWith("Vanna"))).toBe(false);
    await act(async () => button("Higher-order Greeks")?.click());
    expect(
      container
        .querySelector("[data-greek-set]")
        ?.getAttribute("data-greek-set")
    ).toBe("higher");
    for (const name of [
      "Epsilon",
      "Vanna",
      "Charm",
      "Vomma",
      "Veta",
      "Vera",
      "Speed",
      "Zomma",
      "Color",
      "Ultima",
      "Dual delta",
      "Dual gamma",
      "Bid",
      "Ask",
      "Implied volatility",
    ])
      expect(
        titles().filter((title) => title.startsWith(name)),
        name
      ).toHaveLength(2);
    expect(titles()).not.toContain("Delta");
    const atm = container.querySelector(
      "[data-chain-layout=split] tr[data-atm]"
    );
    expect(atm?.textContent).not.toContain("no greeks");
    expect(
      container.querySelector("[data-chain-layout=calls] thead")?.textContent
    ).toContain("Vanna");
    await act(async () => button("Core Greeks")?.click());
    expect(titles()).toContain("Delta");
  });

  it("switches between calls and puts on narrow screens", async () => {
    const data = await chain();
    const container = await render(data, "all");
    expect(container.querySelector("[data-chain-layout=calls]")).not.toBeNull();
    const puts = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Puts"
    );
    await act(async () => puts?.click());
    expect(container.querySelector("[data-chain-layout=puts]")).not.toBeNull();
    expect(puts?.getAttribute("aria-pressed")).toBe("true");
    expect(
      container.querySelectorAll("[data-chain-layout=puts] tbody tr")
    ).toHaveLength(41);
  });

  it("uses the provider ITM flag without a spot and handles an empty expiry", async () => {
    const data = await chain();
    const noSpot = await render(
      {
        ...data,
        rows: [
          { call: { ...contract, inTheMoney: true }, put: null, strike: 100 },
          { call: null, put: null, strike: 105 },
        ],
        spot: null,
      },
      10
    );
    const cells = noSpot.querySelectorAll("[data-chain-layout=split] tbody td");
    expect(cells[0]?.className).toContain("bg-muted/50");
    expect(noSpot.querySelector("tr[data-atm]")).toBeNull();
    const empty = await render({ ...data, rows: [] }, 10);
    expect(empty.textContent).toContain("No contracts are listed");
  });
});
