import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createPreviewEmailPort } from "./preview.ts";
import { createResendEmailPort, selectEmailPort } from "./provider.ts";
import { createRemotePreviewEmailPort } from "./remote-preview.ts";
import { renderPasskeyEnrollmentCodeEmail } from "./render-passkey-enrollment-code.ts";

const VALID_CODE = "ABCDEFGHIJKLMNOPQRST";

describe("renderPasskeyEnrollmentCodeEmail", () => {
  it("renders normalized HTML and plain text with escaping and singular/plural expiry", async () => {
    const rendered = await renderPasskeyEnrollmentCodeEmail({
      code: ` ${VALID_CODE.toLowerCase()} `,
      expiresInMinutes: 15,
      recipientName: "Alex <Admin>",
      to: "owner@example.test",
    });

    expect(rendered.subject).toBe(
      "Your Vertex Research passkey enrollment code"
    );
    expect(rendered.html).toContain(VALID_CODE);
    expect(rendered.html).toContain("Hello Alex &lt;Admin&gt;,");
    expect(rendered.html).toContain("15 minutes");
    expect(rendered.text).toContain(`Enrollment code: ${VALID_CODE}`);
    expect(rendered.text).toContain("Hello Alex <Admin>,");

    const singular = await renderPasskeyEnrollmentCodeEmail({
      code: VALID_CODE,
      expiresInMinutes: 1,
      to: "owner@example.test",
    });
    expect(singular.html).toContain("Hello,");
    expect(singular.html).toContain("1 minute and can be used only once.");
    expect(singular.text).toContain("1 minute and can be used only once.");
  });

  it("rejects invalid enrollment codes and non-positive expiry values", async () => {
    await expect(
      renderPasskeyEnrollmentCodeEmail({
        code: "too-short",
        expiresInMinutes: 15,
        to: "owner@example.test",
      })
    ).rejects.toThrow("20-character Base32");

    await expect(
      renderPasskeyEnrollmentCodeEmail({
        code: VALID_CODE,
        expiresInMinutes: 0,
        to: "owner@example.test",
      })
    ).rejects.toThrow("positive integer");
  });

  it("delivers enrollment code emails across resend, disabled, preview, and remote preview ports", async () => {
    const send = vi.fn(async () => ({
      data: { id: "msg_enroll_1" },
      error: null,
    }));
    const resendPort = createResendEmailPort({
      apiKey: "re_test_key",
      client: { emails: { send } },
      enabled: true,
      from: "auth@example.test",
    });
    const sent = await resendPort.sendPasskeyEnrollmentCode?.({
      code: VALID_CODE,
      expiresInMinutes: 15,
      recipientName: "Owner",
      to: "owner@example.test",
    });
    expect(sent).toEqual({
      messageId: "msg_enroll_1",
      provider: "resend",
      status: "sent",
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "auth@example.test",
        subject: "Your Vertex Research passkey enrollment code",
        to: ["owner@example.test"],
      })
    );

    const disabledPort = selectEmailPort({
      environment: "production",
      transport: "disabled",
    });
    expect(
      await disabledPort.sendPasskeyEnrollmentCode?.({
        code: VALID_CODE,
        expiresInMinutes: 15,
        to: "owner@example.test",
      })
    ).toEqual({
      code: "EMAIL_DELIVERY_DISABLED",
      provider: "disabled",
      retryable: false,
      status: "failed",
    });

    const previewDir = await mkdtemp(join(tmpdir(), "df-enroll-preview-"));
    try {
      const previewPort = createPreviewEmailPort({
        directory: previewDir,
        environment: "test",
      });
      const previewed = await previewPort.sendPasskeyEnrollmentCode?.({
        code: VALID_CODE,
        expiresInMinutes: 15,
        to: "owner@example.test",
      });
      expect(previewed?.status).toBe("previewed");
      if (previewed?.status === "previewed") {
        const html = await readFile(previewed.artifactPath, "utf8");
        expect(html).toContain(VALID_CODE);
      }
    } finally {
      await rm(previewDir, { force: true, recursive: true });
    }

    const captureFetch = vi.fn(async () => new Response(null, { status: 201 }));
    const remotePort = createRemotePreviewEmailPort({
      binding: {
        hmacKey: "a".repeat(43),
        runId: "run-enroll-1",
      },
      endpoint: "http://127.0.0.1:8788/v1/capture",
      environment: "test",
      fetcher: captureFetch,
    });
    const remoteRes = await remotePort.sendPasskeyEnrollmentCode?.({
      code: VALID_CODE,
      expiresInMinutes: 15,
      to: "owner@example.test",
    });
    expect(remoteRes).toEqual({
      artifactPath: "e2e-preview-capture",
      provider: "preview",
      status: "previewed",
    });
    expect(captureFetch).toHaveBeenCalledTimes(1);
  });
});
