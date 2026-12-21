import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const browserAuthSdk = vi.hoisted(() => ({
  getSession: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  sendVerificationEmail: vi.fn(),
  signIn: { email: vi.fn(), passkey: vi.fn() },
  signUp: { email: vi.fn() },
}));

vi.mock("@darkfactory/auth/client", () => ({ authClient: browserAuthSdk }));

import type { AuthFlowClient } from "./auth-flow.ts";
import {
  browserAuthClient,
  normalizeAuthDestination,
  SAFE_ACCOUNT_EMAIL_MESSAGE,
  SAFE_GUEST_SIGN_UP_MESSAGE,
  submitForgotPassword,
  submitPasskeySignIn,
  submitResetPassword,
  submitSignIn,
  submitSignUp,
  submitVerificationEmail,
  validateEmail,
  validateName,
  validatePassword,
  validatePasswordConfirmation,
  validatePasswordPresent,
} from "./auth-flow.ts";
import { PasswordField } from "./password-field.tsx";

afterEach(() => {
  vi.restoreAllMocks();
  return vi.unstubAllGlobals();
});

const authClient = (
  overrides: Partial<AuthFlowClient> = {}
): AuthFlowClient => ({
  getSession: vi.fn().mockResolvedValue({ data: null, error: null }),
  requestPasswordReset: vi.fn().mockResolvedValue({ data: {}, error: null }),
  resetPassword: vi.fn().mockResolvedValue({ data: {}, error: null }),
  sendVerificationEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
  signInEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
  signInPasskey: vi.fn().mockResolvedValue({ data: {}, error: null }),
  signUpEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
  ...overrides,
});

describe("browserAuthClient", () =>
  it("forwards every browser operation to the Better Auth client without changing its response", async () => {
    const response = { data: { accepted: true }, error: null };
    browserAuthSdk.signIn.email.mockResolvedValueOnce(response);
    browserAuthSdk.signIn.passkey.mockResolvedValueOnce(response);
    browserAuthSdk.signUp.email.mockResolvedValueOnce(response);
    browserAuthSdk.requestPasswordReset.mockResolvedValueOnce(response);
    browserAuthSdk.resetPassword.mockResolvedValueOnce(response);
    browserAuthSdk.sendVerificationEmail.mockResolvedValueOnce(response);
    browserAuthSdk.getSession.mockResolvedValueOnce(response);

    const signInInput = {
      email: "member@domain.test",
      password: "CorrectHorseBatteryStaple!42",
    };
    const signUpInput = {
      callbackURL: "/verify-email?verified=1",
      email: "member@domain.test",
      name: "Member Example",
      password: "CorrectHorseBatteryStaple!42",
    };
    const resetRequest = {
      email: "member@domain.test",
      redirectTo: "/reset-password",
    };
    const newPassword = {
      newPassword: "NewCorrectHorseBatteryStaple!84",
      token: "one-time-reset-token",
    };
    const verification = {
      callbackURL: "/verify-email?verified=1",
      email: "member@domain.test",
    };

    await expect(browserAuthClient.signInEmail(signInInput)).resolves.toBe(
      response
    );
    await expect(browserAuthClient.signInPasskey()).resolves.toBe(response);
    await expect(browserAuthClient.signUpEmail(signUpInput)).resolves.toBe(
      response
    );
    await expect(
      browserAuthClient.requestPasswordReset(resetRequest)
    ).resolves.toBe(response);
    await expect(browserAuthClient.resetPassword(newPassword)).resolves.toBe(
      response
    );
    await expect(
      browserAuthClient.sendVerificationEmail(verification)
    ).resolves.toBe(response);
    await expect(browserAuthClient.getSession()).resolves.toBe(response);
    expect(browserAuthSdk.signIn.email).toHaveBeenCalledWith(signInInput);
    expect(browserAuthSdk.signUp.email).toHaveBeenCalledWith(signUpInput);
    expect(browserAuthSdk.requestPasswordReset).toHaveBeenCalledWith(
      resetRequest
    );
    expect(browserAuthSdk.resetPassword).toHaveBeenCalledWith(newPassword);
    expect(browserAuthSdk.sendVerificationEmail).toHaveBeenCalledWith(
      verification
    );
    return expect(browserAuthSdk.getSession).toHaveBeenCalledWith();
  }));

