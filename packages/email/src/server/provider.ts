// What: Transactional email port: picks preview (local file) or Resend transport from EMAIL_TRANSPORT.
// Used by: apps/web/src/server/request-scope.ts, apps/operator/src/server/operator-auth.ts (selectEmailPort).
// See: docs/debugging.md#symptom--where-to-look; docs/capabilities.md#recipe-swap-resend-for-another-email-provider.
import { Resend } from "resend";
import type { EmailAdapterId } from "../adapters.ts";

import type {
  EmailDeliveryFailureCode,
  EmailDeliveryResult,
  EmailPort,
  EmailVerificationEmailInput,
  PasskeyEnrollmentCodeEmailInput,
  PasswordResetEmailInput,
} from "../index.ts";
import { normalizeRecipient } from "../recipient.ts";
import {
  createPreviewEmailPort,
  type PreviewEmailBinding,
  type PreviewEmailPortOptions,
} from "./preview.ts";
import { createRemotePreviewEmailPort } from "./remote-preview.ts";
import { renderEmailVerificationEmail } from "./render-email-verification.ts";
import { renderPasskeyEnrollmentCodeEmail } from "./render-passkey-enrollment-code.ts";
import { renderPasswordResetEmail } from "./render-reset-password.ts";

export type ResendMessage = Readonly<{
  from: string;
  to: readonly string[];
  subject: string;
  html: string;
  text: string;
}>;

export type ResendProviderError = Readonly<{
  name?: string | undefined;
  statusCode?: number | null | undefined;
}>;

export type ResendClient = Readonly<{
  emails: Readonly<{
    send: (message: ResendMessage) => Promise<
      Readonly<{
        data: Readonly<{ id: string }> | null;
        error: ResendProviderError | null;
      }>
    >;
  }>;
}>;

export type ResendEmailPortOptions = Readonly<{
  enabled: boolean;
  apiKey?: string | undefined;
  from?: string | undefined;
  trustedAppOrigin?: string | undefined;
  appEnvironment?: string | undefined;
  client?: ResendClient | undefined;
}>;

export type SelectEmailPortOptions = Readonly<{
  environment: "development" | "test" | "production";
  transport?: "preview" | EmailAdapterId | "disabled" | undefined;
  previewDirectory?: string | undefined;
  previewMaxArtifacts?: number | undefined;
  previewMaxBytes?: number | undefined;
  previewBinding?: PreviewEmailBinding | undefined;
  previewCaptureEndpoint?: string | undefined;
  resendApiKey?: string | undefined;
  from?: string | undefined;
  trustedAppOrigin?: string | undefined;
  resendClient?: ResendClient | undefined;
}>;

const RETRYABLE_RESEND_ERROR_NAMES = new Set([
  "rate_limit_exceeded",
  "application_error",
  "internal_server_error",
]);

const createDisabledEmailPort = (code: EmailDeliveryFailureCode): EmailPort => {
  return Object.freeze({
    sendEmailVerification: async (): Promise<EmailDeliveryResult> => ({
      code,
      provider: "disabled",
      retryable: false,
      status: "failed",
    }),
    sendPasskeyEnrollmentCode: async (): Promise<EmailDeliveryResult> => ({
      code,
      provider: "disabled",
      retryable: false,
      status: "failed",
    }),
    sendPasswordReset: async (): Promise<EmailDeliveryResult> => ({
      code,
      provider: "disabled",
      retryable: false,
      status: "failed",
    }),
  });
};

const resendFailure = (
  code: EmailDeliveryFailureCode,
  retryable: boolean
): EmailDeliveryResult => ({
  code,
  provider: "resend",
  retryable,
  status: "failed",
});

const isRetryableProviderError = (error: ResendProviderError): boolean => {
  return (
    error.name !== undefined && RETRYABLE_RESEND_ERROR_NAMES.has(error.name)
  );
};

const sendWithResendSdk =
  (sdkClient: Resend) => async (message: ResendMessage) => {
    const response = await sdkClient.emails.send({
      ...message,
      to: [...message.to],
    });
    return {
      data: response.data,
      error: response.error,
    };
  };

