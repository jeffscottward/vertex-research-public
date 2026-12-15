// Scheduled JEV verdict refresh for active Go-Live draft symbols (read + public-bar JEV refresh
// only; never places orders and never reads account value, positions or NLV).
// Usage: VERTEX_ORIGIN=https://vertex.example VERTEX_AGENT_API_KEY=... bun run vertex:jev:tick [--dry-run]
// Flow: (1) GET goLiveDrafts.queue with the operator write key (API keys receive no account data);
// (2) select unique symbols from active drafts (proposed first, then approved), capped at
// JEV_MAX_CALLS_PER_HOUR; (3) POST jevVerdict.refresh for each symbol (public daily price bars
// only). Transient HTTP 502/503/504 or network failures exit 0 so restarts do not open false
// down-unit alerts; usage/config errors exit 2; auth or schema errors exit 1.
import { z } from "zod";

import {
  JEV_MAX_CALLS_PER_HOUR,
  JEV_VERDICT_STATES,
} from "../../packages/api/src/contracts/jev-verdict.ts";

const QUEUE_TIMEOUT_MS = 30_000;
const REFRESH_TIMEOUT_MS = 65_000;
const EXCERPT_CHARS = 300;
const TRANSIENT_STATUSES = new Set([502, 503, 504]);
const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "[::1]", "localhost"];

export type JevRefreshIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
  stdout: Readonly<{ write: (text: string) => unknown }>;
}>;

class UsageError extends Error {}
class TransientError extends Error {}

const QueueEnvelopeSchema = z.looseObject({
  json: z.looseObject({
    drafts: z.array(
      z.looseObject({
        kind: z.string(),
        state: z.string(),
        symbol: z.string().min(1),
      })
    ),
    tradingDay: z.string(),
  }),
});

const RefreshEnvelopeSchema = z.looseObject({
  json: z.looseObject({
    lastFailure: z
      .object({
        code: z.string(),
        message: z.string(),
      })
      .nullable(),
    refreshed: z.boolean(),
    state: z.enum(JEV_VERDICT_STATES),
    symbol: z.string(),
    throttled: z.boolean(),
  }),
});

const redactKey = (text: string, apiKey: string | undefined): string => {
  if (!apiKey) return text;
  const forms = new Set([apiKey, JSON.stringify(apiKey).slice(1, -1)]);
  try {
    forms.add(encodeURIComponent(apiKey));
  } catch {
    // Surrogate-only strings have no URL-encoded form.
  }
  return [...forms]
    .sort((a, b) => b.length - a.length)
    .reduce((out, form) => out.replaceAll(form, "[key hidden]"), text);
};

const excerpt = (text: string, apiKey: string): string =>
  redactKey(text, apiKey).slice(0, EXCERPT_CHARS);

const parseOrigin = (raw: string): string => {
  if (!URL.canParse(raw)) throw new UsageError("VERTEX_ORIGIN must be a URL");
  const url = new URL(raw);
  const schemeError =
    "VERTEX_ORIGIN must be an https URL (http is accepted for 127.0.0.1, ::1 and localhost only)";
  if (!(url.protocol === "https:" || url.protocol === "http:"))
    throw new UsageError(schemeError);
  if (url.username !== "" || url.password !== "")
    throw new UsageError(
      "VERTEX_ORIGIN must not carry a user name or password"
    );
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "")
    throw new UsageError(
      "VERTEX_ORIGIN must be a plain origin without path, query or fragment"
    );
  if (!(raw === url.origin || raw === `${url.origin}/`))
    throw new UsageError(
      `VERTEX_ORIGIN must be written in plain form: ${url.origin}`
    );
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.includes(url.hostname))
    throw new UsageError(schemeError);
  return url.origin;
};

const selectActiveSymbols = (
  drafts: readonly Readonly<{ kind: string; state: string; symbol: string }>[]
): string[] => {
  const proposed = new Set<string>();
  const approved = new Set<string>();
  for (const draft of drafts) {
    if (draft.kind !== "entry") continue;
    const symbol = draft.symbol.trim().toUpperCase();
    if (draft.state === "proposed") proposed.add(symbol);
    else if (draft.state === "approved") approved.add(symbol);
  }
  const ordered = [
    ...[...proposed].sort(),
    ...[...approved].filter((symbol) => !proposed.has(symbol)).sort(),
  ];
  return ordered.slice(0, JEV_MAX_CALLS_PER_HOUR);
};

