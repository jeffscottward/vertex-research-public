import { describe, expect, it } from "vitest";

import {
  FINVIZ_TEST_CHALLENGE,
  type FinvizTestPage,
  finvizTestPage,
} from "./finviz-page.fixture.ts";
import {
  FINVIZ_MIN_FIELDS,
  finvizTicker,
  parseFinvizStockPage,
} from "./finviz-page.ts";
import { finvizSections } from "./finviz-sections.ts";

const detailOf = (page: FinvizTestPage = {}) => {
  const result = parseFinvizStockPage(
    finvizTestPage(page),
    page.ticker ?? "ACME"
  );
  if (result.type !== "detail") throw new Error(result.type);
  return result.detail;
};

describe("finvizTicker", () => {
  it("writes a share class with a dash and refuses what Finviz cannot have", () => {
    expect(finvizTicker("brk.b")).toBe("BRK-B");
    expect(finvizTicker("EME")).toBe("EME");
    expect(finvizTicker("^VIX")).toBeNull();
    expect(finvizTicker("ABCDEFGHIJ.ABC")).toBeNull();
  });
});

describe("parseFinvizStockPage", () => {
  it("reads every part of a stock page", () => {
    const { fields, ...detail } = detailOf();
    expect(detail).toEqual({
      analystActions: [
        {
          action: "Upgrade",
          date: "Feb 03, 2031",
          firm: "Example Bank",
          rating: "Hold → Buy",
          target: "$40 → $50",
        },
      ],
      financials: {
        annual: {
          eps: [
            { period: "2025", value: 2.5 },
            { period: "TTM", value: 3 },
          ],
          sales: [{ period: "2025", value: 100.5 }],
          shares: [{ period: "MRQ", value: 10 }],
        },
        quarterly: {
          eps: [{ period: "Q3 '26", value: -0.1 }],
          sales: [],
          shares: [],
        },
      },
      heldBy: ["TSTE", "TSTF"],
      holders: {
        funds: [{ name: "Example Index Fund", percent: 2.25 }],
        managers: [{ name: "Sample & Co", percent: 9.5 }],
      },
      insiderTrades: [
        {
          cost: "12.34",
          date: "Feb 05 '31",
          filingUrl: "https://www.sec.gov/Archives/edgar/data/1/form4.xml",
          name: "DOE JANE",
          relationship: "Director",
          shares: "10,000",
          transaction: "Sale",
          value: "123,400",
        },
        // A link to another host is dropped.
        expect.objectContaining({ filingUrl: null, name: "ROE RICHARD" }),
      ],
      name: "Acme Test & Sons",
      peers: ["TSTA", "TST-B"],
      tags: ["Industrials"],
      unreadParts: [],
    });
    expect(fields).toContainEqual({
      hint: "Price-to-Earnings (ttm)",
      label: "P/E",
      value: "11.11",
    });
  });

  it("keeps cells that share a label, joins ETF tags and empties a dash", () => {
    const { fields } = detailOf();
    const values = (label: string) =>
      fields.filter((field) => field.label === label);
    expect(values("EPS next Y").map(({ value }) => value)).toEqual([
      "2.22",
      "33.33%",
    ]);
    expect(values("Tags")).toEqual([
      { hint: "ETF tags", label: "Tags", value: "equity, test" },
    ]);
    expect(values("Structure Type")).toEqual([
      { hint: "Legal ETF", label: "Structure Type", value: "" },
    ]);
    expect(values("")).toEqual([]);
  });

  it("never returns markup from a value", () => {
    const { name } = detailOf({
      name: "<script>alert(1)</script>&lt;b&gt;Acme&#33;&#x21;&#0;&#x110000;&nope;",
    });
    expect(name).toBe("alert(1) <b>Acme!!&nope;");
  });

  it("drops cells above the limit", () => {
    expect(detailOf({ fillers: 200 }).fields).toHaveLength(120);
  });

  it("treats a page without the ticker heading as a refusal", () => {
    expect(parseFinvizStockPage(FINVIZ_TEST_CHALLENGE, "ACME")).toEqual({
      type: "not_a_stock_page",
    });
  });

  it.each([
    ["another ticker", { ticker: "OTHER" }],
    ["no price", { price: "" }],
    ["too few cells", { fillers: FINVIZ_MIN_FIELDS - 20 }],
    ["no company name", { name: "" }],
  ])("does not read a page with %s", (_case, page: FinvizTestPage) => {
    expect(parseFinvizStockPage(finvizTestPage(page), "ACME")).toEqual({
      type: "unreadable",
    });
  });

  it("names a part that is on the page but cannot be read", () => {
    const detail = detailOf({
      analystTable: "<table><tr><th>Price Target Change</th></tr></table>",
      financials: "{broken",
      insiderTable: "<table><tr><th>Insider Trading</th></tr></table>",
      ownership: '["not", "an object"]',
      peers: "lower",
    });
    expect(detail.unreadParts).toEqual([
      "analystActions",
      "financials",
      "funds",
      "insiderTrades",
      "managers",
      "peers",
    ]);
  });

  it("cuts joined cells without half a character", () => {
    const tag = (value: string) =>
      `<td data-boxover-html="ETF tags"><div class="snapshot-td-label">Tags</div></td><td>${value}</td>`;
    const { fields } = detailOf({
      insiderTable: tag("x".repeat(285)) + tag("😀".repeat(9)),
    });
    const tags = fields.find(({ label }) => label === "Tags")?.value ?? "";
    expect(tags).toMatch(/^equity, test, x{285}/u);
    expect(tags).not.toMatch(/\p{Surrogate}/u);
  });

  it("reads broken cells at the end of the page as empty", () => {
    const { fields } = detailOf({
      insiderTable:
        '<td "></td><td data-boxover-html="last"><div class="snapshot-td-label">Last</div></td>',
    });
    expect(fields.at(-1)).toEqual({ hint: "last", label: "Last", value: "" });
  });

  it("names one holder list that cannot be read when the other can", () => {
    const { holders, unreadParts } = detailOf({
      ownership: '{"fundsOwnership":[{"name":"Fund","percOwnership":1}]}',
    });
    expect(holders.funds).toHaveLength(1);
    expect(unreadParts).toEqual(["managers"]);
  });

  it("removes what Postgres cannot store: NUL and half surrogate pairs", () => {
    const { name, financials } = detailOf({
      financials:
        '{"annual":{"values":[[{"name":"20\\u000025\\ud800","value":1}]]}}',
      name: `A\0B&#xD800;${"x".repeat(196)}😀`,
    });
    expect(name).toBe(`AB${"x".repeat(196)}`);
    expect(financials?.annual.eps).toEqual([{ period: "2025", value: 1 }]);
  });

  it.each([
    "<table",
    "<table>",
    "</table>",
    '<a href="/screener?t=',
    "<td",
    "<td>",
    '<td data-boxover-html="snapshot-td-label"></td>',
    "<tr>",
    "<tr><",
    '<h1 class="js-recent-quote-ticker',
    '<h2 class="quote-header_ticker-wrapper_company',
    '<script id="fa-init-data-0"',
    '"',
    "&#",
  ])("reads 2 MiB of repeated %s in linear time", (text) => {
    const page = finvizTestPage().replace(
      "<table",
      `${text.repeat(Math.ceil((2 * 1024 * 1024) / text.length))}<table`
    );
    const start = performance.now();
    parseFinvizStockPage(page, "ACME");
    // About 0.1 s on one core. Quadratic time would need many minutes.
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("leaves a part empty when the page does not have it (ETF)", () => {
    const html = finvizTestPage({ analystTable: "", insiderTable: "" }).replace(
      /<script id="fa-init-data-0"[\s\S]*?<\/script>/u,
      ""
    );
    const result = parseFinvizStockPage(html, "ACME");
    expect(result).toMatchObject({
      detail: {
        analystActions: [],
        financials: null,
        insiderTrades: [],
        unreadParts: [],
      },
      type: "detail",
    });
  });

  it("reads a page without the peers links, and none without its name or price", () => {
    const html = finvizTestPage();
    const without = (text: string | RegExp) =>
      parseFinvizStockPage(html.replace(text, ""), "ACME");
    expect(
      without(/<div><a class="text-muted-2"[^>]*>Peers<\/a><\/div>/u)
    ).toMatchObject({
      detail: { heldBy: ["TSTE", "TSTF"], peers: [], unreadParts: [] },
    });
    expect(without(/<h2[\s\S]*?<\/h2>/u)).toEqual({ type: "unreadable" });
    expect(without('data-boxover-html="Current stock price"')).toEqual({
      type: "unreadable",
    });
  });

  it("reads no financials from a series without points or from an unclosed script", () => {
    expect(detailOf({ financials: '{"annual":1}' }).financials).toBeNull();
    const html = finvizTestPage().replaceAll("</script>", "");
    expect(parseFinvizStockPage(html, "ACME")).toMatchObject({
      detail: { financials: null },
    });
  });
});

describe("finvizSections", () => {
  const field = (label: string, value = "1") => ({ hint: "", label, value });

  it("orders the fields by section and keeps an unknown label in Other", () => {
    expect(
      finvizSections([
        field("Brand New Ratio"),
        field("ROE"),
        field("P/B"),
        field("P/E"),
        field("Trades", ""),
      ])
    ).toEqual([
      { fields: [field("P/E"), field("P/B")], title: "Valuation" },
      { fields: [field("ROE")], title: "Profitability" },
      { fields: [field("Brand New Ratio")], title: "Other" },
    ]);
  });
});
