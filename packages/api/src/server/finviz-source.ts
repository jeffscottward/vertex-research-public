import type { FinvizStockDetail } from "../contracts/finviz.ts";
import { parseFinvizStockPage } from "../finviz/finviz-page.ts";
import { readCappedText } from "./portfolio-monitor.ts";

// Port for the Finviz detail of one symbol, and its adapter for the free public page (one GET, no
// account, no cookie). After a refusal the adapter says how long to pause; it never changes its
// user agent, follows a redirect or tries another way to get the page. robots.txt allows /stock
// (checked 2026-12-27). See: docs/vertex-rebuild/designs/finviz-source/design.md.

export type FinvizReadResult =
  | Readonly<{ type: "detail"; detail: FinvizStockDetail }>
  | Readonly<{ type: "not_covered" }>
  /** The answer for this symbol is not in the known form. */
  | Readonly<{ type: "unreadable" }>
  /** The source refused or failed: no symbol may be read for `pauseMs`. */
  | Readonly<{ type: "refused"; reason: string; pauseMs: number }>;

export type FinvizStockSource = Readonly<{
  /** Key of the request gate and of stored copies. */
  id: string;
  /** The source as the page names it. */
  label: string;
  read: (ticker: string) => Promise<FinvizReadResult>;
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

/** Retry-After in seconds or as a date, kept between 1 hour and 24 hours. */
const retryAfterMs = (header: string | null, now: number): number => {
  const value = header ?? "";
  const seconds = Number(value);
  const wait = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - now;
  return Math.min(DAY_MS, Math.max(HOUR_MS, Number.isNaN(wait) ? 0 : wait));
};

const refused = (reason: string, pauseMs: number): FinvizReadResult => ({
  pauseMs,
  reason,
  type: "refused",
});

const redirectResult = (location: string | null): FinvizReadResult => {
  const target = URL.parse(location ?? "", "https://finviz.com/");
  return target?.hostname === "finviz.com" && target.pathname === "/stock"
    ? { type: "unreadable" }
    : refused("Finviz sent the reader to another page", DAY_MS);
};

const readPage = async (
  response: Response,
  ticker: string
): Promise<FinvizReadResult> => {
  const html = await readCappedText(
    response,
    MAX_BYTES,
    (message) => new BodyTooLargeError(message)
  );
  const page = parseFinvizStockPage(html, ticker);
  return page.type === "not_a_stock_page"
    ? refused("Finviz did not send a stock page", DAY_MS)
    : page;
};

const statusResult = (
  response: Response,
  now: number
): FinvizReadResult | null => {
  const { status } = response;
  if (status === 200) return null;
  if (status === 404) return { type: "not_covered" };
  if (status >= 300 && status < 400)
    return redirectResult(response.headers.get("location"));
  if (status === 429)
    return refused(
      "Finviz refused the request (HTTP 429)",
      retryAfterMs(response.headers.get("retry-after"), now)
    );
  if (REFUSED_STATUSES.has(status))
    return refused(`Finviz refused the request (HTTP ${status})`, DAY_MS);
  return refused(`Finviz answered HTTP ${status}`, 10 * MINUTE_MS);
};

export const createFinvizPageSource = (
  doFetch: FinvizFetch = (input, init) => globalThis.fetch(input, init)
): FinvizStockSource => ({
  id: "finviz_page",
  label: "Finviz public page",
  read: async (ticker) => {
    try {
      const response = await doFetch(finvizStockUrl(ticker), {
        headers: { accept: "text/html", "user-agent": USER_AGENT },
        redirect: "manual",
        signal: AbortSignal.timeout(FINVIZ_READ_TIMEOUT_MS),
      });
      const result = statusResult(response, Date.now());
      if (result === null) return await readPage(response, ticker);
      // The status is the answer: a connection that breaks now does not change it.
      await response.body?.cancel().catch(() => undefined);
      return result;
    } catch (error) {
      if (error instanceof BodyTooLargeError) return { type: "unreadable" };
      return refused("Finviz did not answer", 10 * MINUTE_MS);
    }
  },
});
