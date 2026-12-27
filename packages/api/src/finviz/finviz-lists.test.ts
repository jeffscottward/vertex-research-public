import { describe, expect, it } from "vitest";

import {
  FINVIZ_INDUSTRIES_PATH,
  FINVIZ_LIST_IDS,
  FINVIZ_LISTS,
} from "../contracts/finviz-lists.ts";
import { parseFinvizIndustriesPage } from "./finviz-industries-page.ts";
import { parseFinvizListPage } from "./finviz-list-page.ts";
import {
  finvizTestIndustriesPage,
  finvizTestListPage,
  finvizTestPatternPage,
  finvizTestQuote,
} from "./finviz-lists.fixture.ts";
import { finvizNumber } from "./finviz-number.ts";
import { FINVIZ_TEST_CHALLENGE } from "./finviz-page.fixture.ts";

const UNREADABLE = { type: "unreadable" };

describe("Finviz addresses", () => {
  // The "Allow" lines of https://finviz.com/robots.txt that this feature uses (checked 2026-12-27).
  // Every other address under /screener is disallowed.
  it("are exactly the ones that robots.txt allows by name", () => {
    expect(
      FINVIZ_LIST_IDS.map((id) => FINVIZ_LISTS[id].path as string).sort()
    ).toEqual([
      "/screener/stocks?v=210&s=ta_p_channel",
      "/screener/stocks?v=210&s=ta_p_channeldown",
      "/screener/stocks?v=210&s=ta_p_channelup",
      "/screener/stocks?v=210&s=ta_p_doublebottom",
      "/screener/stocks?v=210&s=ta_p_doubletop",
      "/screener/stocks?v=210&s=ta_p_headandshoulders",
      "/screener/stocks?v=210&s=ta_p_headandshouldersinv",
      "/screener/stocks?v=210&s=ta_p_horizontal",
      "/screener/stocks?v=210&s=ta_p_multiplebottom",
      "/screener/stocks?v=210&s=ta_p_multipletop",
      "/screener/stocks?v=210&s=ta_p_tlresistance",
      "/screener/stocks?v=210&s=ta_p_tlsupport",
      "/screener/stocks?v=210&s=ta_p_wedge",
      "/screener/stocks?v=210&s=ta_p_wedgedown",
      "/screener/stocks?v=210&s=ta_p_wedgeresistance",
      "/screener/stocks?v=210&s=ta_p_wedgesupport",
      "/screener/stocks?v=210&s=ta_p_wedgeup",
      "/screener/stocks?v=320&s=ta_unusualvolume",
      "/screener/stocks?v=340&s=n_downgrades",
      "/screener/stocks?v=340&s=n_upgrades",
      "/screener/stocks?v=340&s=ta_newhigh",
    ]);
    expect(FINVIZ_INDUSTRIES_PATH).toBe("/groups?g=industry&v=120&o=name");
  });
});

