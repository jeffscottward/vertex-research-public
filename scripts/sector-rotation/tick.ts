// Sector rotation tick client for the scheduler (user systemd timer, not enabled by default).
// Usage: VERTEX_ORIGIN=https://vertex.example VERTEX_AGENT_API_KEY=... bun run vertex:sector-rotation:tick [--dry-run]
// It calls sectorRotation.collect with an operator agent WRITE key. The procedure reads daily bars for
// SPY and the 11 sector ETFs (IBKR first, Yahoo when IBKR cannot serve all symbols in time), stores
// daily and weekly points and sends one ntfy line per new entry into leading or lagging. --dry-run
// computes and reports only: nothing is stored, recorded or sent. Research only: no orders. The key is
// never printed.
// Optional second route: with VERTEX_ALERT_POST_URL (a loopback chat bot endpoint that takes
// {channel, text}) and VERTEX_ALERT_CHANNEL set, each new alert that the server could not deliver
// (not-configured or failed) is posted there once. The server records an alert once, so a repeat
// run never posts it again. After each post the client records the result on the alert row through
// sectorRotation.recordChatDelivery ("sent" on a 2xx {ok:true} reply, else "failed"). A failed
// write-back is reported but never causes a second post.
// Sector breadth: after the collect and its chat posts (whether or not they succeeded), the client
// calls sectorBreadth.collect with a time budget that keeps the whole run inside the unit's 600 s
// start timeout, and prints one `sector breadth:` line. A breadth failure is a warning on stderr and
// never changes the exit code. --dry-run and VERTEX_SECTOR_BREADTH=off skip the step.

import { z } from "zod";

export type SectorRotationTickIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  post: (url: string, init: RequestInit) => Promise<Response>;
  stdout: Readonly<{ write: (text: string) => unknown }>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
  /** Milliseconds since the epoch (default Date.now); measures the run for the breadth budget. */
  now?: () => number;
}>;

const EnvelopeSchema = z.object({ json: z.unknown().optional() });
const AlertsSchema = z.object({
  alerts: z.array(
    z.object({
      date: z.string(),
      delivery: z.string(),
      line: z.string(),
      symbol: z.string(),
      to: z.string(),
    })
  ),
});

