import {
  FINVIZ_LISTS,
  FINVIZ_MAX_LIST_ROWS,
  type FinvizListDetail,
  FinvizListDetailSchema,
  type FinvizListId,
  type FinvizListRow,
} from "../contracts/finviz-lists.ts";
import {
  type FinvizPageResult,
  finite,
  list,
  plain,
  property,
} from "./finviz-html.ts";
import { finvizNumber } from "./finviz-number.ts";

// Reads one public Finviz list page (https://finviz.com/screener/stocks?v=340&s=n_upgrades) into
// FinvizListDetail. Pure. The page carries its rows as JSON for its own scripts: that JSON is read,
// because the visible HTML has no price. A change of its form gives "unreadable", never an empty list.

/** Every stock screener page has this in its title, also an empty list. */
const TITLE = "Stock Screener";
/** Lists that are about analyst actions. */
const RATED: ReadonlySet<FinvizListId> = new Set(["downgrades", "upgrades"]);

/** The page data in a `<script ... data-ssr-props="...">`, or null. One forward scan. */
const readProps = (html: string): unknown => {
  let from = html.indexOf(" data-ssr-props=");
  while (from !== -1) {
    const open = html.indexOf(">", from);
    const end = html.indexOf("</script>", open);
    if (open === -1 || end === -1) return null;
    try {
      const props: unknown = JSON.parse(html.slice(open + 1, end));
      if (property(props, "screenerType") === "stocks") return props;
    } catch {
      // Not the page data: look at the next script.
    }
    from = html.indexOf(" data-ssr-props=", end);
  }
  return null;
};

/** Characters of one source text that are read. Many rows can point to one long text. */
const MAX_SOURCE_TEXT = 2000;

const cell = (value: unknown): string =>
  typeof value === "string" ? plain(value.slice(0, MAX_SOURCE_TEXT), 200) : "";

const amount = (value: unknown): number | null =>
  finite(value) ? value : null;

const millions = (value: unknown): number | null =>
  finite(value) ? Math.round(value * 1e6) : null;

const readActions = (ratings: unknown): FinvizListRow["analystActions"] =>
  list(ratings)
    .slice(0, 5)
    .map((rating) => ({
      action: cell(property(rating, "action")),
      date: cell(property(rating, "date")),
      firm: cell(property(rating, "firm")),
      // Finviz puts "Buy → Hold" in the first field; the second is empty then.
      rating: [property(rating, "fromRating"), property(rating, "toRating")]
        .map(cell)
        .filter((part) => part !== "")
        .join(" → "),
    }));

const quoteRow = (row: unknown, ratings: unknown) => {
  const texts = property(row, "text");
  const numbers = property(row, "numbers");
  const ticker = property(texts, "ticker");
  return {
    analystActions: readActions(property(ratings, String(ticker))),
    averageVolume: amount(property(numbers, "averageVolume")),
    change: amount(property(numbers, "change")),
    country: cell(property(texts, "country")),
    exchange: cell(property(texts, "exchange")),
    industry: cell(property(texts, "industry")),
    marketCap: millions(property(numbers, "marketCap")),
    name: cell(property(texts, "company")),
    price: amount(property(numbers, "price")),
    ticker,
    volume: amount(property(numbers, "volume")),
  };
};

/** A chart has only a caption: "<b>Name</b><br>Industry • Country • 1.25B". */
const patternRow = (chart: unknown) => {
  const caption = property(chart, "boxoverHtml");
  const [name = "", facts = ""] = (
    typeof caption === "string" ? caption.slice(0, MAX_SOURCE_TEXT) : ""
  ).split("<br>");
  const [industry = "", country = "", marketCap = ""] = facts.split(" • ");
  return {
    analystActions: [],
    averageVolume: null,
    change: null,
    country: cell(country),
    exchange: "",
    industry: cell(industry),
    marketCap: finvizNumber(marketCap) ?? null,
    name: cell(name),
    price: null,
    ticker: property(chart, "ticker"),
    volume: null,
  };
};

/** Page size of a list with prices. A full page always had a market cap in some row. */
const FULL_PAGE = 5;

/**
 * A single missing value is normal. A value that no row has means that Finviz renamed the field: the
 * page is not in the known form, and the last good copy must stay.
 */
const hasCoreFields = (
  id: FinvizListId,
  rows: readonly FinvizListRow[]
): boolean => {
  if (rows.length === 0) return true;
  const known = (test: (row: FinvizListRow) => boolean) => rows.some(test);
  const fields =
    FINVIZ_LISTS[id].kind === "quotes"
      ? known(({ price }) => price !== null) &&
        known(({ change }) => change !== null) &&
        known(({ volume }) => volume !== null)
      : known(({ industry }) => industry !== "");
  const rated =
    !RATED.has(id) ||
    known(({ analystActions }) =>
      analystActions.some(
        ({ date, firm, rating }) => date !== "" && firm + rating !== ""
      )
    );
  return (
    fields &&
    rated &&
    known(({ name }) => name !== "") &&
    (rows.length < FULL_PAGE || known(({ marketCap }) => marketCap !== null))
  );
};

const signalOf = (url: unknown): string | null =>
  URL.parse(String(url), "https://finviz.com")?.searchParams.get("s") ?? null;

/** The names on the Finviz page of `id`. */
export const parseFinvizListPage = (
  html: string,
  id: FinvizListId
): FinvizPageResult<FinvizListDetail> => {
  const title = html.slice(html.indexOf("<title>"), html.indexOf("</title>"));
  const props = readProps(html);
  // One sign is enough: a new title on a known page must not stop the reads of all other pages.
  if (props === null && !title.includes(TITLE)) return { type: "other_page" };
  const { kind, path } = FINVIZ_LISTS[id];
  const block = property(props, kind === "quotes" ? "data" : "charts");
  const rows = property(block, kind === "quotes" ? "rows" : "charts");
  // Another list under this name would be wrong data, so the page must name the signal itself.
  if (signalOf(property(props, "url")) !== signalOf(path))
    return { type: "unreadable" };
  if (!Array.isArray(rows) || rows.length > FINVIZ_MAX_LIST_ROWS)
    return { type: "unreadable" };
  const ratings = property(property(props, "blocks"), "ratings");
  const parsed = FinvizListDetailSchema.safeParse({
    rows: rows.map((row) =>
      kind === "quotes" ? quoteRow(row, ratings) : patternRow(row)
    ),
    total: property(block, "totalCount"),
  });
  if (!parsed.success) return { type: "unreadable" };
  const { rows: names, total } = parsed.data;
  // A first page is full, or it has the whole list: fewer rows mean that some were not read.
  const complete =
    names.length === Math.min(total, Number(property(block, "pageSize")));
  return complete && hasCoreFields(id, names)
    ? { detail: parsed.data, type: "detail" }
    : { type: "unreadable" };
};