describe("parseFinvizListPage", () => {
  it("reads the names with numbers, the total and the analyst actions", () => {
    const result = parseFinvizListPage(
      finvizTestListPage({ total: 100 }),
      "upgrades"
    );
    if (result.type !== "detail") throw new Error(result.type);
    expect(result.detail.total).toBe(100);
    expect(result.detail.rows.map(({ ticker }) => ticker)).toEqual([
      "AAA",
      "BBB",
      "CC-B",
      "DDD",
      "EEE",
    ]);
    expect(result.detail.rows[0]).toEqual({
      analystActions: [
        {
          action: "Upgrade",
          date: "02/03/2031",
          firm: "Example Bank",
          rating: "Hold → Buy",
        },
      ],
      averageVolume: 1000.25,
      change: -1.5,
      country: "USA",
      exchange: "NYSE",
      industry: "Test Machines",
      // Finviz writes USD millions.
      marketCap: 12_500_000,
      name: "AAA Test & Sons",
      price: 10.25,
      ticker: "AAA",
      volume: 5000,
    });
  });

  it("shows one missing value as null and joins two rating fields", () => {
    const result = parseFinvizListPage(
      finvizTestListPage({
        ratings: {
          AAA: [
            {
              action: 1,
              date: "02/03/2031",
              fromRating: "Hold",
              toRating: "Buy",
            },
          ],
        },
        rows: [
          finvizTestQuote("AAA"),
          { numbers: { price: "1" }, text: { ticker: "BBB" } },
        ],
        total: 2,
      }),
      "upgrades"
    );
    if (result.type !== "detail") throw new Error(result.type);
    expect(result.detail.rows[0]?.analystActions).toEqual([
      { action: "", date: "02/03/2031", firm: "", rating: "Hold → Buy" },
    ]);
    expect(result.detail.rows[1]).toEqual({
      analystActions: [],
      averageVolume: null,
      change: null,
      country: "",
      exchange: "",
      industry: "",
      marketCap: null,
      name: "",
      price: null,
      ticker: "BBB",
      volume: null,
    });
  });

  // Finviz renames one field: a page without it must not replace the last good copy.
  it.each(["company", "price", "change", "volume", "marketCap"])(
    "does not read a page where no row has the field %s",
    (field) => {
      const page = finvizTestListPage().replaceAll(`"${field}"`, '"renamed"');
      expect(parseFinvizListPage(page, "upgrades")).toEqual(UNREADABLE);
    }
  );

  it.each([
    ["a date", { firm: "Example Bank", fromRating: "Hold" }],
    ["a firm or a rating", { action: "Upgrade", date: "02/03/2031" }],
  ])("does not read upgrades without %s in any action", (_case, action) => {
    expect(
      parseFinvizListPage(
        finvizTestListPage({
          ratings: { AAA: [action] },
        }),
        "upgrades"
      )
    ).toEqual(UNREADABLE);
  });

  it("accepts a short list without a market cap", () => {
    expect(
      parseFinvizListPage(
        finvizTestListPage({
          rows: [finvizTestQuote("AAA")],
          total: 1,
        }).replaceAll('"marketCap"', '"none"'),
        "upgrades"
      )
    ).toMatchObject({ detail: { rows: [{ marketCap: null }] } });
  });

  it("reads the names of a chart pattern, which has no price", () => {
    const result = parseFinvizListPage(finvizTestPatternPage(), "channel_up");
    if (result.type !== "detail") throw new Error(result.type);
    expect(result.detail.total).toBe(3);
    expect(result.detail.rows).toMatchObject([
      {
        country: "Testland",
        industry: "Test Machines",
        marketCap: 1_250_000_000,
        name: "Test Fund & Co",
        price: null,
        ticker: "AAA",
      },
      { industry: "", marketCap: null, name: "No Facts", ticker: "BBB" },
      { name: "", ticker: "CCC" },
    ]);
  });

  it.each([
    [
      "name",
      { boxoverHtml: "<br>Test Machines • Testland • 9B", ticker: "AAA" },
    ],
    ["industry", { boxoverHtml: "<b>Test Fund</b>", ticker: "AAA" }],
  ])(
    "does not read a chart pattern where no row has the %s",
    (_case, chart) => {
      expect(
        parseFinvizListPage(finvizTestPatternPage([chart]), "channel_up")
      ).toEqual(UNREADABLE);
    }
  );

  it("takes an empty list as a good answer", () => {
    expect(
      parseFinvizListPage(
        finvizTestListPage({ ratings: undefined, rows: [], total: 0 }),
        "upgrades"
      )
    ).toEqual({ detail: { rows: [], total: 0 }, type: "detail" });
  });

  it.each([
    ["another list", { signal: "n_downgrades" }],
    ["rows in another form", { rows: { AAA: 1 } }],
    ["no total", { total: "100" }],
    ["fewer rows than the first page has", { rows: [finvizTestQuote("AAA")] }],
    ["no rows although the total is above 0", { rows: [] }],
    ["more rows than the total", { total: 2 }],
    [
      "a row without a ticker",
      { rows: [{ text: { company: "X" } }], total: 1 },
    ],
    ["a list of upgrades without any analyst action", { ratings: {} }],
    ["no page data", { props: "[]" }],
  ])("does not read a page with %s", (_case, page) => {
    expect(parseFinvizListPage(finvizTestListPage(page), "upgrades")).toEqual(
      UNREADABLE
    );
  });

  it("does not need an analyst action on the other lists", () => {
    expect(
      parseFinvizListPage(
        finvizTestListPage({ ratings: undefined, signal: "ta_newhigh" }),
        "new_highs"
      )
    ).toMatchObject({ type: "detail" });
  });

  it("knows the page by its title or by its data, and takes all else as a refusal", () => {
    expect(
      parseFinvizListPage(finvizTestListPage({ title: "New name" }), "upgrades")
    ).toMatchObject({ type: "detail" });
    expect(parseFinvizListPage(FINVIZ_TEST_CHALLENGE, "upgrades")).toEqual({
      type: "other_page",
    });
    // The page data is cut off.
    expect(
      parseFinvizListPage(
        '<title>Stock Screener</title><script data-ssr-props="x">{',
        "upgrades"
      )
    ).toEqual(UNREADABLE);
  });

  it.each([
    ["scripts", ' data-ssr-props="x">'],
    ["closed scripts", ' data-ssr-props="x">{</script>'],
    ["titles", "<title>"],
  ])("reads 2 MiB of repeated %s in linear time", (_case, part) => {
    const page = `<title>Stock Screener</title>${part.repeat(Math.ceil((2 * 1024 * 1024) / part.length))}`;
    const start = performance.now();
    expect(parseFinvizListPage(page, "upgrades")).toEqual(UNREADABLE);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("reads many rows that share one long text in linear time", () => {
    const long = "<".repeat(1024 * 1024);
    const quotes = (count: number) =>
      parseFinvizListPage(
        finvizTestListPage({
          ratings: {
            AAA: [{ date: "02/03/2031", firm: long, fromRating: long }],
          },
          rows: Array.from({ length: count }, () => finvizTestQuote("AAA")),
          total: count,
        }),
        "upgrades"
      );
    const start = performance.now();
    // More rows than a list can have are refused before any of them is read.
    expect(quotes(10_000)).toEqual(UNREADABLE);
    quotes(100);
    expect(
      parseFinvizListPage(
        finvizTestPatternPage([{ boxoverHtml: long, ticker: "AAA" }]),
        "channel_up"
      )
    ).toEqual(UNREADABLE);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe("parseFinvizIndustriesPage", () => {
  it("reads every industry by the column headers", () => {
    const result = parseFinvizIndustriesPage(finvizTestIndustriesPage());
    if (result.type !== "detail") throw new Error(result.type);
    expect(result.detail.rows).toHaveLength(120);
    expect(result.detail.rows[0]).toEqual({
      change: 0.75,
      epsNext5Y: -6.5,
      epsPast5Y: 5.5,
      forwardPe: 15.25,
      marketCap: 100_500_000_000,
      name: "Industry 1 & Co",
      pb: 3.5,
      pc: 11.75,
      pe: 20.5,
      peg: null,
      pfcf: 22.25,
      ps: 2.25,
      salesPast5Y: 7.25,
      volume: 12_500_000,
    });
  });

  it.each([
    ["a renamed column", { headers: ["No.", "Name", "Market Cap", "P/E"] }],
    ["no name column", { headers: ["No.", "Group", "Market Cap", "P/E"] }],
    ["another table", { headers: ["No.", "Name", "Perf Week"] }],
    ["too few industries", { count: 99 }],
    ["too many industries", { count: 201 }],
    ["a value in another form", { pe: "about 20" }],
  ])("does not read a page with %s", (_case, page) => {
    expect(parseFinvizIndustriesPage(finvizTestIndustriesPage(page))).toEqual(
      UNREADABLE
    );
  });

  it("knows the page by its title or by its table, and takes all else as a refusal", () => {
    expect(
      parseFinvizIndustriesPage(finvizTestIndustriesPage({ title: "New name" }))
    ).toMatchObject({ type: "detail" });
    expect(parseFinvizIndustriesPage(FINVIZ_TEST_CHALLENGE)).toEqual({
      type: "other_page",
    });
  });
});

describe("the industry page at its size limit", () => {
  it.each(["<table>", "<th>P/E</th>", "<tr><td>", "<td>1</td>", "<title>"])(
    "reads 2 MiB of repeated %s in linear time",
    (part) => {
      const page = `<title>Group Screener</title><table>${part.repeat(Math.ceil((2 * 1024 * 1024) / part.length))}</table>`;
      const start = performance.now();
      expect(parseFinvizIndustriesPage(page)).toEqual(UNREADABLE);
      expect(performance.now() - start).toBeLessThan(5000);
    }
  );
});

describe("finvizNumber", () => {
  it.each([
    ["-", null],
    ["12.50", 12.5],
    ["-5.50%", -5.5],
    ["1.10B", 1_100_000_000],
    ["2.50T", 2_500_000_000_000],
    ["100.25K", 100_250],
    ["3.75M", 3_750_000],
    ["", undefined],
    ["1,000", undefined],
    ["12.5X", undefined],
  ])("reads %j as %j", (text, value) => {
    expect(finvizNumber(text)).toBe(value);
  });
});
