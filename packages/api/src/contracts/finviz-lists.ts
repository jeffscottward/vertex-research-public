import { z } from "zod";

// Finviz ready-made lists (finviz.list) and industry valuation (finviz.industries), shown on /finviz.
// Each list is one address that robots.txt of Finviz allows by name; no other filter, order or page
// is asked for. Finviz data is licensed for personal use: operator sessions only.
// Research only: no value here is an input of a score, a pick list, a size or an order.
// See: docs/vertex-rebuild/designs/finviz-lists/design.md.

type FinvizListInfo = Readonly<{
  /** The name of the list as Finviz writes it. */
  label: string;
  /** quotes: rows with price and volume. pattern: a chart page, with names only. */
  kind: "pattern" | "quotes";
  /** The address on finviz.com, exactly as robots.txt allows it. */
  path: `/screener/stocks?v=${number}&s=${string}`;
}>;

const pattern = <Signal extends string>(label: string, signal: Signal) =>
  ({
    kind: "pattern",
    label,
    path: `/screener/stocks?v=210&s=ta_p_${signal}`,
  }) as const;

/** The lists by their id in the API and in the address of the page. */
export const FINVIZ_LISTS = {
  channel: pattern("Channel", "channel"),
  channel_down: pattern("Channel down", "channeldown"),
  channel_up: pattern("Channel up", "channelup"),
  double_bottom: pattern("Double bottom", "doublebottom"),
  double_top: pattern("Double top", "doubletop"),
  downgrades: {
    kind: "quotes",
    label: "Downgrades",
    path: "/screener/stocks?v=340&s=n_downgrades",
  },
  head_shoulders: pattern("Head and shoulders", "headandshoulders"),
  head_shoulders_inverse: pattern(
    "Head and shoulders inverse",
    "headandshouldersinv"
  ),
  horizontal: pattern("Horizontal support or resistance", "horizontal"),
  multiple_bottom: pattern("Multiple bottom", "multiplebottom"),
  multiple_top: pattern("Multiple top", "multipletop"),
  new_highs: {
    kind: "quotes",
    label: "New highs",
    path: "/screener/stocks?v=340&s=ta_newhigh",
  },
  trendline_resistance: pattern("Trendline resistance", "tlresistance"),
  trendline_support: pattern("Trendline support", "tlsupport"),
  triangle_ascending: pattern("Triangle ascending", "wedgeresistance"),
  triangle_descending: pattern("Triangle descending", "wedgesupport"),
  unusual_volume: {
    kind: "quotes",
    label: "Unusual volume",
    path: "/screener/stocks?v=320&s=ta_unusualvolume",
  },
  upgrades: {
    kind: "quotes",
    label: "Upgrades",
    path: "/screener/stocks?v=340&s=n_upgrades",
  },
  wedge: pattern("Wedge", "wedge"),
  wedge_down: pattern("Wedge down", "wedgedown"),
  wedge_up: pattern("Wedge up", "wedgeup"),
} as const satisfies Record<string, FinvizListInfo>;

export type FinvizListId = keyof typeof FINVIZ_LISTS;

export const FINVIZ_LIST_IDS = Object.keys(FINVIZ_LISTS) as [
  FinvizListId,
  ...FinvizListId[],
];

/** The valuation table of all industries, by name. robots.txt has no rule against /groups. */
export const FINVIZ_INDUSTRIES_PATH = "/groups?g=industry&v=120&o=name";

/** A stored list younger than this is returned without a request: lists change during the day. */
export const FINVIZ_LIST_FRESH_HOURS = 1;
/** Rows of one list. Finviz gives 5, or 12 for a chart pattern. */
export const FINVIZ_MAX_LIST_ROWS = 100;
export const FINVIZ_MAX_INDUSTRIES = 200;

const text = (max: number) => z.string().min(1).max(max);
/** Text as Finviz shows it; "" when Finviz has none. */
const cell = z.string().max(200);
const amount = z.number().nullable();

export const FinvizListRowSchema = z.object({
  /** Newest analyst actions of the stock; empty when the page has none. */
  analystActions: z
    .array(
      z.object({
        action: cell,
        /** As Finviz writes it: "12/24/2026". */
        date: cell,
        firm: cell,
        /** "Buy → Hold". */
        rating: cell,
      })
    )
    .max(5),
  averageVolume: amount,
  /** Percent change of the last session. */
  change: amount,
  country: cell,
  exchange: cell,
  industry: cell,
  /** USD. */
  marketCap: amount,
  name: cell,
  price: amount,
  ticker: z.string().regex(/^[A-Z][A-Z0-9-]{0,11}$/u),
  volume: amount,
});

export const FinvizListDetailSchema = z.object({
  /** The first names of the list, in the order of Finviz. */
  rows: z.array(FinvizListRowSchema).max(FINVIZ_MAX_LIST_ROWS),
  /** Names on the whole list. */
  total: z.int().min(0),
});

export const FinvizIndustryRowSchema = z.object({
  /** Percent change of the last session. */
  change: amount,
  /** EPS growth per year in percent, analysts' estimate. */
  epsNext5Y: amount,
  /** EPS growth per year in percent. */
  epsPast5Y: amount,
  forwardPe: amount,
  /** USD. */
  marketCap: amount,
  name: text(100),
  pb: amount,
  /** Price to cash per share. */
  pc: amount,
  pe: amount,
  peg: amount,
  pfcf: amount,
  ps: amount,
  /** Sales growth per year in percent. */
  salesPast5Y: amount,
  volume: amount,
});

export const FinvizIndustriesDetailSchema = z.object({
  rows: z.array(FinvizIndustryRowSchema).max(FINVIZ_MAX_INDUSTRIES),
});

export const FinvizListInputSchema = z.object({
  list: z.enum(FINVIZ_LIST_IDS),
});

export type FinvizListRow = z.infer<typeof FinvizListRowSchema>;
export type FinvizListDetail = z.infer<typeof FinvizListDetailSchema>;
export type FinvizIndustryRow = z.infer<typeof FinvizIndustryRowSchema>;
export type FinvizIndustriesDetail = z.infer<
  typeof FinvizIndustriesDetailSchema
>;
export type FinvizListInput = z.input<typeof FinvizListInputSchema>;
