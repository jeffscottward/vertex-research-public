import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRemotePreviewContactEmailPort,
  createRemotePreviewEmailPort,
  type PreviewCaptureFetch,
} from "./remote-preview.ts";

const binding = {
  hmacKey: Buffer.alloc(32, 7).toString("base64url"),
  runId: "run_remote_preview",
};
const endpoint = "http://127.0.0.1:43123/v1/capture";
const resetInput = {
  expiresInMinutes: 60,
  recipientName: "Member Example",
  resetUrl: "https://darkfactory.localhost/api/auth/reset-password/reset_token",
  to: "member@domain.test",
};

const createFetch = (status = 201) =>
  vi.fn<PreviewCaptureFetch>(async () => new Response(null, { status }));

afterEach(() => vi.restoreAllMocks());

describe("remote preview transport", () => {
  it("posts a bounded authenticated reset capture to the exact loopback endpoint", async () => {
    const fetcher = createFetch();
    const email = createRemotePreviewEmailPort({
      binding,
      endpoint,
      environment: "test",
      fetcher,
    });

    await expect(email.sendPasswordReset(resetInput)).resolves.toEqual({
      artifactPath: "e2e-preview-capture",
      provider: "preview",
      status: "previewed",
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, request] = fetcher.mock.calls[0]!;
    expect(url.toString()).toBe(endpoint);
    expect(request).toMatchObject({ method: "POST", redirect: "manual" });
    expect(request?.headers).toEqual({
      authorization: `Bearer ${binding.hmacKey}`,
      "content-type": "application/json",
    });
    return expect(JSON.parse(String(request?.body))).toEqual({
      input: resetInput,
      operation: "reset-password",
      runId: binding.runId,
      version: 1,
    });
  });

  it("fails closed on a rejected capture and never retries", async () => {
    const fetcher = createFetch(503);
    const email = createRemotePreviewEmailPort({
      binding,
      endpoint,
      environment: "test",
      fetcher,
    });

    await expect(
      email.sendEmailVerification({
        expiresInMinutes: 60,
        to: "member@domain.test",
        verificationUrl:
          "https://darkfactory.localhost/api/auth/verify-email?token=header.payload.signature&callbackURL=%2Fverify-email%3Fverified%3D1",
      })
    ).resolves.toMatchObject({
      code: "EMAIL_PREVIEW_WRITE_FAILED",
      retryable: false,
      status: "failed",
    });
    return expect(fetcher).toHaveBeenCalledOnce();
  });

  it("uses the global fetch fallback and fails closed when capture rejects", async () => {
    const providerSecret = "remote-provider-secret";
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error(providerSecret));
    const email = createRemotePreviewEmailPort({
      binding,
      endpoint,
      environment: "test",
    });

    const result = await email.sendPasswordReset(resetInput);
    expect(result).toEqual({
      code: "EMAIL_PREVIEW_WRITE_FAILED",
      provider: "preview",
      retryable: false,
      status: "failed",
    });
    expect(JSON.stringify(result)).not.toContain(providerSecret);
    return expect(fetcher).toHaveBeenCalledOnce();
  });

  it("captures contact input through the same authenticated channel", async () => {
    const fetcher = createFetch();
    const email = createRemotePreviewContactEmailPort({
      binding,
      endpoint,
      environment: "test",
      fetcher,
    });
    const input = {
      email: "ada@example.test",
      message: "Please review the deployment boundary.",
      name: "Ada Lovelace",
      subject: "Architecture review",
    };

    await expect(email.sendContact(input)).resolves.toMatchObject({
      provider: "preview",
      status: "previewed",
    });
    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    return expect(body).toMatchObject({ input, operation: "contact" });
  });

  it("returns the contact-specific failure when capture does not accept the request", async () => {
    const fetcher = createFetch(429);
    const email = createRemotePreviewContactEmailPort({
      binding,
      endpoint,
      environment: "test",
      fetcher,
    });

    await expect(
      email.sendContact({
        email: "ada@example.test",
        message: "Please review the deployment boundary.",
        name: "Ada Lovelace",
        subject: "Architecture review",
      })
    ).resolves.toEqual({
      code: "CONTACT_PREVIEW_WRITE_FAILED",
      provider: "preview",
      retryable: false,
      status: "not-delivered",
    });
    return expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    "https://127.0.0.1:43123/v1/capture",
    "http://localhost:43123/v1/capture",
    "http://127.0.0.1:43123/other",
    "http://127.0.0.1:43123/v1/capture?redirect=1",
  ])("rejects an untrusted capture endpoint: %s", (untrustedEndpoint) =>
    expect(() =>
      createRemotePreviewEmailPort({
        binding,
        endpoint: untrustedEndpoint,
        environment: "test",
      })
    ).toThrowError("exact loopback")
  );

  it.each([
    "http://127.0.0.1/v1/capture",
    "http://user@127.0.0.1:43123/v1/capture",
    "http://:password@127.0.0.1:43123/v1/capture",
    "http://127.0.0.1:43123/v1/capture#fragment",
  ])(
    "rejects an incomplete or credentialed capture endpoint: %s",
    (untrustedEndpoint) =>
      expect(() =>
        createRemotePreviewEmailPort({
          binding,
          endpoint: untrustedEndpoint,
          environment: "test",
        })
      ).toThrowError("exact loopback")
  );

  it.each([
    { hmacKey: binding.hmacKey, runId: "" },
    { hmacKey: binding.hmacKey, runId: "contains spaces" },
    { hmacKey: binding.hmacKey, runId: "a".repeat(129) },
    { hmacKey: "short", runId: binding.runId },
  ])("rejects a malformed remote binding", (malformedBinding) =>
    expect(() =>
      createRemotePreviewEmailPort({
        binding: malformedBinding,
        endpoint,
        environment: "test",
      })
    ).toThrowError("Remote preview binding is invalid")
  );

  it("rejects remote capture outside local development and tests", () =>
    expect(() =>
      createRemotePreviewEmailPort({
        binding,
        endpoint,
        environment: "production",
      })
    ).toThrowError("unavailable outside local development and tests"));

  it("accepts development capture only for a clean loopback HTTPS origin", async () => {
    const fetcher = createFetch();
    const email = createRemotePreviewEmailPort({
      binding,
      endpoint,
      environment: "development",
      fetcher,
      trustedAppOrigin: "https://localhost:3450",
    });
    await expect(email.sendPasswordReset(resetInput)).resolves.toEqual({
      artifactPath: "development-preview-capture",
      provider: "preview",
      status: "previewed",
    });

    for (const trustedAppOrigin of [
      undefined,
      "not a url",
      "http://localhost:3450",
      "https://vertex.example.com",
      "https://localhost:3450/",
    ]) {
      expect(() =>
        createRemotePreviewEmailPort({
          binding,
          endpoint,
          environment: "development",
          trustedAppOrigin,
        })
      ).toThrowError("requires a clean loopback HTTPS origin");
    }
    return expect(() =>
      createRemotePreviewContactEmailPort({
        binding,
        endpoint: "http://127.0.0.1:043123/v1/capture",
        environment: "development",
        trustedAppOrigin: "https://localhost:3450",
      })
    ).toThrowError("exact loopback capture URL");
  });

  it("rejects development capture when NODE_ENV is production", () => {
    const previous = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production";
    try {
      expect(() =>
        createRemotePreviewEmailPort({
          binding,
          endpoint,
          environment: "development",
          trustedAppOrigin: "https://localhost:3450",
        })
      ).toThrowError("unavailable in production builds");
    } finally {
      if (previous === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = previous;
    }
  });
});
