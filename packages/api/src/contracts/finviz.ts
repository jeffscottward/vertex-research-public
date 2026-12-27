import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  FINVIZ_LIST_IDS,
  FinvizIndustriesDetailSchema,
  FinvizListDetailSchema,
  FinvizListInputSchema,
} from "./finviz-lists.ts";
import { OptionsChainSymbolSchema } from "./options-chain.ts";

// Finviz detail of one symbol (finviz.stock), shown on the Finviz tab of /stock/<SYMBOL>.
// The server reads one public Finviz page on demand and keeps the parsed fields in Postgres.
// Finviz data is licensed for personal use: operator sessions only, never a guest or an API key.
// Research only: no value here is an input of a score, a size or an order.
// finviz.list and finviz.industries read the list and group pages the same way: finviz-lists.ts.
// See: docs/vertex-rebuild/designs/finviz-source/design.md.

/** A stored copy younger than this is returned without a request to Finviz. */
export const FINVIZ_FRESH_HOURS = 6;
/** Cells of the Finviz grid that one stock or ETF may have. */
export const FINVIZ_MAX_FIELDS = 120;
/** Newest points of one series: more labels than this do not fit under a chart. */
export const FINVIZ_MAX_POINTS = 12;

/** Optional parts of the page, named in `unreadParts` when they are there but cannot be read. */
export const FINVIZ_PARTS = [
  "analystActions",
  "financials",
  "funds",
  "heldBy",
  "insiderTrades",
  "managers",
  "peers",
] as const;
export type FinvizPart = (typeof FINVIZ_PARTS)[number];

const text = (max: number) => z.string().min(1).max(max);
/** Text as Finviz shows it; "" when the cell is empty on the page. */
const cell = z.string().max(300);
const timestamp = z.iso.datetime({ offset: true });
const ticker = z.string().regex(/^[A-Z][A-Z0-9-]{0,11}$/u);

export const FinvizFieldSchema = z.object({
  /** The explanation Finviz shows for the label, for example "Price-to-Earnings (ttm)". */
  hint: cell,
  label: text(60),
  value: cell,
});

const PointSchema = z.object({
  /** "2025", "TTM", "MRQ" or "Q3 '26". */
  period: text(12),
  value: z.number(),
});

export const FinvizSeriesSchema = z.object({
  /** Diluted EPS in dollars. */
  eps: z.array(PointSchema).max(FINVIZ_MAX_POINTS),
  /** Sales in USD millions. */
  sales: z.array(PointSchema).max(FINVIZ_MAX_POINTS),
  /** Shares outstanding in millions. */
  shares: z.array(PointSchema).max(FINVIZ_MAX_POINTS),
});

const HolderSchema = z.object({
  name: text(200),
  percent: z.number(),
});

export const FinvizStockDetailSchema = z.object({
  analystActions: z
    .array(
      z.object({
        action: cell,
        date: cell,
        firm: cell,
        rating: cell,
        target: cell,
      })
    )
    .max(20),
  fields: z.array(FinvizFieldSchema).max(FINVIZ_MAX_FIELDS),
  financials: z
    .object({ annual: FinvizSeriesSchema, quarterly: FinvizSeriesSchema })
    .nullable(),
  /** ETFs that hold the symbol. */
  heldBy: z.array(ticker).max(20),
  holders: z.object({
    funds: z.array(HolderSchema).max(10),
    managers: z.array(HolderSchema).max(10),
  }),
  insiderTrades: z
    .array(
      z.object({
        cost: cell,
        date: cell,
        /** SEC Form 4 on www.sec.gov, or null. */
        filingUrl: z
          .string()
          .regex(/^https:\/\/www\.sec\.gov\/[\w./-]+$/u)
          .max(300)
          .nullable(),
        name: cell,
        relationship: cell,
        shares: cell,
        transaction: cell,
        value: cell,
      })
    )
    .max(20),
  name: text(200),
  peers: z.array(ticker).max(20),
  /** Sector, industry, country, size and exchange (stock), or category, region, size and exchange (ETF). */
  tags: z.array(text(120)).max(8),
  unreadParts: z.array(z.enum(FINVIZ_PARTS)).max(FINVIZ_PARTS.length),
});

export const FinvizStockInputSchema = z.object({
  symbol: OptionsChainSymbolSchema,
});

/** Where an answer comes from. Every Finviz procedure returns these four fields. */
const provenance = {
  fetchedAt: timestamp,
  /** The source as the page names it, for example "Finviz public page". */
  sourceLabel: text(60),
  /** Why an old copy is shown, with the time of the next try. null: the copy is fresh. */
  staleReason: text(300).nullable(),
  /** The public Finviz page that was read. */
  url: z.url(),
};

export const FinvizStockOutputSchema = z.object({
  ...provenance,
  detail: FinvizStockDetailSchema,
  symbol: OptionsChainSymbolSchema,
});

export const FinvizListOutputSchema = z.object({
  ...provenance,
  detail: FinvizListDetailSchema,
  list: z.enum(FINVIZ_LIST_IDS),
});

export const FinvizIndustriesOutputSchema = z.object({
  ...provenance,
  detail: FinvizIndustriesDetailSchema,
});

export type FinvizField = z.infer<typeof FinvizFieldSchema>;
export type FinvizSeries = z.infer<typeof FinvizSeriesSchema>;
export type FinvizStockDetail = z.infer<typeof FinvizStockDetailSchema>;
export type FinvizStockInput = z.input<typeof FinvizStockInputSchema>;
export type FinvizStockOutput = z.infer<typeof FinvizStockOutputSchema>;
export type FinvizListOutput = z.infer<typeof FinvizListOutputSchema>;
export type FinvizIndustriesOutput = z.infer<
  typeof FinvizIndustriesOutputSchema
>;

export const FINVIZ_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  BUSY: { message: "Another Finviz read is running", status: 409 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: {
    message:
      "Finviz has no page for this symbol. It covers stocks and ETFs listed on NYSE, NASDAQ and AMEX.",
    status: 404,
  },
  STORAGE_ERROR: {
    message: "Finviz storage: database request failed; reload to retry",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
  UNAVAILABLE: { message: "Finviz could not be read", status: 503 },
} as const;

const stock = oc
  .errors(FINVIZ_API_ERRORS)
  .route({
    method: "GET",
    operationId: "finviz.stock",
    path: "/finviz/stock",
    summary:
      "Finviz detail of one symbol for research (operator only, read on demand, kept for 6 hours)",
    tags: ["Finviz"],
  })
  .input(FinvizStockInputSchema)
  .output(FinvizStockOutputSchema);

// A list or group page has no "no such symbol" answer.
const { NOT_FOUND: _notFound, ...PAGE_ERRORS } = FINVIZ_API_ERRORS;

const listProcedure = oc
  .errors(PAGE_ERRORS)
  .route({
    method: "GET",
    operationId: "finviz.list",
    path: "/finviz/list",
    summary:
      "First names of one ready-made Finviz list, with its total, for research (operator only, read on demand, kept for 1 hour)",
    tags: ["Finviz"],
  })
  .input(FinvizListInputSchema)
  .output(FinvizListOutputSchema);

const industries = oc
  .errors(PAGE_ERRORS)
  .route({
    method: "GET",
    operationId: "finviz.industries",
    path: "/finviz/industries",
    summary:
      "Finviz valuation and growth of each industry for research (operator only, read on demand, kept for 6 hours)",
    tags: ["Finviz"],
  })
  .output(FinvizIndustriesOutputSchema);

export const finvizContract = {
  industries,
  list: listProcedure,
  stock,
} as const;
