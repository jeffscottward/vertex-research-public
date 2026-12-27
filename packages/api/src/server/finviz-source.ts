import type { FinvizStockDetail } from "../contracts/finviz.ts";
import {
  FINVIZ_INDUSTRIES_PATH,
  FINVIZ_LISTS,
  type FinvizIndustriesDetail,
  type FinvizListDetail,
  type FinvizListId,
} from "../contracts/finviz-lists.ts";
import type { FinvizPageResult } from "../finviz/finviz-html.ts";
import { parseFinvizIndustriesPage } from "../finviz/finviz-industries-page.ts";
import { parseFinvizListPage } from "../finviz/finviz-list-page.ts";
import { parseFinvizStockPage } from "../finviz/finviz-page.ts";
import { readCappedText } from "./portfolio-monitor.ts";

// Port for the Finviz detail of one symbol, the ready-made lists and the industry table, and its
// adapter for the free public pages (one GET, no account, no cookie). After a refusal the adapter
// says how long to pause; it never changes its user agent, follows a redirect or tries another way
// to get the page. robots.txt allows /stock, /groups and each list address by name (checked
// 2026-12-27): never add a filter, an order or a page number to a list address.
// See: docs/vertex-rebuild/designs/finviz-source/design.md and finviz-lists/design.md.

export type FinvizReadResult<T = FinvizStockDetail> =
  | Readonly<{ type: "detail"; detail: T }>
  | Readonly<{ type: "not_covered" }>
  /** The answer for this symbol or page is not in the known form. */
  | Readonly<{ type: "unreadable" }>
  /** The source refused or failed: nothing may be read for `pauseMs`. */
  | Readonly<{ type: "refused"; reason: string; pauseMs: number }>;

export type FinvizSource = Readonly<{
  /** Key of the request gate and of stored copies. */
  id: string;
  /** The source as the page names it. */
  label: string;
  read: (ticker: string) => Promise<FinvizReadResult>;
  readIndustries: () => Promise<FinvizReadResult<FinvizIndustriesDetail>>;
  readList: (list: FinvizListId) => Promise<FinvizReadResult<FinvizListDetail>>;
}>;

export type FinvizFetch = (
  input: string,
  init: RequestInit
) => Promise<Response>;

/** Limit of one read, headers and body together. */
export const FINVIZ_READ_TIMEOUT_MS = 10_000;

const USER_AGENT = "VertexResearch/1.0 (personal research reader)";
const MAX_BYTES = 2 * 1024 * 1024;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const REFUSED_STATUSES: ReadonlySet<number> = new Set([401, 403, 451]);

class BodyTooLargeError extends Error {}

/** Public page of a symbol, also shown as a link. */
export const finvizStockUrl = (ticker: string): string =>
  `https://finviz.com/stock?t=${encodeURIComponent(ticker)}`;

/** Public page of a ready-made list, also shown as a link. */
export const finvizListUrl = (list: FinvizListId): string =>
  `https://finviz.com${FINVIZ_LISTS[list].path}`;

/** Public page of the industry table, also shown as a link. */
export const FINVIZ_INDUSTRIES_URL = `https://finviz.com${FINVIZ_INDUSTRIES_PATH}`;

/** Retry-After in seconds or as a date, kept between 1 hour and 24 hours. */
const retryAfterMs = (header: string | null, now: number): number => {
  const value = header ?? "";
  const seconds = Number(value);
  const wait = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - now;
  return Math.min(DAY_MS, Math.max(HOUR_MS, Number.isNaN(wait) ? 0 : wait));
};

type Failure = Exclude<FinvizReadResult, Readonly<{ type: "detail" }>>;

const refused = (reason: string, pauseMs: number): Failure => ({
  pauseMs,
  reason,
  type: "refused",
});

/** One page to read: its address, what it is called in a reason, and how it is read. */
type Page<T> = Readonly<{
  url: string;
  name: string;
  /** The paths where a redirect is a fact about this page. Every other redirect is a refusal. */
  isMoved: (pathname: string) => boolean;
  parse: (html: string) => FinvizPageResult<T>;
}>;

const isInside =
  (root: string) =>
  (pathname: string): boolean =>
    pathname === root || pathname.startsWith(`${root}/`);

const redirectResult = (
  location: string | null,
  isMoved: Page<unknown>["isMoved"]
): Failure => {
  const target = URL.parse(location ?? "", "https://finviz.com/");
  return target?.hostname === "finviz.com" && isMoved(target.pathname)
    ? { type: "unreadable" }
    : refused("Finviz sent the reader to another page", DAY_MS);
};

const readBody = async <T>(
  response: Response,
  { name, parse }: Page<T>
): Promise<FinvizReadResult<T>> => {
  const html = await readCappedText(
    response,
    MAX_BYTES,
    (message) => new BodyTooLargeError(message)
  );
  const page = parse(html);
  return page.type === "other_page"
    ? refused(`Finviz did not send ${name}`, DAY_MS)
    : page;
};

const statusResult = (
  response: Response,
  isMoved: Page<unknown>["isMoved"],
  now: number
): Failure | null => {
  const { status } = response;
  if (status === 200) return null;
  if (status === 404) return { type: "not_covered" };
  if (status >= 300 && status < 400)
    return redirectResult(response.headers.get("location"), isMoved);
  if (status === 429)
    return refused(
      "Finviz refused the request (HTTP 429)",
      retryAfterMs(response.headers.get("retry-after"), now)
    );
  if (REFUSED_STATUSES.has(status))
    return refused(`Finviz refused the request (HTTP ${status})`, DAY_MS);
  return refused(`Finviz answered HTTP ${status}`, 10 * MINUTE_MS);
};

const readPage = async <T>(
  doFetch: FinvizFetch,
  page: Page<T>
): Promise<FinvizReadResult<T>> => {
  try {
    const response = await doFetch(page.url, {
      headers: { accept: "text/html", "user-agent": USER_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(FINVIZ_READ_TIMEOUT_MS),
    });
    const result = statusResult(response, page.isMoved, Date.now());
    if (result === null) return await readBody(response, page);
    // The status is the answer: a connection that breaks now does not change it.
    await response.body?.cancel().catch(() => undefined);
    return result;
  } catch (error) {
    if (error instanceof BodyTooLargeError) return { type: "unreadable" };
    return refused("Finviz did not answer", 10 * MINUTE_MS);
  }
};

export const createFinvizPageSource = (
  doFetch: FinvizFetch = (input, init) => globalThis.fetch(input, init)
): FinvizSource => ({
  id: "finviz_page",
  label: "Finviz public page",
  read: (ticker) =>
    readPage(doFetch, {
      name: "a stock page",
      parse: (html) => parseFinvizStockPage(html, ticker),
      isMoved: (pathname) => pathname === "/stock",
      url: finvizStockUrl(ticker),
    }),
  readIndustries: () =>
    readPage(doFetch, {
      name: "the industry page",
      parse: parseFinvizIndustriesPage,
      isMoved: isInside("/groups"),
      url: FINVIZ_INDUSTRIES_URL,
    }),
  readList: (list) =>
    readPage(doFetch, {
      name: "a list page",
      parse: (html) => parseFinvizListPage(html, list),
      isMoved: isInside("/screener"),
      url: finvizListUrl(list),
    }),
});
