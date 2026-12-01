import type { SemanticEvent } from "@darkfactory/observability/port";
import { describe, expect, it, vi } from "vitest";

import { guardAgentViewerAuth } from "./agent-viewer-auth.ts";

// Fictional identities only. The fake password never leaves this test.
const VIEWER = "agent-viewer@domain.test";
const ORIGIN = "https://darkfactory.localhost";
const base = `${ORIGIN}/api/auth`;

const setup = (
  path: string,
  sessionEmail: string | null,
  options: Readonly<{
    cookie?: boolean;
    body?: unknown;
    viewers?: readonly string[];
    status?: number;
    sinkFails?: boolean;
  }> = {}
) => {
  const events: SemanticEvent[] = [];
  const run = vi.fn(
    async () => new Response("handled", { status: options.status ?? 200 })
  );
  const headers = new Headers({ "content-type": "application/json" });
  if (options.cookie !== false) headers.set("cookie", "session=x");
  // An absolute URL is used as it is; a path is appended to the base.
  const url = URL.canParse(path) ? path : `${base}${path}`;
  const request = new Request(url, {
    headers,
    method: options.body === undefined ? "GET" : "POST",
    ...(options.body === undefined
      ? {}
      : {
          body:
            typeof options.body === "string"
              ? options.body
              : JSON.stringify(options.body),
        }),
  });
  const sessionLookup = vi.fn(async () => sessionEmail);
  const response = guardAgentViewerAuth({
    request,
    requestId: "request-1",
    run,
    sessionEmail: sessionLookup,
    sink: {
      emit: (event) => {
        if (options.sinkFails) throw new Error("sink down");
        events.push(event);
      },
    },
    viewerEmails: options.viewers ?? [VIEWER.toUpperCase()],
  });
  return { events, response, run, sessionLookup };
};

describe("agent viewer on Better Auth routes", () => {
  it.each([
    "/change-password",
    "/change-email",
    "/update-user",
    "/delete-user",
    "/api-key/create",
    "/two-factor/enable",
  ])("refuses %s for a viewer session with 403", async (path) => {
    const { response, run } = setup(path, VIEWER, { body: {} });
    const result = await response;
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({
      error: "Agent viewer access is read-only",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("allows get-session and sign-out; other users and anonymous requests are untouched", async () => {
    expect((await setup("/get-session", VIEWER).response).status).toBe(200);
    expect(
      (await setup("/sign-out", VIEWER, { body: {} }).response).status
    ).toBe(200);
    expect(
      (
        await setup("/change-password", "member@domain.test", { body: {} })
          .response
      ).status
    ).toBe(200);
    const anonymous = setup("/change-password", null, {
      body: {},
      cookie: false,
    });
    expect((await anonymous.response).status).toBe(200);
    // A viewer session sent without a cookie header (other transport) is still refused.
    expect(
      (
        await setup("/change-password", VIEWER, { body: {}, cookie: false })
          .response
      ).status
    ).toBe(403);
    const noList = setup("/change-password", VIEWER, {
      body: {},
      viewers: [],
    });
    expect((await noList.response).status).toBe(200);
    expect(noList.sessionLookup).not.toHaveBeenCalled();
  });

  it("audits every viewer sign-in (success and failure) without the password", async () => {
    const ok = setup("/sign-in/email", null, {
      body: { email: ` ${VIEWER} `, password: "fictional-password" },
    });
    expect((await ok.response).status).toBe(200);
    expect(ok.events).toEqual([
      {
        action: "sign-in",
        attributes: { email: VIEWER, status: 200 },
        correlation: {
          requestId: "request-1",
          route: "/api/auth/sign-in/email",
        },
        entityType: "agent-viewer",
        eventId: expect.any(String),
        name: "vertex.agent-viewer.sign-in",
        occurredAt: expect.any(String),
        outcome: "success",
        source: "web",
      },
    ]);
    expect(JSON.stringify(ok.events)).not.toContain("fictional-password");
    const failed = setup("/sign-in/email", null, {
      body: { email: VIEWER, password: "x" },
      status: 401,
    });
    await failed.response;
    expect(failed.events[0]).toMatchObject({
      attributes: { status: 401 },
      outcome: "failure",
    });
    // A sink failure never blocks the sign-in.
    const sinkDown = setup("/sign-in/email", null, {
      body: { email: VIEWER, password: "x" },
      sinkFails: true,
    });
    expect((await sinkDown.response).status).toBe(200);
  });

  it.each([
    "/Change-Password",
    "//change-password",
    "/change-password/",
    "/change%2Dpassword",
    "/API-KEY/Create",
    "/api-key//create/",
    `${ORIGIN}/API/AUTH/change-password`,
    `${ORIGIN}//api//auth//Delete-User//`,
    // One decoding pass only: the result is not an allowed path.
    "/get-session%252F",
    "/sign%252Dout",
  ])("refuses %s for a viewer session with 403", async (path) => {
    const { response, run } = setup(path, VIEWER, { body: {} });
    const result = await response;
    expect(result.status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    "/GET-SESSION",
    "//get-session",
    "/get-session/",
    "/get%2Dsession",
    "/Sign-Out",
    `${ORIGIN}/API/Auth/Sign-Out`,
    `${ORIGIN}//api//auth//sign-out//`,
  ])("allows %s for a viewer session", async (path) => {
    const { response, run } = setup(path, VIEWER, { body: {} });
    expect((await response).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    "/get-session%2F",
    "/get-session%2f..%2fchange-password",
    "/sign-out%5C",
    "/get-session%00",
    "/get-session%",
    "/get-session%zz",
    "/%E0%A4%A",
  ])(
    "refuses %s, which has no canonical path, for a viewer session",
    async (path) => {
      const viewer = setup(path, VIEWER, { body: {} });
      expect((await viewer.response).status).toBe(403);
      expect(viewer.run).not.toHaveBeenCalled();
      // Another user's request goes on to the auth handler, which applies its own path rule.
      const member = setup(path, "member@domain.test", { body: {} });
      expect((await member.response).status).toBe(200);
      expect(member.run).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    "/Sign-In/Email",
    "//sign-in//email/",
    "/sign%2Din/email",
    `${ORIGIN}/API/AUTH/SIGN-IN/EMAIL`,
  ])(
    "audits a viewer sign-in sent to %s under the canonical route",
    async (path) => {
      const attempt = setup(path, null, {
        body: { email: VIEWER, password: "fictional-password" },
      });
      expect((await attempt.response).status).toBe(200);
      expect(attempt.events).toHaveLength(1);
      expect(attempt.events[0]).toMatchObject({
        correlation: { route: "/api/auth/sign-in/email" },
        name: "vertex.agent-viewer.sign-in",
      });
      // The path is allowed, so no session lookup is needed.
      expect(attempt.sessionLookup).not.toHaveBeenCalled();
    }
  );

  it("does not audit other users or unreadable bodies", async () => {
    for (const body of [
      { email: "member@domain.test", password: "x" },
      { email: 42 },
      "not json",
    ]) {
      const other = setup("/sign-in/email", null, { body });
      expect((await other.response).status).toBe(200);
      expect(other.events).toEqual([]);
    }
  });
});