const sendRequest = async (
  io: JevRefreshIo,
  url: string,
  init: RequestInit,
  name: string,
  apiKey: string,
  timeoutMs: number
): Promise<unknown> => {
  const response = await io
    .fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
    .catch((error: unknown) => {
      throw new TransientError(
        `${name} unreachable: ${error instanceof Error ? error.message : String(error)}`
      );
    });
  const text = await response.text();
  if (TRANSIENT_STATUSES.has(response.status))
    throw new TransientError(
      `${name} returned HTTP ${response.status}: ${excerpt(text, apiKey)}`
    );
  if (!response.ok)
    throw new Error(
      `${name} returned HTTP ${response.status}: ${excerpt(text, apiKey)}`
    );
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${name} returned non-JSON: ${excerpt(text, apiKey)}`);
  }
};

export const runJevRefreshTick = async (io: JevRefreshIo): Promise<number> => {
  const apiKey = io.env["VERTEX_AGENT_API_KEY"]?.trim();
  try {
    const unknown = io.argv.filter((arg) => arg !== "--dry-run");
    if (unknown.length > 0)
      throw new UsageError(`Unknown argument: ${unknown.join(" ")}`);
    const rawOrigin = io.env["VERTEX_ORIGIN"]?.trim();
    if (!(rawOrigin && apiKey))
      throw new UsageError(
        "VERTEX_ORIGIN and VERTEX_AGENT_API_KEY are required"
      );
    const origin = parseOrigin(rawOrigin);
    const dryRun = io.argv.includes("--dry-run");
    const query = encodeURIComponent(JSON.stringify({ json: {} }));
    const queueRaw = await sendRequest(
      io,
      `${origin}/api/orpc/goLiveDrafts/queue?data=${query}`,
      { headers: { origin, "x-api-key": apiKey }, method: "GET" },
      "goLiveDrafts.queue",
      apiKey,
      QUEUE_TIMEOUT_MS
    );
    const queue = QueueEnvelopeSchema.safeParse(queueRaw);
    if (!queue.success)
      throw new Error("goLiveDrafts.queue returned an unexpected shape");
    const symbols = selectActiveSymbols(queue.data.json.drafts);
    if (symbols.length === 0) {
      io.stdout.write(
        `jev refresh ${queue.data.json.tradingDay}: no active Go-Live drafts\n`
      );
      return 0;
    }
    if (dryRun) {
      io.stdout.write(
        `jev refresh ${queue.data.json.tradingDay} (dry-run): ${symbols.join(", ")}\n`
      );
      return 0;
    }
    for (const symbol of symbols) {
      const refreshRaw = await sendRequest(
        io,
        `${origin}/api/orpc/jevVerdict/refresh`,
        {
          body: JSON.stringify({ json: { symbol } }),
          headers: {
            "content-type": "application/json",
            origin,
            "x-api-key": apiKey,
          },
          method: "POST",
        },
        `jevVerdict.refresh(${symbol})`,
        apiKey,
        REFRESH_TIMEOUT_MS
      );
      const parsed = RefreshEnvelopeSchema.safeParse(refreshRaw);
      if (!parsed.success)
        throw new Error(
          `jevVerdict.refresh(${symbol}) returned an unexpected shape`
        );
      const result = parsed.data.json;
      const failure =
        result.lastFailure === null
          ? ""
          : ` failure=${result.lastFailure.code}`;
      io.stdout.write(
        `${result.symbol} ${result.state} refreshed=${result.refreshed} throttled=${result.throttled}${failure}\n`
      );
    }
    return 0;
  } catch (error) {
    const message = redactKey(
      error instanceof Error ? error.message : String(error),
      apiKey
    );
    if (error instanceof TransientError) {
      io.stderr.write(`vertex-jev-refresh: transient failure (${message})\n`);
      return 0;
    }
    io.stderr.write(`vertex-jev-refresh: ${message}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
};
