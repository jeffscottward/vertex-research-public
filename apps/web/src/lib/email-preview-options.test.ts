import type { ServerEnv } from "@darkfactory/config/server";
import { describe, expect, it } from "vitest";
import { resolveEmailPreviewOptions } from "./email-preview-options.ts";

const baseEnv = (overrides: Partial<ServerEnv> = {}): ServerEnv =>
  ({
    APP_ENV: "development",
    DEV_EMAIL_PREVIEW_ENDPOINT: "http://127.0.0.1:43123/v1/capture",
    DEV_EMAIL_PREVIEW_KEY: "a".repeat(43),
    EMAIL_TRANSPORT: "preview",
    ...overrides,
  }) as ServerEnv;

describe("resolveEmailPreviewOptions", () => {
  it("returns development capture binding when development preview endpoint and key are configured", () => {
    expect(resolveEmailPreviewOptions(baseEnv())).toEqual({
      authDirectory: undefined,
      binding: {
        hmacKey: "a".repeat(43),
        runId: "ordinary-development",
      },
      captureEndpoint: "http://127.0.0.1:43123/v1/capture",
      contactDirectory: undefined,
    });
  });

  it("throws when capture endpoint is set without development preview mode or key", () => {
    expect(() =>
      resolveEmailPreviewOptions(baseEnv({ APP_ENV: "test" }))
    ).toThrow("Development email capture is not configured");
    expect(() =>
      resolveEmailPreviewOptions(baseEnv({ EMAIL_TRANSPORT: "resend" }))
    ).toThrow("Development email capture is not configured");
    expect(() =>
      resolveEmailPreviewOptions(baseEnv({ DEV_EMAIL_PREVIEW_KEY: undefined }))
    ).toThrow("Development email capture is not configured");
  });

  it("falls back to E2E preview options when development capture endpoint is unset", () => {
    expect(
      resolveEmailPreviewOptions(
        baseEnv({ DEV_EMAIL_PREVIEW_ENDPOINT: undefined })
      )
    ).toBeUndefined();
  });
});
