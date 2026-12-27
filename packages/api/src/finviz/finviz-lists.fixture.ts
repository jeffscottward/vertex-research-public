// Synthetic Finviz list and group pages for tests: the known form with invented companies and values.
// Real Finviz pages and values never enter this repository (their data is licensed for personal use).

/** A row of a list with prices. */
export const finvizTestQuote = (ticker: string): unknown => ({
  numbers: {
    averageVolume: 1000.25,
    change: -1.5,
    marketCap: 12.5,
    price: 10.25,
    volume: 5000,
  },
  text: {
    company: `${ticker} Test &amp; Sons`,
    country: "USA",
    exchange: "NYSE",
    industry: "Test Machines",
    ticker,
  },
});

const TICKERS = ["AAA", "BBB", "CC-B", "DDD", "EEE"];

export type FinvizTestListPage = Readonly<{
  title?: string;
  signal?: string;
  total?: unknown;
  rows?: unknown;
  ratings?: unknown;
  /** The whole page data instead of the parts above. */
  props?: string;
}>;

const page = (title: string, props: string): string => `<!DOCTYPE html><html>
<head><title>${title}</title></head><body>
<script type="application/json" data-ssr-props="other">{"screenerType":"none"}</script>
<script type="application/json" data-ssr-props="broken">{</script>
<script type="application/json" data-ssr-props="ssr-island-1">${props}</script>
</body></html>`;

/** The page of a list with prices, with 5 names of `total`. */
export const finvizTestListPage = ({
  title = "Upgrades - Stock Screener - Snapshot ",
  signal = "n_upgrades",
  total = 5,
  rows = TICKERS.map(finvizTestQuote),
  ratings = Object.fromEntries(
    TICKERS.map((ticker) => [
      ticker,
      [
        {
          action: "Upgrade",
          date: "02/03/2031",
          firm: "Example Bank",
          fromRating: "Hold → Buy",
          toRating: "",
        },
      ],
    ])
  ),
  props = JSON.stringify({
    blocks: { ratings },
    data: { pageSize: 5, rows, totalCount: total },
    screenerType: "stocks",
    url: `/screener/stocks?v=340&s=${signal}`,
  }),
}: FinvizTestListPage = {}): string => page(title, props);

/** The page of a chart pattern: names without a price. */
export const finvizTestPatternPage = (
  charts: readonly unknown[] = [
    {
      boxoverHtml:
        "<b>Test Fund &amp; Co</b><br>Test Machines • Testland • 1.25B",
      ticker: "AAA",
    },
    { boxoverHtml: "<b>No Facts</b>", ticker: "BBB" },
    { ticker: "CCC" },
  ]
): string =>
  page(
    "Channel Up - Stock Screener - Charts ",
    JSON.stringify({
      charts: { charts, pageSize: 12, totalCount: charts.length },
      screenerType: "stocks",
      url: "/screener/stocks?v=210&s=ta_p_channelup",
    })
  );

const HEADERS = [
  "No.",
  "Name",
  "Market Cap",
  "P/E",
  "Fwd P/E",
  "PEG",
  "P/S",
  "P/B",
  "P/C",
  "P/FCF",
  "EPS past 5Y",
  "EPS next 5Y",
  "Sales past 5Y",
  "Change %",
  "Volume",
];

/** The industry table with invented industries. */
export const finvizTestIndustriesPage = ({
  title = "Group Screener - Valuation Industry Name",
  headers = HEADERS,
  count = 120,
  pe = "20.50",
}: Readonly<{
  title?: string;
  headers?: readonly string[];
  count?: number;
  pe?: string;
}> = {}): string => `<!DOCTYPE html><html><head><title>${title}</title></head><body>
<table class="groups_table-filter"><tr><td>Group</td></tr></table>
<table class="styled-table-new groups_table"><thead><tr>
${headers.map((header) => `<th class="table-header" onclick="x">${header}<svg></svg></th>`).join("")}</thead>
${Array.from(
  { length: count },
  (_, index) =>
    `<tr class="styled-row"><td>${index + 1}</td><td><a href="/x">Industry ${index + 1} &amp; Co</a></td><td>100.50B</td><td><span class="is-negative">${pe}</span></td><td>15.25</td><td>-</td><td>2.25</td><td>3.50</td><td>11.75</td><td>22.25</td><td>5.50%</td><td>-6.50%</td><td>7.25%</td><td>0.75%</td><td>12.50M</td></tr>`
).join("")}
</table></body></html>`;