export const createResendEmailPort = (
  options: ResendEmailPortOptions
): EmailPort => {
  if (!options.enabled) {
    return createDisabledEmailPort("EMAIL_DELIVERY_DISABLED");
  }

  const apiKey = options.apiKey?.trim();
  const from = options.from?.trim();
  if (!(apiKey && from)) {
    return createDisabledEmailPort("EMAIL_PROVIDER_NOT_CONFIGURED");
  }

  const injectedClient = options.client;
  const send = injectedClient
    ? (message: ResendMessage) => injectedClient.emails.send(message)
    : sendWithResendSdk(new Resend(apiKey));

  const deliver = async (
    recipientValue: string,
    renderEmail: () => Promise<{
      subject: string;
      html: string;
      text: string;
    }>
  ): Promise<EmailDeliveryResult> => {
    const recipient = normalizeRecipient(recipientValue);
    if (!recipient) {
      return resendFailure("EMAIL_RECIPIENT_INVALID", false);
    }

    let rendered: Awaited<ReturnType<typeof renderEmail>>;
    try {
      rendered = await renderEmail();
    } catch {
      return resendFailure("EMAIL_RENDER_FAILED", false);
    }

    let response: Awaited<ReturnType<typeof send>>;
    try {
      response = await send({
        from,
        html: rendered.html,
        subject: rendered.subject,
        text: rendered.text,
        to: [recipient],
      });
    } catch {
      return resendFailure("EMAIL_PROVIDER_UNAVAILABLE", true);
    }

    if (response.error) {
      const retryable = isRetryableProviderError(response.error);
      return resendFailure(
        retryable ? "EMAIL_PROVIDER_UNAVAILABLE" : "EMAIL_PROVIDER_REJECTED",
        retryable
      );
    }

    if (!response.data?.id) {
      return resendFailure("EMAIL_PROVIDER_INVALID_RESPONSE", false);
    }

    return {
      messageId: response.data.id,
      provider: "resend",
      status: "sent",
    };
  };

  return Object.freeze({
    sendEmailVerification: async (
      input: EmailVerificationEmailInput
    ): Promise<EmailDeliveryResult> => {
      const renderEmail = () => {
        return renderEmailVerificationEmail(input, {
          appEnvironment: options.appEnvironment,
          trustedAppOrigin: options.trustedAppOrigin,
        });
      };
      return await deliver(input.to, renderEmail);
    },
    sendPasskeyEnrollmentCode: async (
      input: PasskeyEnrollmentCodeEmailInput
    ): Promise<EmailDeliveryResult> =>
      await deliver(input.to, () => renderPasskeyEnrollmentCodeEmail(input)),
    sendPasswordReset: async (
      input: PasswordResetEmailInput
    ): Promise<EmailDeliveryResult> => {
      const renderEmail = () => {
        return renderPasswordResetEmail(input, {
          appEnvironment: options.appEnvironment,
          trustedAppOrigin: options.trustedAppOrigin,
        });
      };
      return await deliver(input.to, renderEmail);
    },
  });
};

export const selectEmailPort = (options: SelectEmailPortOptions): EmailPort => {
  if (options.transport === "resend") {
    return createResendEmailPort({
      apiKey: options.resendApiKey,
      appEnvironment: options.environment,
      client: options.resendClient,
      enabled: true,
      from: options.from,
      trustedAppOrigin: options.trustedAppOrigin,
    });
  }

  const isLocal =
    options.environment === "development" || options.environment === "test";
  if (
    isLocal &&
    (options.transport === undefined || options.transport === "preview")
  ) {
    if (options.previewCaptureEndpoint !== undefined) {
      if (options.previewBinding === undefined) {
        throw new Error("Remote preview transport requires a binding");
      }
      return createRemotePreviewEmailPort({
        binding: options.previewBinding,
        endpoint: options.previewCaptureEndpoint,
        environment: options.environment,
        trustedAppOrigin: options.trustedAppOrigin,
      });
    }
    if (
      (process.env as { readonly NODE_ENV?: string }).NODE_ENV === "production"
    ) {
      return createDisabledEmailPort("EMAIL_DELIVERY_DISABLED");
    }
    const previewOptions: PreviewEmailPortOptions = {
      binding: options.previewBinding,
      directory: options.previewDirectory,
      environment: options.environment,
      maxArtifacts: options.previewMaxArtifacts,
      maxBytes: options.previewMaxBytes,
      trustedAppOrigin: options.trustedAppOrigin,
    };
    return createPreviewEmailPort(previewOptions);
  }

  return createDisabledEmailPort("EMAIL_DELIVERY_DISABLED");
};
