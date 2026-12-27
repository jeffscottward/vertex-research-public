// Synthetic Finviz pages for tests: the known markup with invented companies and values. Real Finviz
// pages and values never enter this repository (their data is licensed for personal use).

const cell = (label: string, value: string, hint = label): string =>
  `<td class="snapshot-td2" align="left" data-boxover-html="${hint}"><div class="snapshot-td-label">${label}</div></td><td class="snapshot-td2" align="left" style=""><div class="snapshot-td-content">${value}</div></td>`;

/** Enough plain cells to pass the minimum, after the cells that the tests read. */
const filler = (count: number): string =>
  Array.from({ length: count }, (_, index) =>
    cell(`Filler ${index + 1}`, `<b>${index + 1}.00</b>`)
  ).join("");

const tickerLinks = (title: string, path: string, tickers: string): string =>
  `<div><a class="text-muted-2" href="${path}?t=${tickers}">${title}</a></div>`;

const FINANCIALS = JSON.stringify({
  annual: {
    values: [
      [
        { name: "2025", value: 2.5 },
        { isOutlined: true, name: "TTM", value: 3 },
      ],
      [{ name: "2025", value: 100.5 }, { name: "2026" }, { value: 1 }],
      [{ name: "MRQ", value: 10 }],
    ],
  },
  quarterly: { values: [[{ name: "Q3 '26", value: -0.1 }], [], []] },
});

const OWNERSHIP = JSON.stringify({
  fundsOwnership: [{ name: "Example Index Fund ", percOwnership: 2.25 }],
  managersOwnership: [
    { name: "Sample &amp; Co", percOwnership: 9.5 },
    { name: "", percOwnership: 1 },
    { name: "No Percent LLC" },
    { percOwnership: 3 },
  ],
});

const ANALYST_TABLE = `<table class="styled-table-new"><thead><tr><th>Date</th><th>Action</th><th>Analyst</th><th>Rating Change</th><th class="n">Price Target Change</th><th>Implied Upside</th></tr></thead><tbody>
<tr class="styled-row"><td>Feb 03, 2031</td><td><span>Upgrade</span></td><td><div><span class="company-ticker" style="x"><img src="https://logo.test/x.svg"/><span>E</span></span>Example Bank</div></td><td>Hold &rarr; Buy</td><td>$40 &rarr; $50</td><td>+1%</td></tr>
<tr class="styled-row"><td>short row</td></tr></tbody></table>`;

const insiderRow = (name: string, filing: string): string =>
  `<tr class="fv-insider-row" valign="top"><td><a href="/insidertrading?oc=1">${name}</td><td>Director</td><td>Feb 05 '31</td><td><span>Sale</span></td><td>12.34</td><td>10,000</td><td>123,400</td><td>20,000</td><td>${filing}</td></tr>`;

const INSIDER_TABLE = `<table class="body-table"><thead><tr><th align="left">Insider Trading</th><th>Relationship</th><th>Date</th></tr></thead>
${insiderRow("DOE JANE", '<a href="http://www.sec.gov/Archives/edgar/data/1/form4.xml">Feb 06</a>')}
${insiderRow("ROE RICHARD", '<a href="https://sec.gov.evil.test/form4.xml">Feb 06</a>')}
<tr><td>short row</td></tr></table>`;

export type FinvizTestPage = Readonly<{
  ticker?: string;
  /** Plain cells beside the ones that the tests read. */
  fillers?: number;
  price?: string;
  name?: string;
  peers?: string;
  financials?: string;
  ownership?: string;
  analystTable?: string;
  insiderTable?: string;
}>;

/** A stock page of a company that does not exist. */
export const finvizTestPage = ({
  ticker = "ACME",
  fillers = 40,
  price = "55.55",
  name = "Acme Test &amp; Sons",
  peers = "ACME,TSTA,TST-B,lower,TSTA",
  financials = FINANCIALS,
  ownership = OWNERSHIP,
  analystTable = ANALYST_TABLE,
  insiderTable = INSIDER_TABLE,
}: FinvizTestPage = {}): string => `<!DOCTYPE html><html><body>
<h1 class="js-recent-quote-ticker quote-header" data-ticker="${ticker}">${ticker}</h1>
<h2 class="quote-header_ticker-wrapper_company text-lg"><a href="http://acme.test"> ${name} </a></h2>
<a href="/screener/stocks?v=111&f=sec_x" class="quote-header_category" title="x"> Industrials </a><a href="/x" class="quote-header_category"> </a>
<table class="layout"><tr><td>
${tickerLinks("Other list", "/screener", "NOPE")}${tickerLinks("Peers", "/screener", peers)}${tickerLinks("Held by", "/screener/etf", "TSTE,TSTF")}
<table class="js-snapshot-table"><tr>
${cell("P/E", "<b>11.11</b>", "Price-to-Earnings (ttm)")}
${cell("EPS next Y", "<b>2.22</b>", "EPS estimate for next year")}
${cell("EPS next Y", '<b><span class="is-positive">33.33%</span></b>', "EPS growth next year")}
${cell("Structure Type", "-", "&lt;span class='x'&gt;Legal&lt;/span&gt;&lt;br&gt;ETF")}
${cell("Tags", "equity", "ETF tags")}${cell("Tags", "", "ETF tags")}${cell("Tags", "test", "ETF tags")}
${cell("Trades", "", "Trades")}${cell("", "no label", "no label")}
${cell("Price", `<b>${price}</b>`, "Current stock price")}${filler(fillers)}
</tr></table>
<script id="fa-init-data-0" type="application/json">${financials}</script>
<script id="institutional-ownership-init-data-0" type="application/json">${ownership}</script>
${analystTable}${insiderTable}
</td></tr></table></body></html>`;

/** What a bot check looks like to the reader: HTTP 200 without a stock heading. */
export const FINVIZ_TEST_CHALLENGE =
  "<!DOCTYPE html><html><body><h1>One moment</h1></body></html>";