describe("normalizeAuthDestination", () => {
  it("preserves same-origin relative application paths", () => {
    expect(
      normalizeAuthDestination("/feature-items?status=active#results")
    ).toBe("/feature-items?status=active#results");
    return expect(normalizeAuthDestination("/dashboard")).toBe("/dashboard");
  });

  it("falls back for absolute, protocol-relative, encoded, credentialed, slash-confused, and control-character callbacks", () => {
    const hostileCallbacks = [
      "https://attacker.test/steal",
      "//attacker.test/steal",
      "/%2f%2fattacker.test/steal",
      "/%5c%5cattacker.test/steal",
      "/\\attacker.test/steal",
      "javascript:alert(1)",
      "https://user:password@darkfactory.localhost/dashboard",
      "/dashboard\u0000.evil",
      "   ",
      null,
      undefined,
      42,
    ];

    for (const callback of hostileCallbacks) {
      expect(normalizeAuthDestination(callback)).toBe("/dashboard");
    }
  });

  it("decodes repeatedly and rejects malformed escapes, traversal, and encoded controls", () => {
    for (const callback of [
      "/%E0%A4%A",
      "/safe/./settings",
      "/safe/%252e%252e/admin",
      "/dashboard%0A.evil",
      "/%252f%252fattacker.test/steal",
    ]) {
      expect(normalizeAuthDestination(callback)).toBe("/dashboard");
    }
    return expect(
      normalizeAuthDestination("  /feature-items?status=active#results  ")
    ).toBe("/feature-items?status=active#results");
  });

  it("falls back when the runtime URL parser rejects an otherwise local destination", () => {
    vi.stubGlobal(
      "URL",
      class {
        constructor() {
          throw new TypeError("URL parser unavailable");
        }
      }
    );

    return expect(normalizeAuthDestination("/feature-items")).toBe(
      "/dashboard"
    );
  });

  return it("prevents auth loops and auth API callbacks", () => {
    for (const callback of [
      "/sign-in",
      "/sign-up?next=/dashboard",
      "/forgot-password",
      "/reset-password?token=secret",
      "/verify-email?error=INVALID_TOKEN",
      "/api/auth/get-session",
    ]) {
      expect(normalizeAuthDestination(callback)).toBe("/dashboard");
    }
  });
});

describe("auth field validation", () => {
  it("validates email absence, syntax, maximum length, and a trimmed valid address", () => {
    expect(validateEmail("   ")).toBe("Enter your email address.");
    expect(validateEmail("member@domain")).toBe("Enter a valid email address.");
    expect(validateEmail("a".repeat(255))).toBe("Enter a valid email address.");
    return expect(validateEmail("  member@domain.test  ")).toBeUndefined();
  });

  it("enforces the name boundaries after trimming", () => {
    expect(validateName("   ")).toBe("Enter your name.");
    expect(validateName(" A ")).toBe("Use at least 2 characters.");
    expect(validateName("a".repeat(81))).toBe(
      "Use no more than 80 characters."
    );
    expect(validateName(" Ada ")).toBeUndefined();
    return expect(validateName("a".repeat(80))).toBeUndefined();
  });

  it("distinguishes sign-in presence from new-password length requirements", () => {
    expect(validatePasswordPresent("")).toBe("Enter your password.");
    expect(validatePasswordPresent("short")).toBeUndefined();
    expect(validatePassword("")).toBe("Enter your password.");
    expect(validatePassword("a".repeat(11))).toBe(
      "Use at least 12 characters."
    );
    expect(validatePassword("a".repeat(129))).toBe(
      "Use no more than 128 characters."
    );
    expect(validatePassword("a".repeat(12))).toBeUndefined();
    return expect(validatePassword("a".repeat(128))).toBeUndefined();
  });

  return it("requires a present confirmation that exactly matches", () => {
    expect(validatePasswordConfirmation("", "a".repeat(12))).toBe(
      "Confirm your password."
    );
    expect(
      validatePasswordConfirmation("different-password", "a".repeat(12))
    ).toBe("Passwords do not match.");
    return expect(
      validatePasswordConfirmation("a".repeat(12), "a".repeat(12))
    ).toBeUndefined();
  });
});

