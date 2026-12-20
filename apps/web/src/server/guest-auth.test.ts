import type { SemanticEvent } from "@darkfactory/observability/port";
import { describe, expect, it, vi } from "vitest";

import { GUEST_AUTH_READ_ONLY_MESSAGE, guardGuestAuth } from "./guest-auth.ts";

// Fictional identities only.
const GUEST_EMAIL = "guest@domain.test";
const ORIGIN = "https://darkfactory.localhost";
const base = `${ORIGIN}/api/auth`;

const setup = (
  path: string,
  sessionRole: string | null,
  options: Readonly<{
    body?: unknown;
    responseBody?: unknown;
    responseStatus?: number;
    rawResponseText?: string;
    sinkFails?: boolean;
  }> = {}
) => {
  const events: SemanticEvent[] = [];
  const run = vi.fn(async () => {
    if (options.rawResponseText !== undefined) {
      return new Response(options.rawResponseText, {
        status: options.responseStatus ?? 200,
      });
    }
    if (options.responseBody !== undefined) {
      return Response.json(options.responseBody, {
        status: options.responseStatus ?? 200,
      });
    }
    return new Response("handled", { status: options.responseStatus ?? 200 });
  });
  const url = URL.canParse(path) ? path : `${base}${path}`;
  const request = new Request(url, {
    headers: { "content-type": "application/json" },
    method: options.body === undefined ? "GET" : "POST",
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
  const roleLookup = vi.fn(async () => sessionRole);
  const response = guardGuestAuth({
    request,
    requestId: "req-guest-1",
    run,
    sessionRole: roleLookup,
    sink: {
      emit: (event) => {
        if (options.sinkFails) throw new Error("sink unavailable");
        events.push(event);
      },
    },
  });
  return { events, response, roleLookup, run };
};

describe("guest guard on Better Auth routes", () => {
  it.each([
    "/change-password",
    "/change-email",
    "/update-user",
    "/delete-user",
    "/api-key/create",
    "/passkey/generate-register-options",
    "/request-password-reset",
  ])("refuses %s for a guest session with 403", async (path) => {
    const { response, run } = setup(path, "guest", { body: {} });
    const result = await response;
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({
      error: GUEST_AUTH_READ_ONLY_MESSAGE,
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses non-canonical and malformed paths for a guest session", async () => {
    for (const path of [
      `${ORIGIN}/api/auth/%2e%2e/change-password`,
      "/get-session%",
    ]) {
      const { response, run } = setup(path, "guest", { body: {} });
      expect((await response).status).toBe(403);
      expect(run).not.toHaveBeenCalled();
    }
  });

  it("allows get-session and sign-out for guests, and leaves non-guests untouched", async () => {
    expect((await setup("/get-session", "guest").response).status).toBe(200);
    expect(
      (await setup("/sign-out", "guest", { body: {} }).response).status
    ).toBe(200);
    expect(
      (await setup("/change-password", "member", { body: {} }).response).status
    ).toBe(200);
    expect(
      (await setup("/change-password", null, { body: {} }).response).status
    ).toBe(200);
  });

  it("audits successful guest email sign-ins without logging the password", async () => {
    const ok = setup("/sign-in/email", null, {
      body: { email: GUEST_EMAIL, password: "fictional-guest-secret" },
      responseBody: {
        user: { email: ` ${GUEST_EMAIL.toUpperCase()} `, role: "guest" },
      },
    });
    expect((await ok.response).status).toBe(200);
    expect(ok.events).toEqual([
      {
        action: "sign-in",
        attributes: { email: GUEST_EMAIL, status: 200 },
        correlation: {
          requestId: "req-guest-1",
          route: "/api/auth/sign-in/email",
        },
        entityType: "guest",
        eventId: expect.any(String),
        name: "vertex.guest.sign-in",
        occurredAt: expect.any(String),
        outcome: "success",
        source: "web",
      },
    ]);
    expect(JSON.stringify(ok.events)).not.toContain("fictional-guest-secret");
  });

  it("skips audit on failed, non-guest, malformed, or blank-email sign-in responses and ignores sink errors", async () => {
    const failed = setup("/sign-in/email", null, {
      body: { email: GUEST_EMAIL, password: "wrong" },
      responseBody: { user: { email: GUEST_EMAIL, role: "guest" } },
      responseStatus: 401,
    });
    expect((await failed.response).status).toBe(401);
    expect(failed.events).toEqual([]);

    const member = setup("/sign-in/email", null, {
      body: { email: "member@domain.test", password: "x" },
      responseBody: { user: { email: "member@domain.test", role: "member" } },
    });
    expect((await member.response).status).toBe(200);
    expect(member.events).toEqual([]);

    const noUser = setup("/sign-in/email", null, {
      body: {},
      responseBody: { ok: true },
    });
    expect((await noUser.response).status).toBe(200);
    expect(noUser.events).toEqual([]);

    const nullUser = setup("/sign-in/email", null, {
      body: {},
      responseBody: { user: null },
    });
    expect((await nullUser.response).status).toBe(200);
    expect(nullUser.events).toEqual([]);

    const emptyUser = setup("/sign-in/email", null, {
      body: {},
      responseBody: { user: {} },
    });
    expect((await emptyUser.response).status).toBe(200);
    expect(emptyUser.events).toEqual([]);

    const blankEmail = setup("/sign-in/email", null, {
      body: {},
      responseBody: { user: { email: "   ", role: "guest" } },
    });
    expect((await blankEmail.response).status).toBe(200);
    expect(blankEmail.events).toEqual([]);

    const badJson = setup("/sign-in/email", null, {
      body: {},
      rawResponseText: "not-json",
    });
    expect((await badJson.response).status).toBe(200);
    expect(badJson.events).toEqual([]);

    const sinkDown = setup("/sign-in/email", null, {
      body: {},
      responseBody: { user: { email: GUEST_EMAIL, role: "guest" } },
      sinkFails: true,
    });
    expect((await sinkDown.response).status).toBe(200);
    expect(sinkDown.events).toEqual([]);
  });
});
