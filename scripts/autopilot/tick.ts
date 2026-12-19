// Autopilot tick client for the scheduler (user systemd timer on the research host).
// Usage: VERTEX_ORIGIN=http://vertex.localhost VERTEX_AGENT_API_KEY=... bun run vertex:autopilot:tick [-- <campaign id>]
// It calls autopilot.campaigns.tick with an operator agent WRITE key. Each running campaign then
// breeds and gates strategy candidates for one time slice on stored bars (research only). On HTTP
// 429 (TOO_MANY_REQUESTS), HTTP 5xx (including 503 DATABASE_CAPACITY, 502, 504), and transient
// network errors the client retries with bounded jittered exponential backoff and Retry-After
// handling inside a quiet-window-safe budget. When a transient error persists past the tick budget,
// the client logs a redacted warning and exits 0 so the next minute's timer tick retries without
// placing the oneshot unit into a failed systemd state; the key is never printed.

import {
  type BackoffPolicy,
  format429RetryLog,
  formatHttpError,
  isTransientHttpStatus,
  postWith429Backoff,
  sanitizeErrorText,
  TransientNetworkError,
} from "../lib/http-429-backoff.ts";

export type AutopilotTickIo = Readonly<{
  backoff?: Partial<BackoffPolicy> | undefined;
  env: Readonly<Record<string, string | undefined>>;
  monotonicNow?: (() => number) | undefined;
  now?: (() => number) | undefined;
  post: (url: string, init: RequestInit) => Promise<Response>;
  random?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  stdout: Readonly<{ write: (text: string) => unknown }>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
}>;

const required = (
  env: AutopilotTickIo["env"],
  name: "VERTEX_ORIGIN" | "VERTEX_AGENT_API_KEY"
): string => {
  const value = env[name]?.trim();
  if (value === undefined || value === "")
    throw new Error(`${name} is required`);
  return value;
};

/** Runs one tick and returns the process exit code (0 on success). */
export const runAutopilotTick = async (
  argv: readonly string[],
  io: AutopilotTickIo
): Promise<number> => {
  let apiKey = "";
  try {
    const parsedOrigin = new URL(required(io.env, "VERTEX_ORIGIN"));
    if (
      parsedOrigin.protocol !== "http:" &&
      parsedOrigin.protocol !== "https:"
    ) {
      throw new Error("VERTEX_ORIGIN must use http or https");
    }
    const origin = parsedOrigin.origin;
    apiKey = required(io.env, "VERTEX_AGENT_API_KEY");
    // Validate header syntax before entering the retry loop so malformed keys fail fast (exit 1).
    const headers = Object.fromEntries(
      new Headers({
        "content-type": "application/json",
        origin,
        "x-api-key": apiKey,
      }).entries()
    );
    const [id] = argv;
    const result = await postWith429Backoff(
      io.post,
      `${origin}/api/orpc/autopilot/campaigns/tick`,
      {
        body: JSON.stringify({ json: id === undefined ? {} : { id } }),
        headers,
        method: "POST",
      },
      {
        backoff: io.backoff,
        monotonicNow: io.monotonicNow,
        now: io.now,
        onRetry: (event) => {
          io.stderr.write(`${format429RetryLog("autopilot tick", event)}\n`);
        },
        random: io.random,
        retry5xx: true,
        retryNetworkErrors: true,
        sleep: io.sleep,
      }
    );
    if (!result.response.ok) {
      const errorMessage = formatHttpError("autopilot tick", result, apiKey);
      if (isTransientHttpStatus(result.response.status)) {
        io.stderr.write(
          `autopilot tick deferred (will retry next tick): ${errorMessage}\n`
        );
        return 0;
      }
      throw new Error(errorMessage);
    }
    const body = JSON.parse(result.text) as { json?: unknown };
    io.stdout.write(`${JSON.stringify(body.json ?? null)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof TransientNetworkError) {
      const sanitized = sanitizeErrorText(error.message, apiKey);
      io.stderr.write(
        `autopilot tick deferred (will retry next tick): autopilot tick ${sanitized}\n`
      );
      return 0;
    }
    const raw = error instanceof Error ? error.message : String(error);
    const message = apiKey === "" ? raw : raw.replaceAll(apiKey, "[REDACTED]");
    io.stderr.write(`autopilot tick failed: ${message}\n`);
    return 1;
  }
};
