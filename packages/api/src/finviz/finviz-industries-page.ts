import {
  type FinvizIndustriesDetail,
  FinvizIndustriesDetailSchema,
  type FinvizIndustryRow,
} from "../contracts/finviz-lists.ts";
import { elements, type FinvizPageResult, plain } from "./finviz-html.ts";
import { finvizNumber } from "./finviz-number.ts";

// Reads the public Finviz table of industry valuation (https://finviz.com/groups?g=industry&v=120&o=name)
// into FinvizIndustriesDetail. Pure. Columns are found by their headers, so a moved or added column
// is safe; a missing header or a value in another form makes the page "unreadable".

/** Every group screener page has this in its title. */
const TITLE = "Group Screener";

/** Finviz has about 144 industries: fewer rows than this means that the table is not complete. */
const FINVIZ_MIN_INDUSTRIES = 100;

const COLUMNS: Readonly<
  Record<Exclude<keyof FinvizIndustryRow, "name">, string>
> = {
  change: "Change %",
  epsNext5Y: "EPS next 5Y",
  epsPast5Y: "EPS past 5Y",
  forwardPe: "Fwd P/E",
  marketCap: "Market Cap",
  pb: "P/B",
  pc: "P/C",
  pe: "P/E",
  peg: "PEG",
  pfcf: "P/FCF",
  ps: "P/S",
  salesPast5Y: "Sales past 5Y",
  volume: "Volume",
};

const headersOf = (table: string): string[] =>
  elements(table, "th").map((header) => plain(header.body));

/** The industries on the group page. */
export const parseFinvizIndustriesPage = (
  html: string
): FinvizPageResult<FinvizIndustriesDetail> => {
  const title = html.slice(html.indexOf("<title>"), html.indexOf("</title>"));
  const body =
    elements(html, "table").find((table) =>
      headersOf(table.body).includes(COLUMNS.pe)
    )?.body ?? "";
  // One sign is enough: a new title on a known page must not stop the reads of all other pages.
  if (body === "" && !title.includes(TITLE)) return { type: "other_page" };
  const headers = headersOf(body);
  const nameAt = headers.indexOf("Name");
  const columns = Object.entries(COLUMNS).map(
    ([key, header]) => [key, headers.indexOf(header)] as const
  );
  const rows = elements(body, "tr")
    .map((row) => elements(row.body, "td").map((item) => plain(item.body)))
    // The header row has no td.
    .filter((cells) => cells.length > 0)
    .map((cells) => ({
      // undefined (no such column, or another form) does not pass the schema.
      ...Object.fromEntries(
        columns.map(([key, at]) => [key, finvizNumber(cells[at] ?? "")])
      ),
      name: cells[nameAt],
    }));
  const parsed = FinvizIndustriesDetailSchema.safeParse({ rows });
  return parsed.success && rows.length >= FINVIZ_MIN_INDUSTRIES
    ? { detail: parsed.data, type: "detail" }
    : { type: "unreadable" };
};
