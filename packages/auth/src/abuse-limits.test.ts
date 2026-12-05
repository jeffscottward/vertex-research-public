import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  allowEnrollmentEmail: undefined as
    | ((email: string) => Promise<boolean>)
    | undefined,
  betterAuth: vi.fn((options: unknown) => ({ options })),
  consume: vi.fn(),
  drizzleAdapter: vi.fn(() => ({ id: "drizzle-adapter" })),
  set: vi.fn(),
}));

vi.mock("better-auth", () => ({ betterAuth: mocks.betterAuth }));
vi.mock("@better-auth/drizzle-adapter", () => ({
  drizzleAdapter: mocks.drizzleAdapter,
}));
vi.mock("./rate-limit-storage.ts", () => ({
  createAtomicAuthRateLimitStorage: () => ({
    consume: mocks.consume,
    get: vi.fn(),
    set: mocks.set,
  }),
}));
vi.mock("./passkey-factor.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof PasskeyFactorModule>();
  return {
    ...actual,
    createPasskeyFactorPlugin: (pluginOptions: PasskeyFactorPluginOptions) => {
      mocks.allowEnrollmentEmail = pluginOptions.allowEnrollmentEmail;
      return actual.createPasskeyFactorPlugin(pluginOptions);
    },
  };
});

import type { EmailPort } from "@darkfactory/email";
import type { SemanticEvent } from "@darkfactory/observability/port";
import type * as PasskeyFactorModule from "./passkey-factor.ts";
import type { PasskeyFactorPluginOptions } from "./passkey-factor.ts";
import {
  type AuthObservabilityOptions,
  createAuth,
  EMAIL_VERIFICATION_DELIVERY_ERROR_CODE,
  PASSWORD_RESET_DELIVERY_ERROR_CODE,
  PASSWORD_RESET_DELIVERY_FAILED_EVENT,
} from "./server.ts";

const BASE_URL = "https://darkfactory.localhost";
const AUTH_SECRET = "auth-test-secret-with-at-least-32-characters";
const EMAIL = "member@domain.test";

type DeliveryCallback = (
  input: Readonly<{
    user: Readonly<{ id: string; email: string; name: string }>;
    url: string;
    token: string;
  }>
) => Promise<void>;

type BeforeHook = (context: {
  path: string;
  body?: unknown;
  context: unknown;
}) => Promise<unknown>;

type AfterHook = (context: {
  path: string;
  context: unknown;
}) => Promise<unknown>;

type CapturedAuthOptions = Readonly<{
  hooks: Readonly<{ before: BeforeHook; after: AfterHook }>;
  plugins: readonly Readonly<{
    id: string;
    options?: Readonly<{ enabled?: boolean }>;
  }>[];
  rateLimit: Readonly<{
    customRules: Readonly<
      Record<string, Readonly<{ window: number; max: number }>>
    >;
  }>;
  emailAndPassword: Readonly<{ sendResetPassword: DeliveryCallback }>;
  emailVerification: Readonly<{ sendVerificationEmail: DeliveryCallback }>;
}>;

const delivered = {
  artifactPath: "/tmp/mail.html",
  provider: "preview",
  status: "previewed",
} as const;

const createEmail = () => {
  const email: EmailPort = {
    sendEmailVerification: vi.fn().mockResolvedValue(delivered),
    sendPasswordReset: vi.fn().mockResolvedValue(delivered),
  };
  return email;
};

const profileDatabase = {
  insert: () => ({
    values: () => ({ onConflictDoNothing: async () => undefined }),
  }),
  transaction: async (
    operation: (transaction: unknown) => Promise<unknown>
  ): Promise<unknown> => await operation(profileDatabase),
};