const required = (
  env: SectorRotationTickIo["env"],
  name: "VERTEX_ORIGIN" | "VERTEX_AGENT_API_KEY"
): string => {
  const value = env[name]?.trim();
  if (value === undefined || value === "")
    throw new Error(`${name} is required`);
  return value;
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Names each schema issue by path so a server shape change is easy to find in the job log. */
const unexpectedShape = (
  issues: readonly z.core.$ZodIssue[],
  prefix: readonly PropertyKey[]
): Error => {
  const details = issues
    .slice(0, 5)
    .map((issue) => {
      const path = [...prefix, ...issue.path].map(String).join(".");
      return `${path === "" ? "(root)" : path}: ${issue.message}`;
    })
    .join("; ");
  return new Error(
    `sectorRotation.collect returned an unexpected shape; no alert was read or posted (${details})`
  );
};

type TickAlert = Readonly<{
  date: string;
  delivery: string;
  line: string;
  symbol: string;
  to: string;
}>;

type Api = Readonly<{ origin: string; apiKey: string }>;

const apiOf = (io: SectorRotationTickIo): Api => ({
  apiKey: required(io.env, "VERTEX_AGENT_API_KEY"),
  origin: new URL(required(io.env, "VERTEX_ORIGIN")).origin,
});

// Chat posts and their write-backs run after a collect that may take minutes (IBKR pacing): each gets
// its own bound so a hanging endpoint cannot hold the run until systemd stops it (TimeoutStartSec).
const SIDE_REQUEST_TIMEOUT_MS = 10_000;

const callApi = (
  io: SectorRotationTickIo,
  api: Api,
  procedure: string,
  input: unknown,
  signal?: AbortSignal,
  namespace = "sectorRotation"
): Promise<Response> =>
  io.post(`${api.origin}/api/orpc/${namespace}/${procedure}`, {
    body: JSON.stringify({ json: input }),
    headers: {
      "content-type": "application/json",
      origin: api.origin,
      "x-api-key": api.apiKey,
    },
    method: "POST",
    ...(signal === undefined ? {} : { signal }),
  });

const tick = async (
  io: SectorRotationTickIo
): Promise<Readonly<{ lines: string[]; alerts: TickAlert[] }>> => {
  const response = await callApi(io, apiOf(io), "collect", {
    dryRun: io.argv.includes("--dry-run"),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `sectorRotation.collect returned HTTP ${response.status}: ${text.slice(0, 300)}`
    );
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(
      `sectorRotation.collect returned a body that is not JSON: ${text.slice(0, 300)}`
    );
  }
  // A changed server shape must fail the run: an empty alert list would hide new alerts.
  const envelope = EnvelopeSchema.safeParse(body);
  if (!envelope.success) throw unexpectedShape(envelope.error.issues, []);
  const result = envelope.data.json;
  const parsed = AlertsSchema.safeParse(result);
  if (!parsed.success) throw unexpectedShape(parsed.error.issues, ["json"]);
  const { alerts } = parsed.data;
  return {
    alerts,
    lines: [
      JSON.stringify(result),
      ...alerts.map((alert) => `${alert.line} [${alert.delivery}]`),
    ],
  };
};

/** Records one chat post result on the alert row; true when the server accepted the call. */
const writeBack = async (
  io: SectorRotationTickIo,
  alert: TickAlert,
  delivery: "sent" | "failed"
): Promise<boolean> => {
  let response: Response | undefined;
  let reason = "";
  try {
    response = await callApi(
      io,
      apiOf(io),
      "recordChatDelivery",
      {
        delivery,
        enteredOn: alert.date,
        quadrant: alert.to,
        symbol: alert.symbol,
      },
      AbortSignal.timeout(SIDE_REQUEST_TIMEOUT_MS)
    );
  } catch (error) {
    reason = `: ${messageOf(error)}`;
  }
  if (response?.ok === true) return true;
  io.stderr.write(
    `could not record ${delivery} for ${alert.symbol} ${alert.to} ${alert.date}${response === undefined ? reason : ` (HTTP ${response.status})`}\n`
  );
  return false;
};

/** Posts one alert line to the chat endpoint; returns why it failed, or null when accepted. */
const postChat = async (
  io: SectorRotationTickIo,
  url: string,
  channel: string,
  alert: TickAlert
): Promise<string | null> => {
  let response: Response;
  try {
    response = await io.post(url, {
      body: JSON.stringify({ channel, text: alert.line }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(SIDE_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return messageOf(error);
  }
  if (!response.ok) return `HTTP ${response.status}`;
  const reply: unknown = await response.json().catch(() => null);
  return typeof reply === "object" &&
    reply !== null &&
    "ok" in reply &&
    reply.ok === true
    ? null
    : 'reply was not {"ok":true}';
};

/**
 * Posts each undelivered alert line to the chat endpoint once and records the result. Returns how
 * many posts failed and how many write-backs failed.
 */
const forward = async (
  io: SectorRotationTickIo,
  alerts: readonly TickAlert[]
): Promise<Readonly<{ failed: number; unrecorded: number }>> => {
  const url = io.env["VERTEX_ALERT_POST_URL"]?.trim() ?? "";
  const channel = io.env["VERTEX_ALERT_CHANNEL"]?.trim() ?? "";
  if (url === "" || channel === "") return { failed: 0, unrecorded: 0 };
  let failed = 0;
  let unrecorded = 0;
  for (const alert of alerts) {
    if (alert.delivery !== "not-configured" && alert.delivery !== "failed")
      continue;
    const failure = await postChat(io, url, channel, alert);
    const sent = failure === null;
    if (sent) io.stdout.write(`posted to ${channel}\n`);
    else {
      failed += 1;
      io.stderr.write(
        `could not post ${alert.symbol} ${alert.to} ${alert.date} to chat: ${failure}\n`
      );
    }
    if (!(await writeBack(io, alert, sent ? "sent" : "failed")))
      unrecorded += 1;
  }
  return { failed, unrecorded };
};

/** The unit's start timeout (600 s) minus a 60 s margin: the run must end before it. */
const RUN_LIMIT_MS = 540_000;
const BREADTH_MAX_BUDGET_MS = 240_000;
/** Below this much time left the breadth step is skipped; the evening's second run fills in. */
const BREADTH_MIN_LEFT_MS = 60_000;
/** The server may finish requests in flight and store their rows after its budget. */
const BREADTH_TIMEOUT_MARGIN_MS = 30_000;

const BreadthSchema = z.object({
  json: z.object({
    failed: z.number(),
    fetched: z.number(),
    membership: z.object({
      reason: z.string().nullable(),
      status: z.string(),
    }),
    notReached: z.number(),
    requested: z.number(),
    rowsInserted: z.number(),
    status: z.string(),
    targetSession: z.string(),
    throttled: z.boolean(),
    timeouts: z.number(),
  }),
});

/** Runs sectorBreadth.collect and prints one line; every failure is a warning (stderr). */
const breadth = async (
  io: SectorRotationTickIo,
  startedAt: number,
  now: () => number
): Promise<void> => {
  if (
    io.argv.includes("--dry-run") ||
    io.env["VERTEX_SECTOR_BREADTH"]?.trim().toLowerCase() === "off"
  )
    return;
  const left = RUN_LIMIT_MS - (now() - startedAt);
  if (left < BREADTH_MIN_LEFT_MS) {
    io.stdout.write(
      `sector breadth: skipped, ${Math.max(0, Math.round(left / 1000))} s left in this run\n`
    );
    return;
  }
  const budgetMs = Math.min(BREADTH_MAX_BUDGET_MS, left);
  try {
    const response = await callApi(
      io,
      apiOf(io),
      "collect",
      { budgetMs },
      AbortSignal.timeout(budgetMs + BREADTH_TIMEOUT_MARGIN_MS),
      "sectorBreadth"
    );
    const text = await response.text();
    if (!response.ok)
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
    const parsed = BreadthSchema.safeParse(JSON.parse(text));
    if (!parsed.success)
      throw new Error(
        `unexpected shape (${parsed.error.issues
          .slice(0, 5)
          .map(
            (issue) => `${issue.path.map(String).join(".")}: ${issue.message}`
          )
          .join("; ")})`
      );
    io.stdout.write(`sector breadth: ${JSON.stringify(parsed.data.json)}\n`);
  } catch (error) {
    io.stderr.write(`sector breadth: warning: ${messageOf(error)}\n`);
  }
};

/** Runs the sector rotation collection, then sector breadth; returns the collection's exit code. */
const collectRotation = async (io: SectorRotationTickIo): Promise<number> => {
  try {
    const { alerts, lines } = await tick(io);
    for (const line of lines) io.stdout.write(`${line}\n`);
    const { failed, unrecorded } = await forward(io, alerts);
    if (failed > 0)
      throw new Error(`${failed} alert line(s) could not be posted to chat`);
    if (unrecorded > 0)
      throw new Error(
        `${unrecorded} chat delivery result(s) could not be recorded (lines were posted once; not reposted)`
      );
    return 0;
  } catch (error) {
    io.stderr.write(`sector rotation tick failed: ${messageOf(error)}\n`);
    return 1;
  }
};

const EnqueueSchema = z.object({
  json: z.object({
    deduplicated: z.boolean(),
    job: z.object({
      id: z.string(),
      status: z.string(),
    }),
  }),
});

/** Enqueues a background sector_rotation job (chaining sector_breadth unless disabled) in <50 ms. */
const enqueueRotation = async (io: SectorRotationTickIo): Promise<number> => {
  try {
    const chainBreadth =
      io.env["VERTEX_SECTOR_BREADTH"]?.trim().toLowerCase() !== "off";
    const response = await callApi(
      io,
      apiOf(io),
      "enqueue",
      { chainBreadth, collector: "sector_rotation" },
      AbortSignal.timeout(SIDE_REQUEST_TIMEOUT_MS),
      "collectorJobs"
    );
    const text = await response.text();
    if (!response.ok)
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
    const parsed = EnqueueSchema.safeParse(JSON.parse(text));
    if (!parsed.success)
      throw new Error("collectorJobs.enqueue returned an unexpected shape");
    const { deduplicated, job } = parsed.data.json;
    io.stdout.write(
      `enqueued sector_rotation job=${job.id} status=${job.status} deduplicated=${String(deduplicated)} chainBreadth=${String(chainBreadth)}\n`
    );
    return 0;
  } catch (error) {
    io.stderr.write(`sector rotation enqueue failed: ${messageOf(error)}\n`);
    return 1;
  }
};

/** Runs one collection and the breadth step; returns the collection's exit code (0 on success). */
export const runSectorRotationTick = async (
  io: SectorRotationTickIo
): Promise<number> => {
  const unknown = io.argv.filter(
    (argument) => argument !== "--dry-run" && argument !== "--enqueue"
  );
  if (unknown.length > 0) {
    io.stderr.write(
      `sector rotation tick failed: unknown argument: ${unknown.join(" ")}\n`
    );
    return 1;
  }
  const enqueueMode =
    io.argv.includes("--enqueue") ||
    io.env["VERTEX_COLLECTOR_ENQUEUE"]?.trim() === "1";
  if (enqueueMode && !io.argv.includes("--dry-run")) {
    return await enqueueRotation(io);
  }
  const now = io.now ?? Date.now;
  const startedAt = now();
  const code = await collectRotation(io);
  await breadth(io, startedAt, now);
  return code;
};
