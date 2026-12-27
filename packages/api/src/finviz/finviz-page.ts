import {
  FINVIZ_MAX_FIELDS,
  FINVIZ_MAX_POINTS,
  FINVIZ_PARTS,
  type FinvizField,
  type FinvizPart,
  type FinvizSeries,
  type FinvizStockDetail,
  FinvizStockDetailSchema,
} from "../contracts/finviz.ts";
import {
  attribute,
  type Element,
  elements,
  type FinvizPageResult,
  finite,
  firstPart,
  list,
  plain,
  property,
  storable,
  TICKER,
  tableRows,
} from "./finviz-html.ts";

// Reads the public Finviz stock page (https://finviz.com/stock?t=EME) into FinvizStockDetail. Pure.
// The grid is read by its own labels, so stock pages, ETF pages and new cells all work. The page is
// untrusted input: markup is removed from every text and only www.sec.gov links are kept.

/** Fewer grid cells than this means that the page is not a stock or ETF page as known. */
export const FINVIZ_MIN_FIELDS = 40;

/** Cells read at most, before repeated ones are joined. */
const MAX_CELLS = 2 * FINVIZ_MAX_FIELDS;

/** Grid cells in page order. ETF pages repeat "Tags" once per tag: those values are joined. */
const readFields = (html: string): FinvizField[] => {
  const cells = elements(html, "td");
  const labels = cells.flatMap(({ attributes, body }, index) => {
    const hint = attribute(attributes, "data-boxover-html");
    return hint !== null && body.includes("snapshot-td-label")
      ? [{ hint, index, label: plain(body, 60) }]
      : [];
  });
  const fields: FinvizField[] = [];
  for (const { hint, index, label } of labels.slice(0, MAX_CELLS)) {
    const field = {
      hint: plain(hint),
      label,
      // ETF pages write "-" for "none".
      value: plain(cells[index + 1]?.body ?? "").replace(/^-$/u, ""),
    };
    if (field.label === "") continue;
    const same = fields.find(
      (item) => item.label === field.label && item.hint === field.hint
    );
    if (same === undefined) fields.push(field);
    else if (field.value !== "")
      same.value = storable(
        [same.value, field.value].filter((part) => part !== "").join(", "),
        300
      );
  }
  return fields;
};

/** The JSON of `<script id="..." type="application/json">`, or null. */
const readJson = (html: string, id: string): unknown => {
  const start = html.indexOf(`<script id="${id}"`);
  if (start === -1) return null;
  const open = html.indexOf(">", start);
  const end = html.indexOf("</script>", open);
  if (open === -1 || end === -1) return null;
  try {
    return JSON.parse(html.slice(open + 1, end));
  } catch {
    return null;
  }
};

const readPoints = (value: unknown): FinvizSeries["eps"] =>
  list(value)
    .flatMap((point) => {
      const period = property(point, "name");
      const amount = property(point, "value");
      const label = typeof period === "string" ? plain(period, 12) : "";
      return label !== "" && finite(amount)
        ? [{ period: label, value: amount }]
        : [];
    })
    .slice(-FINVIZ_MAX_POINTS);

const readSeries = (value: unknown): FinvizSeries => {
  const [eps, sales, shares] = list(property(value, "values"));
  return {
    eps: readPoints(eps),
    sales: readPoints(sales),
    shares: readPoints(shares),
  };
};

const readFinancials = (html: string): FinvizStockDetail["financials"] => {
  const data = readJson(html, "fa-init-data-0");
  if (data === null) return null;
  const annual = readSeries(property(data, "annual"));
  const quarterly = readSeries(property(data, "quarterly"));
  return [...Object.values(annual), ...Object.values(quarterly)].some(
    (points) => points.length > 0
  )
    ? { annual, quarterly }
    : null;
};

const readHolders = (value: unknown): FinvizStockDetail["holders"]["funds"] =>
  list(value)
    .flatMap((holder) => {
      const name = property(holder, "name");
      const percent = property(holder, "percOwnership");
      const label = typeof name === "string" ? plain(name, 200) : "";
      return label !== "" && finite(percent) ? [{ name: label, percent }] : [];
    })
    .slice(0, 10);

/** Tickers in the link with the text `title` ("Peers", "Held by"): "/screener?t=AAA,BBB". */
const readTickers = (links: readonly Element[], title: string): string[] => {
  const link = links.find(
    ({ attributes, body }) =>
      attributes.includes('"/screener') && plain(body) === title
  );
  const [, query = ""] = (
    attribute(link?.attributes ?? "", "href") ?? ""
  ).split("?t=");
  const [tickers = ""] = query.split("&");
  return [...new Set(tickers.split(",").filter((item) => TICKER.test(item)))];
};