const configure = (
  email: EmailPort,
  overrides: Readonly<{
    database?: unknown;
    rateLimitEnabled?: boolean;
    passwordBreachCheck?: boolean;
    observability?: AuthObservabilityOptions;
  }> = {}
) =>
  (
    createAuth({
      baseURL: BASE_URL,
      // Enough of a database for the post-sign-in profile provisioning.
      database: (overrides.database ?? profileDatabase) as never,
      email,
      rateLimitEnabled: overrides.rateLimitEnabled ?? true,
      scheduleBackgroundTask: () => undefined,
      secret: AUTH_SECRET,
      ...(overrides.passwordBreachCheck === undefined
        ? {}
        : { passwordBreachCheck: overrides.passwordBreachCheck }),
      ...(overrides.observability === undefined
        ? {}
        : { observability: overrides.observability }),
    }) as unknown as { options: CapturedAuthOptions }
  ).options;

const deliveryInput = {
  token: "t",
  url: `${BASE_URL}/api/auth/verify-email?token=t`,
  user: { email: EMAIL, id: "user-1", name: "Member Example" },
};

const hmacHex = async (value: string): Promise<string> => {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(AUTH_SECRET),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"]
  );
  const digest = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

describe("auth abuse limits", () => {
  beforeEach(() => {
    mocks.allowEnrollmentEmail = undefined;
    mocks.betterAuth.mockClear();
    mocks.consume.mockReset();
    mocks.set.mockReset();
    mocks.consume.mockResolvedValue({ allowed: true, retryAfter: null });
  });

  it("limits sign-up per client to five attempts per hour", () => {
    const options = configure(createEmail());

    return expect(options.rateLimit.customRules["/sign-up/email"]).toEqual({
      max: 5,
      window: 3600,
    });
  });

  it("checks new passwords against the breached-password corpus by default", () => {
    const plugin = configure(createEmail()).plugins.find(
      (candidate) => candidate.id === "have-i-been-pwned"
    );

    return expect(plugin?.options?.enabled).toBe(true);
  });

  it("can disable the breached-password check for offline test runtimes", () => {
    const plugin = configure(createEmail(), {
      passwordBreachCheck: false,
    }).plugins.find((candidate) => candidate.id === "have-i-been-pwned");

    return expect(plugin?.options?.enabled).toBe(false);
  });

  it("limits email sign-in per account with a keyed digest", async () => {
    const before = configure(createEmail()).hooks.before;

    await before({
      body: { email: "  Member@Domain.TEST ", password: "pw" },
      context: {},
      path: "/sign-in/email",
    });

    expect(mocks.consume).toHaveBeenCalledOnce();
    const [key, rule] = mocks.consume.mock.calls[0] ?? [];
    expect(key).toBe(`sign-in-email:${await hmacHex(EMAIL)}`);
    expect(String(key)).not.toContain(EMAIL);
    expect(String(key)).not.toContain(
      await globalThis.crypto.subtle
        .digest("SHA-256", new TextEncoder().encode(EMAIL))
        .then((digest) => Buffer.from(digest).toString("hex"))
    );
    return expect(rule).toEqual({ max: 10, window: 900 });
  });

  it("rejects an email sign-in when the account limit is exhausted", async () => {
    mocks.consume.mockResolvedValue({ allowed: false, retryAfter: 120 });
    const before = configure(createEmail()).hooks.before;

    return await expect(
      before({
        body: { email: EMAIL, password: "pw" },
        context: {},
        path: "/sign-in/email",
      })
    ).rejects.toMatchObject({ statusCode: 429 });
  });

  it("sends a one-second retry-after when the store gives no wait time", async () => {
    mocks.consume.mockResolvedValue({ allowed: false, retryAfter: null });
    const before = configure(createEmail()).hooks.before;

    const failure = await before({
      body: { email: EMAIL, password: "pw" },
      context: {},
      path: "/sign-in/email",
    }).catch((error: unknown) => error);

    return expect(failure).toMatchObject({
      headers: { "retry-after": "1" },
      statusCode: 429,
    });
  });

  it("clears the account limit after a successful sign-in", async () => {
    const after = configure(createEmail()).hooks.after;
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);

    await after({
      context: {
        newSession: {
          user: {
            email: " Member@Domain.TEST",
            id: "user-1",
            name: "Member Example",
          },
        },
      },
      path: "/sign-in/email",
    });

    const key = `sign-in-email:${await hmacHex(EMAIL)}`;
    vi.restoreAllMocks();
    return expect(mocks.set.mock.calls).toEqual([
      [key, { count: 0, key, lastRequest: 1_800_000_000_000 }],
    ]);
  });

  it("does not touch the account limit after a sign-in when rate limiting is disabled", async () => {
    const after = configure(createEmail(), { rateLimitEnabled: false }).hooks
      .after;

    await after({
      context: {
        newSession: {
          user: { email: EMAIL, id: "user-1", name: "Member Example" },
        },
      },
      path: "/sign-in/email",
    });

    return expect(mocks.set).not.toHaveBeenCalled();
  });

  it.each([
    ["rate limiting is disabled", "/sign-in/email", false],
    ["the path is not sign-in", "/sign-up/email", true],
  ] as const)(
    "does not consume the account limit when %s",
    async (_case, path, rateLimitEnabled) => {
      const before = configure(createEmail(), { rateLimitEnabled }).hooks
        .before;

      await before({ body: { email: EMAIL }, context: {}, path });

      return expect(mocks.consume).not.toHaveBeenCalled();
    }
  );

  it("caps verification and reset mail per recipient in separate buckets and skips silently", async () => {
    const email = createEmail();
    const emit = vi.fn();
    const options = configure(email, {
      observability: { requestId: "req-cap-skip", sink: { emit } },
    });
    mocks.consume.mockResolvedValue({ allowed: false, retryAfter: 600 });

    await expect(
      options.emailVerification.sendVerificationEmail(deliveryInput)
    ).resolves.toBeUndefined();
    await expect(
      options.emailAndPassword.sendResetPassword(deliveryInput)
    ).resolves.toBeUndefined();

    expect(email.sendEmailVerification).not.toHaveBeenCalled();
    expect(email.sendPasswordReset).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    const digest = await hmacHex(EMAIL);
    return expect(mocks.consume.mock.calls).toEqual([
      [`auth-email-verification:${digest}`, { max: 5, window: 3600 }],
      [`auth-email-reset:${digest}`, { max: 5, window: 3600 }],
    ]);
  });

  it("maps a recipient-cap store failure to the normalized delivery errors and logs the reset error name", async () => {
    const email = createEmail();
    const events: SemanticEvent[] = [];
    const options = configure(email, {
      observability: {
        requestId: "req-cap-store-down",
        sink: {
          emit: (event) => {
            events.push(event);
          },
        },
      },
    });
    mocks.consume.mockImplementation(async () => {
      throw Object.assign(new Error(`store down for ${EMAIL}`), {
        name: "DatabaseError",
      });
    });

    await expect(
      options.emailVerification.sendVerificationEmail(deliveryInput)
    ).rejects.toMatchObject({
      body: { code: EMAIL_VERIFICATION_DELIVERY_ERROR_CODE },
    });
    await expect(
      options.emailAndPassword.sendResetPassword(deliveryInput)
    ).rejects.toMatchObject({
      body: { code: PASSWORD_RESET_DELIVERY_ERROR_CODE },
    });
    expect(email.sendEmailVerification).not.toHaveBeenCalled();
    expect(email.sendPasswordReset).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      attributes: {
        errorName: "DatabaseError",
        stage: "recipient-rate-limit",
      },
      correlation: {
        requestId: "req-cap-store-down",
        route: "/api/auth/request-password-reset",
      },
      errorCategory: "DatabaseError",
      name: PASSWORD_RESET_DELIVERY_FAILED_EVENT,
      outcome: "failure",
    });
    const serialized = JSON.stringify(events[0]);
    expect(serialized).not.toContain(EMAIL);
    return expect(serialized).not.toContain("store down");
  });

  it("delivers mail within the recipient cap", async () => {
    const email = createEmail();
    const options = configure(email);

    await options.emailVerification.sendVerificationEmail(deliveryInput);
    await options.emailAndPassword.sendResetPassword(deliveryInput);

    expect(email.sendEmailVerification).toHaveBeenCalledOnce();
    return expect(email.sendPasswordReset).toHaveBeenCalledOnce();
  });

  it("does not consume the recipient cap when rate limiting is disabled", async () => {
    const email = createEmail();
    const options = configure(email, { rateLimitEnabled: false });

    await options.emailVerification.sendVerificationEmail(deliveryInput);

    expect(mocks.consume).not.toHaveBeenCalled();
    return expect(email.sendEmailVerification).toHaveBeenCalledOnce();
  });

  it("configures passkey sign-in and enrollment email rate limits, clears limit after passkey sign-in, and requires UV and verified email", async () => {
    const selectQueue: unknown[][] = [
      [{ emailVerified: true }],
      [{ emailVerified: false }],
      [],
    ];
    const passkeyDb = {
      ...profileDatabase,
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => selectQueue.shift() ?? []),
            })),
          })),
        })),
      })),
    };
    const options = configure(createEmail(), { database: passkeyDb });
    expect(
      options.rateLimit.customRules["/passkey/generate-authenticate-options"]
    ).toEqual({ max: 20, window: 60 });
    expect(
      options.rateLimit.customRules["/passkey/verify-authentication"]
    ).toEqual({ max: 10, window: 60 });
    expect(
      options.rateLimit.customRules["/passkey-factor/send-enrollment-code"]
    ).toEqual({ max: 3, window: 300 });

    await options.hooks.after({
      context: {
        newSession: {
          user: { email: EMAIL, id: "user-1", name: "Member Example" },
        },
      },
      path: "/passkey/verify-authentication",
    });
    expect(mocks.set).toHaveBeenCalledOnce();

    const passkeyPlugin = options.plugins.find((p) => p.id === "passkey") as
      | {
          options?: {
            authentication?: {
              afterVerification?: (args: {
                clientData: { id: string };
                verification: {
                  authenticationInfo: { userVerified: boolean };
                };
              }) => Promise<void>;
            };
          };
        }
      | undefined;
    const afterVerification =
      passkeyPlugin?.options?.authentication?.afterVerification;
    expect(afterVerification).toBeTypeOf("function");
    await expect(
      afterVerification?.({
        clientData: { id: "cred-1" },
        verification: { authenticationInfo: { userVerified: true } },
      })
    ).resolves.toBeUndefined();
    await expect(
      afterVerification?.({
        clientData: { id: "cred-1" },
        verification: { authenticationInfo: { userVerified: false } },
      })
    ).rejects.toThrow("Passkey user verification is required");
    await expect(
      afterVerification?.({
        clientData: { id: "cred-unverified" },
        verification: { authenticationInfo: { userVerified: true } },
      })
    ).rejects.toMatchObject({
      body: { code: "EMAIL_NOT_VERIFIED" },
      status: "FORBIDDEN",
    });
    await expect(
      afterVerification?.({
        clientData: { id: "cred-missing" },
        verification: { authenticationInfo: { userVerified: true } },
      })
    ).rejects.toMatchObject({
      body: { code: "EMAIL_NOT_VERIFIED" },
      status: "FORBIDDEN",
    });

    expect(mocks.allowEnrollmentEmail).toBeTypeOf("function");
    mocks.consume.mockResolvedValueOnce({ allowed: true, retryAfter: null });
    await expect(mocks.allowEnrollmentEmail?.(EMAIL)).resolves.toBe(true);
    mocks.consume.mockResolvedValueOnce({ allowed: false, retryAfter: 60 });
    await expect(mocks.allowEnrollmentEmail?.(EMAIL)).resolves.toBe(false);
  });
});
