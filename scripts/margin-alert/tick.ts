// Margin alert tick client for QuantVPS (docs/vertex-rebuild/margin-alert.md).
// Usage: VERTEX_ORIGIN=https://vertex.example VERTEX_AGENT_API_KEY=... \
//   bun run vertex:margin-alert:tick [--dry-run]
// Calls marginAlert.check with an operator agent WRITE key. The server reads the portfolio snapshot,
// decides and sends ntfy. When ntfy did not deliver, this client posts the message once to
// VERTEX_ALERT_POST_URL and acknowledges it through marginAlert.recordChat. Read-only for the
// account: no order, arming or risk change. The key is never printed.

import { z } from "zod";

export type MarginAlertTickIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  post: (url: string, init: RequestInit) => Promise<Response>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
  stdout: Readonly<{ write: (text: string) => unknown }>;
}>;

// The server reads the snapshot (15 s at most) and then sends ntfy (10 s at most).
const CHECK_TIMEOUT_MS = 40_000;
const SIDE_REQUEST_TIMEOUT_MS = 10_000;

const MessageSchema = z.object({
  body: z.string(),
  kind: z.enum(["alert", "recovery"]),
  title: z.string(),
});
const CheckReplySchema = z.object({
  action: z.string(),
  dataState: z.string(),
  delivery: z.string().nullable(),
  marginUseComplete: z.boolean(),
  marginUseLevel: z.string().nullable(),
  marginUsePct: z.number().nullable(),
  pendingChat: MessageSchema.extend({ eventId: z.string() }).nullable(),
  plannedAlert: MessageSchema.nullable(),
});
const ChatReplySchema = z.object({ committed: z.boolean() });

const required = (io: MarginAlertTickIo, name: string): string => {
  const value = io.env[name]?.trim() ?? "";
  if (value === "") throw new Error(`${name} is required`);
  return value;
};

const callApi = async <T>(
  io: MarginAlertTickIo,
  procedure: "check" | "recordChat",
  input: unknown,
  schema: z.ZodType<T>,
  timeoutMs: number
): Promise<T> => {
  const { origin, protocol } = new URL(required(io, "VERTEX_ORIGIN"));
  if (protocol !== "https:" && protocol !== "http:")
    throw new Error("VERTEX_ORIGIN must use http or https");
  const response = await io.post(
    `${origin}/api/orpc/marginAlert/${procedure}`,
    {
      body: JSON.stringify({ json: input }),
      headers: {
        "content-type": "application/json",
        origin,
        "x-api-key": required(io, "VERTEX_AGENT_API_KEY"),
      },
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
    }
  );
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `marginAlert.${procedure} returned HTTP ${response.status}: ${text.slice(0, 300)}`
    );
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const parsed = z.object({ json: schema }).safeParse(body);
  if (!parsed.success)
    throw new Error(
      `marginAlert.${procedure} returned an unexpected reply: ${text.slice(0, 300)}`
    );
  return parsed.data.json;
};

/** Posts to the chat bridge; an error means that nobody confirmed the message. */
const postChat = async (io: MarginAlertTickIo, text: string): Promise<void> => {
  const url = required(io, "VERTEX_ALERT_POST_URL");
  const channel = required(io, "VERTEX_ALERT_CHANNEL");
  const response = await io.post(url, {
    body: JSON.stringify({ channel, text }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(SIDE_REQUEST_TIMEOUT_MS),
  });
  const reply = z
    .object({ ok: z.literal(true) })
    .safeParse(await response.json().catch(() => null));
  if (!(response.ok && reply.success))
    throw new Error(`chat post was not accepted (HTTP ${response.status})`);
};

const useText = (reply: z.infer<typeof CheckReplySchema>): string => {
  const { marginUseComplete, marginUseLevel, marginUsePct } = reply;
  // A level without a percentage: a margin requirement and no equity behind it.
  if (marginUsePct === null)
    return marginUseLevel === null ? "unknown" : "above-equity";
  return `${marginUseComplete ? "" : "at-least-"}${marginUsePct.toFixed(1)}%`;
};

/** Exit codes: 0 checked (and delivered when needed), 1 failed, 2 unknown argument. */
export const runMarginAlertTick = async (
  io: MarginAlertTickIo
): Promise<number> => {
  const unknown = io.argv.filter((argument) => argument !== "--dry-run");
  if (unknown.length > 0) {
    io.stderr.write(
      `margin alert tick usage error: unknown argument: ${unknown.join(" ")}\n`
    );
    return 2;
  }
  const dryRun = io.argv.includes("--dry-run");
  try {
    const reply = await callApi(
      io,
      "check",
      { dryRun },
      CheckReplySchema,
      CHECK_TIMEOUT_MS
    );
    io.stdout.write(
      `margin-alert${dryRun ? " (dry-run)" : ""}: use=${useText(reply)} data=${reply.dataState} action=${reply.action} delivery=${reply.delivery ?? "none"}\n`
    );
    if (dryRun && reply.plannedAlert !== null)
      io.stdout.write(
        `planned ${reply.plannedAlert.kind}: ${reply.plannedAlert.title}\n${reply.plannedAlert.body}\n`
      );
    const chat = reply.pendingChat;
    if (chat === null) return 0;
    // Not acknowledged when the post fails: the message stays pending and the next tick retries it.
    await postChat(io, `**${chat.title}**\n${chat.body}`);
    const { committed } = await callApi(
      io,
      "recordChat",
      { delivery: "sent", eventId: chat.eventId },
      ChatReplySchema,
      SIDE_REQUEST_TIMEOUT_MS
    );
    if (!committed)
      throw new Error(
        "chat delivery was not recorded (a newer check replaced it); the next tick may repeat the message"
      );
    return 0;
  } catch (error) {
    io.stderr.write(
      `margin alert tick failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
};