describe("typed auth operations", () => {
  it("signs in through Better Auth and returns only the sanitized local destination", async () => {
    const signInEmail = vi.fn().mockResolvedValue({
      data: { redirect: true, url: "https://attacker.test/ignored" },
      error: null,
    });
    const client = authClient({ signInEmail });

    const result = await submitSignIn(client, {
      callbackURL: "//attacker.test/steal",
      email: "  MEMBER@DOMAIN.TEST ",
      password: "CorrectHorseBatteryStaple!42",
    });

    // No callbackURL: Better Auth's redirect plugin would start a second navigation.
    expect(signInEmail).toHaveBeenCalledWith({
      email: "member@domain.test",
      password: "CorrectHorseBatteryStaple!42",
    });
    return expect(result).toEqual({
      destination: "/dashboard",
      status: "success",
    });
  });

  it("returns an actionable verification recovery for unverified sign-in", async () => {
    const client = authClient({
      signInEmail: vi.fn().mockResolvedValue({
        data: null,
        error: {
          code: "EMAIL_NOT_VERIFIED",
          message: "Email not verified",
          status: 403,
        },
      }),
    });

    return await expect(
      submitSignIn(client, {
        callbackURL: "/feature-items",
        email: "member@domain.test",
        password: "CorrectHorseBatteryStaple!42",
      })
    ).resolves.toEqual({
      actionHref: "/verify-email",
      actionLabel: "Send another verification email",
      message: "Verify your email before signing in.",
      status: "error",
    });
  });

  it("names a suspended account and does not mislabel it as unverified", async () => {
    const client = authClient({
      signInEmail: vi.fn().mockResolvedValue({
        data: null,
        error: {
          code: "ACCOUNT_SUSPENDED",
          message: "Account is unavailable",
          status: 403,
        },
      }),
    });

    return await expect(
      submitSignIn(client, {
        callbackURL: "/dashboard",
        email: "member@domain.test",
        password: "CorrectHorseBatteryStaple!42",
      })
    ).resolves.toEqual({
      message: "This account is suspended. Contact the project administrator.",
      status: "error",
    });
  });

  it("signs up without inventing a session or success destination", async () => {
    const signUpEmail = vi.fn().mockResolvedValue({
      data: { user: { id: "synthetic-or-real" } },
      error: null,
    });
    const client = authClient({ signUpEmail });

    const result = await submitSignUp(client, {
      email: " Member@Domain.Test ",
      name: "Member Example",
      password: "CorrectHorseBatteryStaple!42",
    });

    expect(signUpEmail).toHaveBeenCalledWith({
      callbackURL: "/verify-email?verified=1",
      email: "member@domain.test",
      name: "Member Example",
      password: "CorrectHorseBatteryStaple!42",
    });
    return expect(result).toEqual({
      message: SAFE_ACCOUNT_EMAIL_MESSAGE,
      status: "success",
    });
  });

  it("keeps forgot-password and verification resend responses enumeration-safe", async () => {
    const requestPasswordReset = vi
      .fn()
      .mockResolvedValue({ data: {}, error: null });
    const sendVerificationEmail = vi
      .fn()
      .mockResolvedValue({ data: {}, error: null });
    const client = authClient({ requestPasswordReset, sendVerificationEmail });

    await expect(
      submitForgotPassword(client, " Member@Domain.Test ")
    ).resolves.toEqual({
      message: SAFE_ACCOUNT_EMAIL_MESSAGE,
      status: "success",
    });
    await expect(
      submitVerificationEmail(client, " Member@Domain.Test ")
    ).resolves.toEqual({
      message: SAFE_ACCOUNT_EMAIL_MESSAGE,
      status: "success",
    });
    expect(requestPasswordReset).toHaveBeenCalledWith({
      email: "member@domain.test",
      redirectTo: "/reset-password",
    });
    return expect(sendVerificationEmail).toHaveBeenCalledWith({
      callbackURL: "/verify-email?verified=1",
      email: "member@domain.test",
    });
  });

  it("requires an in-memory reset token and maps invalid or expired tokens to recovery", async () => {
    const resetPassword = vi.fn().mockResolvedValue({ data: {}, error: null });
    const client = authClient({ resetPassword });

    await expect(
      submitResetPassword(client, {
        newPassword: "NewCorrectHorseBatteryStaple!84",
        token: undefined,
      })
    ).resolves.toEqual({
      actionHref: "/forgot-password",
      actionLabel: "Request a new link",
      message: "This password reset link is invalid or has expired.",
      status: "error",
    });
    expect(resetPassword).not.toHaveBeenCalled();

    for (const malformedToken of [
      "short",
      "a".repeat(15),
      "a".repeat(4097),
      "token with spaces",
      "tökén-value-that-is-long-enough",
    ]) {
      await expect(
        submitResetPassword(client, {
          newPassword: "NewCorrectHorseBatteryStaple!84",
          token: malformedToken,
        })
      ).resolves.toEqual({
        actionHref: "/forgot-password",
        actionLabel: "Request a new link",
        message: "This password reset link is invalid or has expired.",
        status: "error",
      });
    }
    expect(resetPassword).not.toHaveBeenCalled();

    const invalidClient = authClient({
      resetPassword: vi.fn().mockResolvedValue({
        data: null,
        error: { code: "INVALID_TOKEN", message: "Invalid token", status: 400 },
      }),
    });
    return await expect(
      submitResetPassword(invalidClient, {
        newPassword: "NewCorrectHorseBatteryStaple!84",
        token: "one-time-reset-token",
      })
    ).resolves.toEqual({
      actionHref: "/forgot-password",
      actionLabel: "Request a new link",
      message: "This password reset link is invalid or has expired.",
      status: "error",
    });
  });

  it("never includes the reset token in the result or logs", async () => {
    const token = "one-time-reset-token";
    const resetPassword = vi.fn().mockResolvedValue({ data: {}, error: null });
    const consoleLog = vi
      .spyOn(console, "log")
      .mockImplementation(() => undefined);
    const consoleWarn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const result = await submitResetPassword(authClient({ resetPassword }), {
      newPassword: "NewCorrectHorseBatteryStaple!84",
      token,
    });

    expect(resetPassword).toHaveBeenCalledWith({
      newPassword: "NewCorrectHorseBatteryStaple!84",
      token,
    });
    expect(JSON.stringify(result)).not.toContain(token);
    return expect(
      [consoleLog, consoleWarn, consoleError].flatMap((spy) => spy.mock.calls)
    ).toEqual([]);
  });

  it("distinguishes deactivated, rejected, and unreachable sign-in attempts", async () => {
    const input = {
      callbackURL: "/dashboard",
      email: "member@domain.test",
      password: "CorrectHorseBatteryStaple!42",
    };
    await expect(
      submitSignIn(
        authClient({
          signInEmail: vi.fn().mockResolvedValue({
            data: null,
            error: {
              code: "ACCOUNT_DEACTIVATED",
              message: "private provider detail",
            },
          }),
        }),
        input
      )
    ).resolves.toEqual({
      message:
        "This account is deactivated. Contact the project administrator.",
      status: "error",
    });
    await expect(
      submitSignIn(
        authClient({
          signInEmail: vi.fn().mockResolvedValue({
            data: null,
            error: {
              code: "INVALID_CREDENTIALS",
              message: "private provider detail",
            },
          }),
        }),
        input
      )
    ).resolves.toEqual({
      actionHref: "/forgot-password",
      actionLabel: "Reset your password",
      message:
        "The email or password was not accepted. Check both fields and try again.",
      status: "error",
    });
    return await expect(
      submitSignIn(
        authClient({
          signInEmail: vi.fn().mockRejectedValue(new Error("network details")),
        }),
        input
      )
    ).resolves.toEqual({
      message:
        "We could not complete the request. Check your connection and try again.",
      status: "error",
    });
  });

  it("returns guest sign-in guidance, rate-limit errors, and disabled errors on sign-up", async () => {
    const input = {
      email: "friend@example.test",
      guestMode: true,
      name: "Friend",
      password: "CorrectHorseBatteryStaple!42",
    };

    await expect(submitSignUp(authClient(), input)).resolves.toEqual({
      actionHref: "/sign-in",
      actionLabel: "Sign in to your guest account",
      message: SAFE_GUEST_SIGN_UP_MESSAGE,
      status: "success",
    });

    await expect(
      submitSignUp(
        authClient({
          signUpEmail: vi.fn().mockResolvedValue({
            data: null,
            error: { message: "rate limited", status: 429 },
          }),
        }),
        input
      )
    ).resolves.toEqual({
      message:
        "Too many account creation attempts. Wait a few minutes, then try again.",
      status: "error",
    });

    for (const code of [
      "EMAIL_AND_PASSWORD_SIGN_UP_IS_DISABLED",
      "SIGN_UP_DISABLED",
    ]) {
      await expect(
        submitSignUp(
          authClient({
            signUpEmail: vi.fn().mockResolvedValue({
              data: null,
              error: { code, message: "disabled", status: 400 },
            }),
          }),
          input
        )
      ).resolves.toEqual({
        message: "Account creation is currently disabled.",
        status: "error",
      });
    }
  });

  it("asks for another password when the new one is in a known breach", async () => {
    const breached = {
      data: null,
      error: { code: "PASSWORD_COMPROMISED", message: "detail", status: 400 },
    };
    const client = authClient({
      resetPassword: vi.fn().mockResolvedValue(breached),
      signUpEmail: vi.fn().mockResolvedValue(breached),
    });
    const breachedPassword = {
      message:
        "This password appears in a known data breach. Choose a different password.",
      status: "error",
    };

    await expect(
      submitSignUp(client, {
        email: "member@domain.test",
        name: "Member Example",
        password: "CorrectHorseBatteryStaple!42",
      })
    ).resolves.toEqual(breachedPassword);
    return await expect(
      submitResetPassword(client, {
        newPassword: "NewCorrectHorseBatteryStaple!84",
        token: "one-time-reset-token",
      })
    ).resolves.toEqual(breachedPassword);
  });

  it("names a sign-in rate limit instead of a wrong password", async () => {
    const client = authClient({
      signInEmail: vi.fn().mockResolvedValue({
        data: null,
        error: { message: "Too many requests.", status: 429 },
      }),
    });

    return await expect(
      submitSignIn(client, {
        callbackURL: "/dashboard",
        email: "member@domain.test",
        password: "CorrectHorseBatteryStaple!42",
      })
    ).resolves.toEqual({
      message: "Too many sign-in attempts. Wait a few minutes, then try again.",
      status: "error",
    });
  });

  it("handles passkey sign-in success, destination normalization, error mappings, and transport failure", async () => {
    const okClient = authClient({
      signInPasskey: vi.fn().mockResolvedValue({
        data: { session: { id: "s1" } },
        error: null,
      }),
    });
    await expect(
      submitPasskeySignIn(okClient, "/dashboard?tab=live")
    ).resolves.toEqual({
      destination: "/dashboard?tab=live",
      status: "success",
    });
    await expect(
      submitPasskeySignIn(okClient, "https://evil.example")
    ).resolves.toEqual({
      destination: "/dashboard",
      status: "success",
    });

    const cases: readonly Readonly<{
      error: Readonly<{ code?: string; status?: number; message?: string }>;
      expected: string;
    }>[] = [
      {
        error: { status: 429 },
        expected:
          "Too many sign-in attempts. Wait a few minutes, then try again.",
      },
      {
        error: { code: "AUTH_CANCELLED" },
        expected:
          "Passkey sign-in was cancelled. Try again or sign in with email and password.",
      },
      {
        error: { code: "ERROR_CEREMONY_ABORTED" },
        expected:
          "Passkey sign-in was cancelled. Try again or sign in with email and password.",
      },
      {
        error: { code: "PASSKEY_NOT_FOUND" },
        expected:
          "No passkey was found for this site. Sign in with email and password instead.",
      },
      {
        error: { code: "PASSKEY_UV_REQUIRED" },
        expected:
          "Passkey verification was not completed. Try again or sign in with email and password.",
      },
      {
        error: { code: "ACCOUNT_SUSPENDED" },
        expected:
          "This account is suspended. Contact the project administrator.",
      },
      {
        error: { code: "ACCOUNT_DEACTIVATED" },
        expected:
          "This account is deactivated. Contact the project administrator.",
      },
      {
        error: { code: "UNKNOWN" },
        expected:
          "Passkey sign-in could not be completed. Try again or sign in with email and password.",
      },
    ];
    for (const entry of cases) {
      const errClient = authClient({
        signInPasskey: vi.fn().mockResolvedValue({
          data: null,
          error: entry.error,
        }),
      });
      await expect(
        submitPasskeySignIn(errClient, "/dashboard")
      ).resolves.toEqual({
        message: entry.expected,
        status: "error",
      });
    }

    const unverifiedClient = authClient({
      signInPasskey: vi.fn().mockResolvedValue({
        data: null,
        error: { code: "EMAIL_NOT_VERIFIED" },
      }),
    });
    await expect(
      submitPasskeySignIn(unverifiedClient, "/dashboard")
    ).resolves.toEqual({
      actionHref: "/verify-email",
      actionLabel: "Send another verification email",
      message: "Verify your email before signing in.",
      status: "error",
    });

    const offlineClient = authClient({
      signInPasskey: vi.fn().mockRejectedValue(new Error("offline")),
    });
    await expect(
      submitPasskeySignIn(offlineClient, "/dashboard")
    ).resolves.toEqual({
      message:
        "We could not complete the request. Check your connection and try again.",
      status: "error",
    });
  });

  return it("keeps account-email provider denials and transport failures generic", async () => {
    const providerDenial = {
      data: null,
      error: { code: "PROVIDER_FAILURE", message: "private provider detail" },
    };
    const deniedClient = authClient({
      requestPasswordReset: vi.fn().mockResolvedValue(providerDenial),
      sendVerificationEmail: vi.fn().mockResolvedValue(providerDenial),
      signUpEmail: vi.fn().mockResolvedValue(providerDenial),
    });
    const connectionFailure = {
      message:
        "We could not complete the request. Check your connection and try again.",
      status: "error",
    };

    await expect(
      submitSignUp(deniedClient, {
        email: "member@domain.test",
        name: "Member Example",
        password: "CorrectHorseBatteryStaple!42",
      })
    ).resolves.toEqual(connectionFailure);
    await expect(
      submitForgotPassword(deniedClient, "member@domain.test")
    ).resolves.toEqual(connectionFailure);
    await expect(
      submitVerificationEmail(deniedClient, "member@domain.test")
    ).resolves.toEqual(connectionFailure);

    const offlineClient = authClient({
      requestPasswordReset: vi.fn().mockRejectedValue(new Error("offline")),
      resetPassword: vi.fn().mockRejectedValue(new Error("offline")),
      sendVerificationEmail: vi.fn().mockRejectedValue(new Error("offline")),
      signUpEmail: vi.fn().mockRejectedValue(new Error("offline")),
    });
    await expect(
      submitSignUp(offlineClient, {
        email: "member@domain.test",
        name: "Member Example",
        password: "CorrectHorseBatteryStaple!42",
      })
    ).resolves.toEqual(connectionFailure);
    await expect(
      submitForgotPassword(offlineClient, "member@domain.test")
    ).resolves.toEqual(connectionFailure);
    await expect(
      submitVerificationEmail(offlineClient, "member@domain.test")
    ).resolves.toEqual(connectionFailure);
    return await expect(
      submitResetPassword(offlineClient, {
        newPassword: "NewCorrectHorseBatteryStaple!84",
        token: "one-time-reset-token",
      })
    ).resolves.toEqual(connectionFailure);
  });
});

describe("PasswordField accessibility", () =>
  it("renders a labeled password input and a 44px visibility control", () => {
    const markup = renderToStaticMarkup(
      createElement(PasswordField, {
        id: "password",
        label: "Password",
        name: "password",
        onBlur: () => undefined,
        onChange: () => undefined,
        value: "secret",
      })
    );

    expect(markup).toContain('for="password"');
    expect(markup).toContain('id="password"');
    expect(markup).toContain('type="password"');
    expect(markup).toContain('aria-label="Show password"');
    expect(markup).toContain('aria-pressed="false"');
    return expect(markup).toContain("min-h-11");
  }));