const readAnalystActions = (
  html: string
): FinvizStockDetail["analystActions"] =>
  tableRows(html, ["Date", "Action", "Analyst"])
    .filter((row) => row.length >= 5)
    .slice(0, 20)
    .map(([date = "", action = "", firm = "", rating = "", target = ""]) => ({
      action: plain(action),
      date: plain(date),
      // The ticker badge before the name holds a one-letter placeholder of the logo.
      firm: plain(firm.replace(/^[\s\S]*<\/span>/u, "")),
      rating: plain(rating),
      target: plain(target),
    }));

const filingUrl = (fragment: string): string | null => {
  const path = /href="https?:\/\/www\.sec\.gov\/([\w./-]{1,250})"/u.exec(
    fragment
  )?.[1];
  return path === undefined ? null : `https://www.sec.gov/${path}`;
};

const readInsiderTrades = (html: string): FinvizStockDetail["insiderTrades"] =>
  tableRows(html, ["Insider Trading", "Relationship"])
    .filter((row) => row.length >= 9)
    .slice(0, 20)
    .map(
      ([
        name = "",
        relationship = "",
        date = "",
        transaction = "",
        cost = "",
        shares = "",
        value = "",
        ,
        filing = "",
      ]) => ({
        cost: plain(cost),
        date: plain(date),
        filingUrl: filingUrl(filing),
        name: plain(name),
        relationship: plain(relationship),
        shares: plain(shares),
        transaction: plain(transaction),
        value: plain(value),
      })
    );

const readTags = (links: readonly Element[]): string[] =>
  links
    .filter(({ attributes }) => attributes.includes('"quote-header_category"'))
    .map(({ body }) => plain(body, 120))
    .filter((tag) => tag !== "")
    .slice(0, 8);

/** The ticker as Finviz writes it (BRK.B is BRK-B), or null for a symbol it cannot have. */
export const finvizTicker = (symbol: string): string | null => {
  const ticker = symbol.toUpperCase().replaceAll(".", "-");
  return TICKER.test(ticker) ? ticker : null;
};

/** Text that is on the page when the part is on it, also when the part itself cannot be read. */
const PART_MARKERS: Readonly<Record<FinvizPart, string>> = {
  analystActions: ">Price Target Change</th>",
  financials: 'id="fa-init-data-0"',
  funds: 'id="institutional-ownership-init-data-0"',
  heldBy: ">Held by</a>",
  insiderTrades: ">Insider Trading</th>",
  managers: 'id="institutional-ownership-init-data-0"',
  peers: ">Peers</a>",
};

/** Parts whose marker is on the page although nothing was read from them. */
const unreadParts = (
  html: string,
  detail: Omit<FinvizStockDetail, "unreadParts">
): FinvizPart[] => {
  const empty: Readonly<Record<FinvizPart, boolean>> = {
    analystActions: detail.analystActions.length === 0,
    financials: detail.financials === null,
    funds: detail.holders.funds.length === 0,
    heldBy: detail.heldBy.length === 0,
    insiderTrades: detail.insiderTrades.length === 0,
    managers: detail.holders.managers.length === 0,
    peers: detail.peers.length === 0,
  };
  return FINVIZ_PARTS.filter(
    (part) => empty[part] && html.includes(PART_MARKERS[part])
  );
};

/** The detail on the Finviz page of `ticker`. */
export const parseFinvizStockPage = (
  html: string,
  ticker: string
): FinvizPageResult<FinvizStockDetail> => {
  const heading = firstPart(html, '<h1 class="js-recent-quote-ticker', ">");
  const shown = attribute(heading, "data-ticker");
  if (shown === null) return { type: "other_page" };
  const fields = readFields(html);
  const price = fields.find(({ label }) => label === "Price")?.value ?? "";
  if (shown !== ticker || price === "" || fields.length < FINVIZ_MIN_FIELDS)
    return { type: "unreadable" };
  const ownership = readJson(html, "institutional-ownership-init-data-0");
  const links = elements(html, "a");
  const detail = {
    analystActions: readAnalystActions(html),
    fields: fields.slice(0, FINVIZ_MAX_FIELDS),
    financials: readFinancials(html),
    heldBy: readTickers(links, "Held by").slice(0, 20),
    holders: {
      funds: readHolders(property(ownership, "fundsOwnership")),
      managers: readHolders(property(ownership, "managersOwnership")),
    },
    insiderTrades: readInsiderTrades(html),
    name: plain(
      firstPart(
        html,
        '<h2 class="quote-header_ticker-wrapper_company',
        "</h2>"
      ),
      200
    ),
    peers: readTickers(links, "Peers")
      .filter((peer) => peer !== ticker)
      .slice(0, 20),
    tags: readTags(links),
  };
  const parsed = FinvizStockDetailSchema.safeParse({
    ...detail,
    unreadParts: unreadParts(html, detail),
  });
  return parsed.success
    ? { detail: parsed.data, type: "detail" }
    : { type: "unreadable" };
};
