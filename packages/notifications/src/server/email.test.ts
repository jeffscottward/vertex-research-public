import type {
  NotificationEmailPort,
  NotificationEmailResult,
} from "@darkfactory/email/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationGrant, NotificationMessage } from "./contracts.ts";
import {
  createEmailNotificationAdapter,
  type EmailNotificationConfiguration,
} from "./email.ts";

const grant: NotificationGrant = {
  authenticated: true,
  channel: "email",
  configurationRef: "email-config",
  cooldownMs: 30_000,
  enabled: true,
  expiresAt: 1_700_000_060_000,
  purpose: "research-update",
  recipientKey: "recipient-a",
  recipientRef: "member-a",
  tenantKey: "tenant-a",
};
const message: NotificationMessage = {
  body: "Informational only",
  providerIdempotencyKey: "a".repeat(64),
  title: "Advisory update",
};
const signal = () => new AbortController().signal;
const fixture = () => {
  const send = vi.fn(
    async (): Promise<NotificationEmailResult> => ({ acceptance: "accepted" })
  );
  const port: NotificationEmailPort = { availability: "ready", send };
  const config: EmailNotificationConfiguration = {
    enabled: true,
    port,
    recipientKey: "recipient-a",
    tenantKey: "tenant-a",
    to: "Member@EXAMPLE.TEST",
  };
  const resolveConfiguration = vi.fn(async () => config);
  const adapter = createEmailNotificationAdapter({
    enabled: true,
    resolveConfiguration,
  });
  return { adapter, config, port, resolveConfiguration, send };
};

afterEach(() => {
  vi.useRealTimers();
  return vi.restoreAllMocks();
});

describe("provider-neutral email notification adapter", () => {
  it("stays disabled and does not look up configuration by default", async () => {
    const h = fixture();
    const disabled = createEmailNotificationAdapter({
      resolveConfiguration: h.resolveConfiguration,
    });
    expect(await disabled.prepare(grant, signal())).toEqual({
      status: "disabled",
    });
    expect(h.resolveConfiguration).not.toHaveBeenCalled();
    return expect(h.send).not.toHaveBeenCalled();
  });

  it("prepares without publishing and sends only to the server-resolved recipient", async () => {
    const h = fixture();
    const prepared = await h.adapter.prepare(grant, signal());
    expect(h.send).not.toHaveBeenCalled();
    if (prepared.status !== "ready") throw new Error("fixture unavailable");
    expect(await prepared.send(message, signal())).toEqual({
      acceptance: "accepted",
    });
    return expect(h.send).toHaveBeenCalledWith(
      {
        idempotencyKey: message.providerIdempotencyKey,
        subject: message.title,
        text: message.body,
        to: "Member@example.test",
      },
      expect.any(AbortSignal)
    );
  });

  it("rejects mismatched configuration scope and invalid destinations", async () => {
    for (const change of [
      { recipientKey: "other" },
      { tenantKey: "other" },
      { to: "invalid" },
      { to: "member@example.test\r\nBcc:a@example.test" },
    ]) {
      const h = fixture();
      h.resolveConfiguration.mockResolvedValue({ ...h.config, ...change });
      expect(await h.adapter.prepare(grant, signal())).toEqual({
        status: "unavailable",
      });
      expect(h.send).not.toHaveBeenCalled();
    }
  });

  it("honors configuration and provider readiness without preview fallbacks", async () => {
    const h = fixture();
    h.resolveConfiguration.mockResolvedValueOnce({
      ...h.config,
      enabled: false,
    });
    expect(await h.adapter.prepare(grant, signal())).toEqual({
      status: "disabled",
    });
    h.resolveConfiguration.mockResolvedValueOnce({
      ...h.config,
      port: { ...h.port, availability: "unavailable" },
    });
    expect(await h.adapter.prepare(grant, signal())).toEqual({
      status: "unavailable",
    });
    h.resolveConfiguration.mockResolvedValueOnce({
      ...h.config,
      port: { ...h.port, availability: "disabled" },
    });
    expect(await h.adapter.prepare(grant, signal())).toEqual({
      status: "disabled",
    });
    return expect(h.send).not.toHaveBeenCalled();
  });

  it("never forwards provider fields or exceptions into public outcomes", async () => {
    const h = fixture();
    const prepared = await h.adapter.prepare(grant, signal());
    if (prepared.status !== "ready") throw new Error("fixture unavailable");
    h.send.mockResolvedValueOnce({
      acceptance: "accepted",
      address: "private@example.test",
    } as unknown as NotificationEmailResult);
    expect(await prepared.send(message, signal())).toEqual({
      acceptance: "unknown",
    });
    h.send.mockRejectedValueOnce(
      new Error("private@example.test provider-secret")
    );
    expect(await prepared.send(message, signal())).toEqual({
      acceptance: "unknown",
    });
    return expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("bounds arbitrary injected provider ports with no retry", async () => {
    vi.useFakeTimers();
    const h = fixture();
    h.send.mockImplementation(() => new Promise(() => undefined));
    const adapter = createEmailNotificationAdapter({
      enabled: true,
      resolveConfiguration: h.resolveConfiguration,
      timeoutMs: 20,
    });
    const prepared = await adapter.prepare(grant, signal());
    if (prepared.status !== "ready") throw new Error("fixture unavailable");
    const result = prepared.send(message, signal());
    await vi.advanceTimersByTimeAsync(20);
    expect(await result).toEqual({ acceptance: "unknown" });
    return expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("handles malformed grants, disabled grants, bad timeout, resolver failure, non-string recipient, and aborted send", async () => {
    const h = fixture();
    const adapter = createEmailNotificationAdapter({
      enabled: true,
      resolveConfiguration: h.resolveConfiguration,
    });
    expect(await adapter.prepare(null as never, signal())).toEqual({
      status: "unavailable",
    });
    expect(
      await adapter.prepare({ ...grant, enabled: false }, signal())
    ).toEqual({ status: "disabled" });
    expect(
      await adapter.prepare({ ...grant, channel: "phone" }, signal())
    ).toEqual({ status: "unavailable" });

    const failingAdapter = createEmailNotificationAdapter({
      enabled: true,
      resolveConfiguration: async () => {
        throw new Error("boom");
      },
    });
    expect(await failingAdapter.prepare(grant, signal())).toEqual({
      status: "unavailable",
    });

    const nonStringTo = createEmailNotificationAdapter({
      enabled: true,
      resolveConfiguration: async () =>
        ({
          ...(await h.resolveConfiguration(grant.configurationRef, signal())),
          to: 123,
        }) as never,
    });
    expect(await nonStringTo.prepare(grant, signal())).toEqual({
      status: "unavailable",
    });

    const prepared = await adapter.prepare(grant, signal());
    if (prepared.status !== "ready") throw new Error("fixture unavailable");
    const aborted = new AbortController();
    aborted.abort();
    expect(await prepared.send(message, aborted.signal)).toEqual({
      acceptance: "not-sent",
    });
  });
});
