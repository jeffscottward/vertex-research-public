// What: Renders the passkey first-time enrollment code email (HTML and plain text).
// Used by: packages/email/src/server/provider.ts, packages/email/src/server/preview.ts.
import type { PasskeyEnrollmentCodeEmailInput } from "../index.ts";
import { renderCodeEmailHtml } from "./render-email-html.ts";

const ENROLLMENT_CODE_PATTERN = /^[A-Z2-7]{20}$/;

export type RenderedPasskeyEnrollmentCodeEmail = Readonly<{
  subject: string;
  html: string;
  text: string;
}>;

const assertValidEnrollmentCodeInput = (
  input: PasskeyEnrollmentCodeEmailInput
): string => {
  if (
    !Number.isInteger(input.expiresInMinutes) ||
    input.expiresInMinutes <= 0
  ) {
    throw new RangeError("expiresInMinutes must be a positive integer");
  }
  const normalizedCode = input.code.trim().toUpperCase();
  if (!ENROLLMENT_CODE_PATTERN.test(normalizedCode)) {
    throw new TypeError(
      "code must be a 20-character Base32 passkey enrollment code"
    );
  }
  return normalizedCode;
};

// biome-ignore lint/suspicious/useAwait: async keeps the promise contract so synchronous validation failures reject instead of throwing.
export const renderPasskeyEnrollmentCodeEmail = async (
  input: PasskeyEnrollmentCodeEmailInput
): Promise<RenderedPasskeyEnrollmentCodeEmail> => {
  const code = assertValidEnrollmentCodeInput(input);
  const greeting = input.recipientName
    ? `Hello ${input.recipientName},`
    : "Hello,";
  const expiryUnit = input.expiresInMinutes === 1 ? "minute" : "minutes";
  const expiry = `This code expires in ${input.expiresInMinutes} ${expiryUnit} and can be used only once.`;
  const body =
    "Enter this one-time enrollment code on the Vertex Research passkey setup page to register your first passkey.";
  const footer =
    "If you did not request a passkey enrollment code, ignore this email and review your account security.";

  const html = renderCodeEmailHtml({
    backgroundColor: "#f6f2ea",
    body,
    code,
    containerColor: "#fbf9f4",
    expiry,
    footer,
    greeting,
    heading: "Your passkey enrollment code",
    title: "Your Vertex Research passkey enrollment code",
  });
  const text = [
    "Your passkey enrollment code",
    greeting,
    body,
    `Enrollment code: ${code}`,
    expiry,
    footer,
  ].join("\n\n");

  return Object.freeze({
    html,
    subject: "Your Vertex Research passkey enrollment code",
    text,
  });
};
