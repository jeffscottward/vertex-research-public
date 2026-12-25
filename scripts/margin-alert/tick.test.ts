import { describe, expect, it } from "vitest";

import { runMarginAlertTick } from "./tick.ts";

const KEY = "dfk_margin_secret";
const CHAT_URL = "http://127.0.0.1:47821/post";
const ENV = {
  VERTEX_AGENT_API_KEY: KEY,
  VERTEX_ALERT_CHANNEL: "alerts",
  VERTEX_ALERT_POST_URL: CHAT_URL,
  VERTEX_ORIGIN: "https://vertex.domain.test/extra",
};
const MESSAGE = { body: "Body", kind: "alert", title: "Title" };
const checkReply = (overrides: Record<string, unknown> = {}) => ({
  action: "noop",
  dataState: "fresh",
  delivery: null,
  marginUseComplete: true,
  marginUseLevel: "ok",
  marginUsePct: 12.34,
  pendingChat: null,
  plannedAlert: null,
  ...overrides,
});
const PENDING = checkReply({
  action: "alert",
  delivery: "failed",
  pendingChat: { ...MESSAGE, eventId: "e1" },
});
const reply = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
  });

const run = async (options: {
  argv?: string[];
  chat?: () => Response;
  check?: () => Response;
  env?: Record<string, string | undefined>;
  record?: () => Response;
}) => {
  const calls: { body: unknown; init: RequestInit; url: string }[] = [];
  let stderr = "";
  let stdout = "";
  const code = await runMarginAlertTick({
    argv: options.argv ?? [],
    env: options.env ?? ENV,
    post: async (url, init) => {
      calls.push({ body: JSON.parse(String(init.body)), init, url });
      if (url === CHAT_URL)
        return (options.chat ?? (() => reply({ ok: true })))();
      if (url.endsWith("/recordChat"))
        return (
          options.record ?? (() => reply({ json: { committed: true } }))
        )();
      return (options.check ?? (() => reply({ json: checkReply() })))();
    },
    stderr: { write: (text) => (stderr += text) },
    stdout: { write: (text) => (stdout += text) },
  });
  expect(stdout + stderr).not.toContain(KEY);
  return { calls, code, stderr, stdout };
};

describe("runMarginAlertTick", () => {
  it("checks once with the write key and prints one line", async () => {
    const { calls, code, stdout } = await run({});
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://vertex.domain.test/api/orpc/marginAlert/check"
    );
    expect(calls[0]?.body).toEqual({ json: { dryRun: false } });
    expect(calls[0]?.init.headers).toMatchObject({ "x-api-key": KEY });
    expect(stdout).toBe(
      "margin-alert: use=12.3% data=fresh action=noop delivery=none\n"
    );
  });

  it("marks a use that is only a lowest possible value", async () => {
    const check = () =>
      reply({ json: checkReply({ marginUseComplete: false }) });
    expect((await run({ check })).stdout).toContain("use=at-least-12.3% ");
  });

  it("does not log a critical use without equity as missing", async () => {
    const check = () =>
      reply({
        json: checkReply({ marginUseLevel: "critical", marginUsePct: null }),
      });
    expect((await run({ check })).stdout).toContain("use=above-equity ");
  });

  it("prints the planned message in a dry run", async () => {
    const { calls, stdout } = await run({
      argv: ["--dry-run"],
      check: () =>
        reply({
          json: checkReply({
            action: "alert",
            delivery: "dry-run",
            marginUseLevel: null,
            marginUsePct: null,
            plannedAlert: MESSAGE,
          }),
        }),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ json: { dryRun: true } });
    expect(stdout).toContain("use=unknown");
    expect(stdout).toContain("planned alert: Title\nBody");
  });

  it("posts an undelivered alert to chat and records it", async () => {
    const { calls, code } = await run({
      check: () => reply({ json: PENDING }),
    });
    expect(code).toBe(0);
    expect(calls.slice(1).map((call) => call.body)).toEqual([
      { channel: "alerts", text: "**Title**\nBody" },
      { json: { delivery: "sent", eventId: "e1" } },
    ]);
  });

  it.each([
    ["HTTP error", () => reply({ ok: true }, 500)],
    ["refusal", () => reply({ ok: false })],
    ["non-JSON reply", () => reply("no")],
  ])("does not record a chat post that failed: %s", async (_name, chat) => {
    const { calls, code, stderr } = await run({
      chat,
      check: () => reply({ json: PENDING }),
    });
    expect(code).toBe(1);
    expect(stderr).toContain("chat post was not accepted");
    expect(calls).toHaveLength(2);
  });

  it("fails without a chat route and when the acknowledgement is not committed", async () => {
    const { VERTEX_ALERT_CHANNEL: _channel, ...noChannel } = ENV;
    const check = () => reply({ json: PENDING });
    expect((await run({ check, env: noChannel })).stderr).toContain(
      "VERTEX_ALERT_CHANNEL is required"
    );
    const lost = await run({
      check,
      record: () => reply({ json: { committed: false } }),
    });
    expect(lost.code).toBe(1);
    expect(lost.stderr).toContain("was not recorded");
  });

  it.each([
    ["HTTP 503", () => reply("down", 503), "HTTP 503: down"],
    ["non-JSON", () => reply("<html>"), "unexpected reply"],
    ["wrong shape", () => reply({ json: {} }), "unexpected reply"],
    [
      "transport error",
      () => {
        throw "offline";
      },
      "offline",
    ],
  ])("exits 1 on a failed check: %s", async (_name, check, text) => {
    const { code, stderr } = await run({ check });
    expect(code).toBe(1);
    expect(stderr).toContain(text);
  });

  it("rejects bad settings and arguments before any request", async () => {
    const badOrigin = await run({
      env: { ...ENV, VERTEX_ORIGIN: "ftp://vertex.test" },
    });
    expect(badOrigin.stderr).toContain("must use http or https");
    expect((await run({ env: {} })).stderr).toContain(
      "VERTEX_ORIGIN is required"
    );
    const usage = await run({ argv: ["--now"] });
    expect(usage.code).toBe(2);
    expect(usage.calls).toEqual([]);
  });
});
