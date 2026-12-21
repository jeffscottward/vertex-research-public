// What: Better Auth factory (createAuth) with Drizzle adapter, email delivery and user resource provisioning.
// Used by: apps/web/src/server/request-scope.ts, apps/operator/src/server/operator-auth.ts.
// See: docs/debugging.md#symptom--where-to-look (Auth cookie missing); packages/auth/src/db.ts.
import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
// biome-ignore lint/performance/noNamespaceImport: Drizzle consumes the complete schema module object as its relational schema.
import * as databaseSchema from "@darkfactory/db/schema";
import {
  passkeys,
  profiles,
  USER_ROLES,
  USER_STATUSES,
  type UserRole,
  type UserStatus,
  userPreferences,
  users,
} from "@darkfactory/db/schema";
import {
  type Database,
  type DatabaseExecutor,
  type Transaction,
  withTransaction,
} from "@darkfactory/db/server";
import type {
  EmailDeliveryFailureCode,
  EmailDeliveryResult,
  EmailPort,
  EmailProvider,
} from "@darkfactory/email";
import type {
  SemanticEvent,
  StructuredEventSink,
} from "@darkfactory/observability/port";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { haveIBeenPwned } from "better-auth/plugins/haveibeenpwned";
import { eq } from "drizzle-orm";

import { createPasskeyFactorPlugin } from "./passkey-factor.ts";
import { createAtomicAuthRateLimitStorage } from "./rate-limit-storage.ts";
import { canonicalRequestPath } from "./request-path.ts";

export {
  generateEnrollmentCode,
  hashCredentialId,
  hashEnrollmentCode,
  issueEnrollmentCode,
  resetSecondFactor,
} from "./passkey-enrollment.ts";
export { createAtomicAuthRateLimitStorage } from "./rate-limit-storage.ts";
export { canonicalRequestPath } from "./request-path.ts";

import {
  AGENT_API_KEY_HEADER,
  AGENT_API_KEY_NAME_MAX,
  AGENT_API_KEY_PERMISSIONS,
  AGENT_API_KEY_PREFIX,
  AGENT_API_KEY_READ_PERMISSIONS,
  type AgentApiKeyAccess,
  type AgentApiKeyPrincipal,
  AgentApiKeyRateLimitedError,
  type AgentApiKeyRecord,
  type AgentApiKeyService,
  AUTH_BASE_URL,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type AuthSecondFactorMode,
  type AuthSignUpMode,
  agentApiKeyAccessFrom,
  type SafeAuthSession,
  SESSION_LIFETIME_SECONDS,
} from "./types.ts";

const DEFAULT_RESET_PASSWORD_EXPIRES_IN_SECONDS = 60 * 60;
const DEFAULT_VERIFICATION_EMAIL_EXPIRES_IN_SECONDS = 60 * 60;
const MIN_VERIFICATION_EMAIL_EXPIRES_IN_SECONDS = 60;
const MAX_VERIFICATION_EMAIL_EXPIRES_IN_SECONDS = 24 * 60 * 60;
const DEFAULT_VERIFICATION_RATE_LIMIT_MAX = 5;
const DEFAULT_SIGN_IN_RATE_LIMIT_MAX = 10;
// Per-client sign-up limit: each accepted sign-up sends one verification email.
const SIGN_UP_RATE_LIMIT = { max: 5, window: 60 * 60 } as const;
// Per-account sign-in limit: a per-IP limit alone does not stop credential
// stuffing that rotates client addresses against one account. A successful
// sign-in clears it, so only attempts since the last success count.
const ACCOUNT_SIGN_IN_RATE_LIMIT = { max: 10, window: 15 * 60 } as const;
// Per-recipient mail limit (email pumping). Verification and reset mail use
// separate buckets, so reset requests cannot use up verification mail.
const RECIPIENT_EMAIL_RATE_LIMIT = { max: 5, window: 60 * 60 } as const;
const SAFE_RESET_RESPONSE = {
  message:
    "If this email exists in our system, check your email for the reset link",
  status: true,
} as const;
const SAFE_SIGN_UP_RESPONSE = {
  message:
    "If this email can be registered, check your email for a verification link",
  status: true,
} as const;
const SAFE_GUEST_SIGN_UP_RESPONSE = {
  message:
    "If this email can be registered, your guest account is ready. Sign in with your email and password.",
  status: true,
} as const;
const SIGN_UP_RESPONSE_FLOOR_MILLISECONDS = 250;
const DUPLICATE_SIGN_UP_ERROR_CODE = "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL";

export const PASSWORD_RESET_DELIVERY_ERROR_CODE =
  "PASSWORD_RESET_DELIVERY_FAILED" as const;
export const PASSWORD_RESET_DELIVERY_FAILED_EVENT =
  "auth.password-reset.delivery-failed" as const;
export const EMAIL_VERIFICATION_DELIVERY_ERROR_CODE =
  "EMAIL_VERIFICATION_DELIVERY_FAILED" as const;

const PASSWORD_RESET_ROUTE = "/api/auth/request-password-reset" as const;
const SAFE_ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;

export type AuthObservabilityOptions = Readonly<{
  sink: StructuredEventSink;
  requestId: string;
}>;

type PasswordResetDeliveryFailureDetail =
  | Readonly<{
      stage: "email-delivery";
      code: EmailDeliveryFailureCode;
      provider: EmailProvider;
      retryable: boolean;
    }>
  | Readonly<{
      stage: "recipient-rate-limit" | "email-delivery";
      errorName: string;
    }>;

const safeErrorName = (error: unknown): string => {
  if (!(error instanceof Error)) return "UnknownError";
  let rawName: unknown;
  try {
    rawName = error.name;
  } catch {
    return "Error";
  }
  if (typeof rawName !== "string") return "Error";
  const name = rawName.trim();
  return SAFE_ERROR_NAME_PATTERN.test(name) ? name : "Error";
};

const emitPasswordResetDeliveryFailure = async (
  observability: AuthObservabilityOptions | undefined,
  detail: PasswordResetDeliveryFailureDetail
): Promise<void> => {
  if (!observability) return;
  const eventId = globalThis.crypto.randomUUID();
  const requestId = observability.requestId.trim() || eventId;
  const errorCategory = "code" in detail ? detail.code : detail.errorName;
  const event: SemanticEvent = Object.freeze({
    action: "send-password-reset",
    attributes: Object.freeze({ ...detail }),
    correlation: Object.freeze({
      requestId,
      route: PASSWORD_RESET_ROUTE,
    }),
    errorCategory,
    eventId,
    name: PASSWORD_RESET_DELIVERY_FAILED_EVENT,
    occurredAt: new Date().toISOString(),
    outcome: "failure",
    source: "web",
  });
  await Promise.resolve()
    .then(() => observability.sink.emit(event))
    .catch(() => undefined);
};

const emailVerificationDeliveryError = (): APIError => {
  return new APIError("SERVICE_UNAVAILABLE", {
    code: EMAIL_VERIFICATION_DELIVERY_ERROR_CODE,
    message: "Email verification delivery is unavailable",
  });
};

const passwordResetDeliveryError = (): APIError => {
  return new APIError("SERVICE_UNAVAILABLE", {
    code: PASSWORD_RESET_DELIVERY_ERROR_CODE,
    message: "Password reset delivery is unavailable",
  });
};

export type AuthFactoryOptions = Readonly<{
  database: Database;
  secret: string;
  email: EmailPort;
  baseURL?: string;
  scheduleBackgroundTask: (task: Promise<unknown>) => void;
  observability?: AuthObservabilityOptions;
  trustedOrigins?: readonly string[];
  resetPasswordTokenExpiresInSeconds?: number;
  verificationEmailTokenExpiresInSeconds?: number;
  resetRateLimitMax?: number;
  verificationRateLimitMax?: number;
  signInRateLimitMax?: number;
  rateLimitEnabled?: boolean;
  secondFactor?: AuthSecondFactorMode;
  signUp?: AuthSignUpMode;
  operatorEmails?: readonly string[];
  /**
   * Rejects new passwords found in the Have I Been Pwned corpus (k-anonymity:
   * only a 5-character SHA-1 prefix leaves the server). Defaults to true.
   * Disable only for offline test runtimes.
   */
  passwordBreachCheck?: boolean;
  generateId?: (options: {
    model: string;
    size?: number | undefined;
  }) => string;
}>;

export type ProvisionableUser = Readonly<{
  id: string;
  name: string;
}>;

const supportsTransactions = (database: Database): boolean => {
  return (
    typeof (database as unknown as { transaction?: unknown }).transaction ===
    "function"
  );
};

const resetExpiry = (options: AuthFactoryOptions): number => {
  const seconds =
    options.resetPasswordTokenExpiresInSeconds ??
    DEFAULT_RESET_PASSWORD_EXPIRES_IN_SECONDS;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds % 60 !== 0) {
    throw new RangeError(
      "resetPasswordTokenExpiresInSeconds must be a positive whole-minute integer"
    );
  }
  return seconds;
};

const verificationExpiry = (options: AuthFactoryOptions): number => {
  const seconds =
    options.verificationEmailTokenExpiresInSeconds ??
    DEFAULT_VERIFICATION_EMAIL_EXPIRES_IN_SECONDS;
  if (
    !Number.isInteger(seconds) ||
    seconds < MIN_VERIFICATION_EMAIL_EXPIRES_IN_SECONDS ||
    seconds > MAX_VERIFICATION_EMAIL_EXPIRES_IN_SECONDS ||
    seconds % 60 !== 0
  ) {
    throw new RangeError(
      "verificationEmailTokenExpiresInSeconds must be a whole-minute integer from 60 to 86400"
    );
  }
  return seconds;
};

const verificationRateLimitMax = (options: AuthFactoryOptions): number => {
  const max =
    options.verificationRateLimitMax ?? DEFAULT_VERIFICATION_RATE_LIMIT_MAX;
  if (!Number.isSafeInteger(max) || max <= 0) {
    throw new RangeError("verificationRateLimitMax must be a positive integer");
  }
  return max;
};

const signInRateLimitMax = (options: AuthFactoryOptions): number => {
  const max = options.signInRateLimitMax ?? DEFAULT_SIGN_IN_RATE_LIMIT_MAX;
  if (!Number.isSafeInteger(max) || max <= 0) {
    throw new RangeError("signInRateLimitMax must be a positive integer");
  }
  return max;
};
const trustedOrigins = (
  baseURL: string,
  configured?: readonly string[]
): string[] => {
  return [...new Set([baseURL, ...(configured ?? [])])];
};

// Rate-limit keys hold an HMAC-SHA-256 of the address keyed with the auth
// secret, so stored keys cannot be reversed with a list of known addresses.
const createEmailDigest = (secret: string) => {
  const encoder = new TextEncoder();
  let key: Promise<CryptoKey> | undefined;
  return async (email: string): Promise<string> => {
    key ??= globalThis.crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["sign"]
    );
    const signature = await globalThis.crypto.subtle.sign(
      "HMAC",
      await key,
      encoder.encode(email)
    );
    return [...new Uint8Array(signature)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  };
};

const NORMALIZED_EMAIL_PATHS = new Set([
  "/sign-up/email",
  "/sign-in/email",
  "/request-password-reset",
  "/send-verification-email",
]);

/**
 * Creates or repairs application-owned rows without overwriting member choices.
 * The Better Auth user-create after-hook runs after Better Auth's transaction has
 * committed. This separate application transaction is deliberately idempotent;
 * it is reliable and repairable, but does not claim cross-table signup atomicity.
 */
const ensureUserResourcesWithExecutor = async (
  database: DatabaseExecutor,
  user: ProvisionableUser
): Promise<void> => {
  await database
    .insert(profiles)
    .values({
      displayName: user.name,
      userId: user.id,
    })
    .onConflictDoNothing({ target: profiles.userId });

  await database
    .insert(userPreferences)
    .values({ userId: user.id })
    .onConflictDoNothing({ target: userPreferences.userId });
};

export const ensureUserResources = async (
  database: Database,
  user: ProvisionableUser
): Promise<void> => {
  await withTransaction(database, async (transaction) => {
    return await ensureUserResourcesWithExecutor(transaction, user);
  });
};

const inactiveStatusError = (status: unknown): APIError | undefined => {
  if (status === "active") return undefined;
  const code =
    status === "suspended"
      ? AUTHORIZATION_ERROR_CODES.ACCOUNT_SUSPENDED
      : status === "deactivated"
        ? AUTHORIZATION_ERROR_CODES.ACCOUNT_DEACTIVATED
        : AUTHORIZATION_ERROR_CODES.FORBIDDEN;
  return new APIError("FORBIDDEN", {
    code,
    message: "Account is unavailable",
  });
};

const MISSING_PLAIN_DATA_PROPERTY = Symbol("missing plain-data property");
const INVALID_PLAIN_DATA = Symbol("invalid plain data");

const readPlainDataProperty = (value: unknown, key: PropertyKey): unknown => {
  try {
    if (
      typeof value !== "object" ||
      value === null ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return INVALID_PLAIN_DATA;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      return MISSING_PLAIN_DATA_PROPERTY;
    }
    if (!("value" in descriptor)) {
      return INVALID_PLAIN_DATA;
    }
    return descriptor.value;
  } catch {
    return INVALID_PLAIN_DATA;
  }
};

const sessionUserStatus = (session: unknown): unknown => {
  const user = readPlainDataProperty(session, "user");
  if (user === MISSING_PLAIN_DATA_PROPERTY || user === INVALID_PLAIN_DATA) {
    return INVALID_PLAIN_DATA;
  }
  const status = readPlainDataProperty(user, "status");
  if (status === MISSING_PLAIN_DATA_PROPERTY) {
    return INVALID_PLAIN_DATA;
  }
  return status;
};

const requireActiveUserId = async (
  database: Database,
  userId: string
): Promise<void> => {
  const [user] = await database
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const error = inactiveStatusError(user?.status);
  if (error) throw error;
};

// Operator-issued agent API keys. enableSessionForAPIKeys stays false: a key
// never becomes a Better Auth session, so requireSession (and every procedure
// built on it) ignores x-api-key. Only createAgentApiKeyService.authenticate
// accepts keys, and the oRPC handler admits key requests only for agentOps.*
// and papers.*. Keys are stored as SHA-256 hashes (plugin default hashing).
// Keep auth.schema.config.ts plugin options aligned (rate-limit defaults).
export const createAgentApiKeyPlugin = () =>
  apiKey({
    apiKeyHeaders: AGENT_API_KEY_HEADER,
    defaultPrefix: AGENT_API_KEY_PREFIX,
    disableKeyHashing: false,
    enableMetadata: false,
    enableSessionForAPIKeys: false,
    maximumNameLength: AGENT_API_KEY_NAME_MAX,
    rateLimit: { enabled: true, maxRequests: 600, timeWindow: 60_000 },
    requireName: true,
    schema: { apikey: { modelName: "apiKeys" } },
  });

const authFactorPolicyMap = new WeakMap<
  object,
  Readonly<{
    secondFactor: AuthSecondFactorMode;
    signUpMode: AuthSignUpMode;
    isFactorRequired: (
      user: Readonly<{ role?: string; email?: string }>
    ) => boolean;
  }>
>();

export const createAuth = (options: AuthFactoryOptions) => {
  const baseURL = options.baseURL ?? AUTH_BASE_URL;
  const resetPasswordTokenExpiresInSeconds = resetExpiry(options);
  const verificationEmailTokenExpiresInSeconds = verificationExpiry(options);
  const verificationResendRateLimitMax = verificationRateLimitMax(options);
  const emailSignInRateLimitMax = signInRateLimitMax(options);
  const rateLimitStorage = createAtomicAuthRateLimitStorage(options.database);
  const rateLimitEnabled = options.rateLimitEnabled ?? true;
  const parsedBaseUrl = new URL(baseURL);
  const webAuthnOrigin = parsedBaseUrl.origin;
  const webAuthnRpId = parsedBaseUrl.hostname;
  const signUpMode: AuthSignUpMode = options.signUp ?? "open";
  const operatorEmailSet = new Set(
    (options.operatorEmails ?? []).map((email) => email.trim().toLowerCase())
  );
  const isFactorRequired = (
    user: Readonly<{ role?: string; email?: string }>
  ): boolean =>
    user.role !== "guest" &&
    (user.role === "admin" ||
      (typeof user.email === "string" &&
        operatorEmailSet.has(user.email.trim().toLowerCase())));
  const emailDigest = createEmailDigest(options.secret);
  const accountSignInKey = async (email: string): Promise<string> =>
    `sign-in-email:${await emailDigest(email.trim().toLowerCase())}`;
  const recipientMayReceiveMail = async (
    kind: "verification" | "reset" | "passkey-enrollment",
    email: string
  ): Promise<boolean> => {
    if (!rateLimitEnabled) return true;
    const decision = await rateLimitStorage.consume(
      `auth-email-${kind}:${await emailDigest(email.trim().toLowerCase())}`,
      RECIPIENT_EMAIL_RATE_LIMIT
    );
    return decision.allowed;
  };
  const enforceAccountSignInLimit = async (email: string): Promise<void> => {
    if (!rateLimitEnabled) return;
    const decision = await rateLimitStorage.consume(
      await accountSignInKey(email),
      ACCOUNT_SIGN_IN_RATE_LIMIT
    );
    if (decision.allowed) return;
    throw new APIError(
      "TOO_MANY_REQUESTS",
      { message: "Too many requests. Please try again later." },
      { "retry-after": String(decision.retryAfter ?? 1) }
    );
  };
  const clearAccountSignInLimit = async (email: string): Promise<void> => {
    if (!rateLimitEnabled) return;
    const key = await accountSignInKey(email);
    await rateLimitStorage.set(key, { count: 0, key, lastRequest: Date.now() });
  };

  const auth = betterAuth({
    account: {
      modelName: "accounts",
    },
    advanced: {
      backgroundTasks: {
        handler: options.scheduleBackgroundTask,
      },
      disableCSRFCheck: false,
      disableOriginCheck: false,
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
      useSecureCookies: true,
      ...(options.generateId
        ? { database: { generateId: options.generateId } }
        : {}),
    },
    baseURL,
    database: drizzleAdapter(options.database, {
      provider: "pg",
      schema: databaseSchema,
      transaction: supportsTransactions(options.database),
    }),
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            await requireActiveUserId(options.database, session.userId);
          },
        },
      },
      user: {
        create: {
          before: (user) =>
            Promise.resolve(
              signUpMode === "guest"
                ? {
                    data: {
                      ...user,
                      emailVerified: true,
                      role: "guest" as const,
                      status: "active" as const,
                    },
                  }
                : undefined
            ),
          after: async (user) => {
            await ensureUserResources(options.database, user);
          },
        },
      },
    },
    emailAndPassword: {
      autoSignIn: false,
      disableSignUp: signUpMode === "closed",
      enabled: true,
      requireEmailVerification: true,
      resetPasswordTokenExpiresIn: resetPasswordTokenExpiresInSeconds,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        // Guest accounts are read-only; never email password reset links for them (keep SAFE_RESET_RESPONSE).
        if ((user as Readonly<{ role?: unknown }>).role === "guest") return;
        let allowed: boolean;
        try {
          allowed = await recipientMayReceiveMail("reset", user.email);
        } catch (error) {
          await emitPasswordResetDeliveryFailure(options.observability, {
            errorName: safeErrorName(error),
            stage: "recipient-rate-limit",
          });
          throw passwordResetDeliveryError();
        }
        if (!allowed) return;
        let result: EmailDeliveryResult;
        try {
          result = await options.email.sendPasswordReset({
            expiresInMinutes: resetPasswordTokenExpiresInSeconds / 60,
            recipientName: user.name,
            resetUrl: url,
            to: user.email,
          });
        } catch (error) {
          await emitPasswordResetDeliveryFailure(options.observability, {
            errorName: safeErrorName(error),
            stage: "email-delivery",
          });
          throw passwordResetDeliveryError();
        }
        if (result.status === "failed") {
          await emitPasswordResetDeliveryFailure(options.observability, {
            code: result.code,
            provider: result.provider,
            retryable: result.retryable,
            stage: "email-delivery",
          });
          throw passwordResetDeliveryError();
        }
        return;
      },
    },
    emailVerification: {
      autoSignInAfterVerification: false,
      expiresIn: verificationEmailTokenExpiresInSeconds,
      sendOnSignIn: false,
      sendOnSignUp: signUpMode !== "guest",
      sendVerificationEmail: async ({ user, url }) => {
        if ((user as Readonly<{ role?: unknown }>).role === "guest") return;
        try {
          // Over the cap: skip silently so the response does not change. A
          // store failure maps to the delivery error the handler normalizes.
          if (!(await recipientMayReceiveMail("verification", user.email))) {
            return;
          }
          const result = await options.email.sendEmailVerification({
            expiresInMinutes: verificationEmailTokenExpiresInSeconds / 60,
            recipientName: user.name,
            to: user.email,
            verificationUrl: url,
          });
          if (result.status === "failed") {
            throw emailVerificationDeliveryError();
          }
          return;
        } catch {
          throw emailVerificationDeliveryError();
        }
      },
    },
    hooks: {
      after: createAuthMiddleware(async (context) => {
        if (
          context.path !== "/sign-in/email" &&
          context.path !== "/passkey/verify-authentication"
        ) {
          return;
        }
        const signedInUser = (
          context.context as {
            newSession?: {
              user?: ProvisionableUser & Readonly<{ email: string }>;
            } | null;
          }
        ).newSession?.user;
        if (signedInUser) {
          await clearAccountSignInLimit(signedInUser.email);
          await ensureUserResources(options.database, signedInUser);
        }
      }),
      before: createAuthMiddleware(async (context) => {
        if (context.path !== "/sign-out") {
          const currentSession = readPlainDataProperty(
            context.context,
            "session"
          );
          if (
            currentSession !== MISSING_PLAIN_DATA_PROPERTY &&
            currentSession !== undefined &&
            currentSession !== null
          ) {
            const statusError = inactiveStatusError(
              sessionUserStatus(currentSession)
            );
            if (statusError) {
              throw statusError;
            }
          }
        }

        if (!NORMALIZED_EMAIL_PATHS.has(context.path)) return;
        const body = context.body as Record<string, unknown> | undefined;
        if (typeof body?.["email"] !== "string") return;
        const email = body["email"].trim().toLowerCase();
        if (context.path === "/sign-in/email") {
          await enforceAccountSignInLimit(email);
        }
        if (email === body["email"]) return;
        return {
          context: {
            ...context,
            body: { ...body, email },
          },
        };
      }),
    },
    plugins: [
      createAgentApiKeyPlugin(),
      passkey({
        authentication: {
          afterVerification: async ({ clientData, verification }) => {
            if (verification.authenticationInfo.userVerified !== true) {
              throw new APIError("UNAUTHORIZED", {
                code: "PASSKEY_UV_REQUIRED",
                message: "Passkey user verification is required",
              });
            }
            const rows = await options.database
              .select({ emailVerified: users.emailVerified })
              .from(passkeys)
              .innerJoin(users, eq(users.id, passkeys.userId))
              .where(eq(passkeys.credentialID, clientData.id))
              .limit(1);
            if (rows[0]?.emailVerified !== true) {
              throw new APIError("FORBIDDEN", {
                code: "EMAIL_NOT_VERIFIED",
                message: "Verify your email before signing in.",
              });
            }
          },
        },
        origin: webAuthnOrigin,
        rpID: webAuthnRpId,
        rpName: "Vertex Research",
        schema: { passkey: { modelName: "passkeys" } },
      }),
      createPasskeyFactorPlugin({
        allowEnrollmentEmail: (email) =>
          recipientMayReceiveMail("passkey-enrollment", email),
        database: options.database,
        email: options.email,
        isFactorRequired,
        origin: webAuthnOrigin,
        rpID: webAuthnRpId,
        ...(options.observability
          ? { observability: options.observability }
          : {}),
      }),
      haveIBeenPwned({ enabled: options.passwordBreachCheck ?? true }),
    ],
    rateLimit: {
      customRules: {
        "/passkey-factor/options": { max: 20, window: 60 },
        "/passkey-factor/redeem-code": { max: 5, window: 60 },
        "/passkey-factor/send-enrollment-code": { max: 3, window: 300 },
        "/passkey-factor/status": { max: 30, window: 60 },
        "/passkey-factor/verify": { max: 10, window: 60 },
        "/passkey/generate-authenticate-options": { max: 20, window: 60 },
        "/passkey/generate-register-options": { max: 5, window: 60 },
        "/passkey/verify-authentication": { max: 10, window: 60 },
        "/passkey/verify-registration": { max: 5, window: 60 },
        "/request-password-reset": {
          max: options.resetRateLimitMax ?? 5,
          window: 60,
        },
        "/send-verification-email": {
          max: verificationResendRateLimitMax,
          window: 60,
        },
        "/sign-in/email": {
          max: emailSignInRateLimitMax,
          window: 60,
        },
        "/sign-up/email": { ...SIGN_UP_RATE_LIMIT },
      },
      customStorage: rateLimitStorage,
      enabled: rateLimitEnabled,
      max: 1000,
      storage: "database",
      window: 60,
    },
    secret: options.secret,
    session: {
      additionalFields: {
        factorVerifiedAt: {
          input: false,
          required: false,
          returned: true,
          type: "date",
        },
        registrationAllowedUntil: {
          input: false,
          required: false,
          returned: false,
          type: "date",
        },
      },
      cookieCache: { enabled: false },
      disableSessionRefresh: true,
      expiresIn: SESSION_LIFETIME_SECONDS,
      modelName: "sessions",
    },
    trustedOrigins: trustedOrigins(baseURL, options.trustedOrigins),
    user: {
      additionalFields: {
        role: {
          defaultValue: signUpMode === "guest" ? "guest" : "member",
          input: false,
          required: true,
          returned: true,
          type: [...USER_ROLES] as ["member", "admin", "guest"],
        },
        status: {
          defaultValue: "active",
          input: false,
          required: true,
          returned: true,
          type: [...USER_STATUSES] as ["active", "suspended", "deactivated"],
        },
      },
      modelName: "users",
    },
    verification: {
      modelName: "verifications",
      storeIdentifier: "hashed",
    },
  });
  authFactorPolicyMap.set(auth, {
    isFactorRequired,
    secondFactor: options.secondFactor ?? "off",
    signUpMode,
  });
  return auth;
};

export type DarkFactoryAuth = ReturnType<typeof createAuth>;

export type DevelopmentSeedIdentity = Readonly<{
  userId: string;
  accountId: string;
  name: string;
  email: string;
  image: string;
  role: UserRole;
  password: string;
}>;

export type DevelopmentSeedIdentityPreparationOptions = Readonly<{
  environment: string | undefined;
  secret: string;
  baseURL?: string;
  trustedOrigins?: readonly string[];
}>;

export type PreparedDevelopmentSeedIdentity = (
  identity: DevelopmentSeedIdentity,
  exists: boolean,
  database: Transaction
) => Promise<void>;

const createDevelopmentSeedAuth = (
  database: Transaction,
  options: DevelopmentSeedIdentityPreparationOptions
) =>
  betterAuth({
    account: { modelName: "accounts" },
    baseURL: options.baseURL ?? AUTH_BASE_URL,
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: databaseSchema,
      transaction: false,
    }),
    emailAndPassword: {
      autoSignIn: false,
      enabled: true,
      requireEmailVerification: true,
    },
    secret: options.secret,
    session: { modelName: "sessions" },
    trustedOrigins: trustedOrigins(
      options.baseURL ?? AUTH_BASE_URL,
      options.trustedOrigins
    ),
    user: {
      additionalFields: {
        role: {
          defaultValue: "member",
          input: false,
          required: true,
          returned: true,
          type: [...USER_ROLES] as ["member", "admin", "guest"],
        },
        status: {
          defaultValue: "active",
          input: false,
          required: true,
          returned: true,
          type: [...USER_STATUSES] as ["active", "suspended", "deactivated"],
        },
      },
      modelName: "users",
    },
    verification: { modelName: "verifications", storeIdentifier: "hashed" },
  });

export const developmentSeedCrypto: Readonly<{
  hashPassword: typeof hashPassword;
}> = { hashPassword };

export const ensureDevelopmentSeedIdentity = async (
  options: DevelopmentSeedIdentityPreparationOptions,
  identities: readonly DevelopmentSeedIdentity[]
): Promise<PreparedDevelopmentSeedIdentity> => {
  if (options.environment !== "development" && options.environment !== "test") {
    throw new Error(
      "Development seed identity setup requires an explicit development or test environment"
    );
  }

  const prepared = new Map<
    string,
    Readonly<{
      identity: DevelopmentSeedIdentity;
      passwordHash: string;
    }>
  >();
  for (const identity of identities) {
    if (prepared.has(identity.userId)) {
      throw new Error("Development seed identities require unique user IDs");
    }
    prepared.set(identity.userId, {
      identity,
      passwordHash: await developmentSeedCrypto.hashPassword(identity.password),
    });
  }

  let boundDatabase: Transaction | undefined;
  let context:
    | Awaited<ReturnType<typeof createDevelopmentSeedAuth>["$context"]>
    | undefined;

  return async (identity, exists, database): Promise<void> => {
    const entry = prepared.get(identity.userId);
    if (
      !entry ||
      entry.identity.accountId !== identity.accountId ||
      entry.identity.name !== identity.name ||
      entry.identity.email !== identity.email ||
      entry.identity.image !== identity.image ||
      entry.identity.role !== identity.role ||
      entry.identity.password !== identity.password
    ) {
      throw new Error("Seed identity was not prepared");
    }
    if (boundDatabase !== undefined && boundDatabase !== database) {
      throw new Error("Prepared seed identities require one transaction");
    }
    if (context === undefined) {
      boundDatabase = database;
      context = await createDevelopmentSeedAuth(database, options).$context;
    }

    if (exists) {
      const current = await context.internalAdapter.findUserById(
        identity.userId
      );
      if (!current) throw new Error("Seed user is unavailable");
      const currentState = current as typeof current & {
        role: unknown;
        status: unknown;
      };
      if (
        current.name !== identity.name ||
        current.email !== identity.email ||
        current.emailVerified !== true ||
        current.image !== identity.image ||
        currentState.role !== identity.role ||
        currentState.status !== "active"
      ) {
        await context.internalAdapter.updateUser(identity.userId, {
          email: identity.email,
          emailVerified: true,
          image: identity.image,
          name: identity.name,
          role: identity.role,
          status: "active",
        });
      }

      const credential = (
        await context.internalAdapter.findAccounts(identity.userId)
      ).find((account) => {
        return (
          account.id === identity.accountId &&
          account.providerId === "credential" &&
          account.accountId === identity.userId
        );
      });
      if (!credential?.password) {
        throw new Error("Seed credential is unavailable");
      }
      let passwordMatches: boolean;
      try {
        passwordMatches = await verifyPassword({
          hash: credential.password,
          password: identity.password,
        });
      } catch {
        throw new Error("Seed credential is malformed");
      }
      if (!passwordMatches) {
        await context.internalAdapter.updateAccount(credential.id, {
          password: entry.passwordHash,
        });
      }
    } else {
      // Seed identities are operator-provisioned, so they use Better Auth's
      // "admin" provisioning source rather than a self-service method.
      const created = await context.internalAdapter.createUser(
        {
          email: identity.email,
          emailVerified: true,
          id: identity.userId,
          image: identity.image,
          name: identity.name,
          role: identity.role,
          status: "active",
        },
        { method: "admin" }
      );
      if (created.id !== identity.userId) {
        throw new Error("Seed user received an unexpected identifier");
      }
      const account = await context.internalAdapter.linkAccount({
        accountId: identity.userId,
        id: identity.accountId,
        password: entry.passwordHash,
        providerId: "credential",
        userId: identity.userId,
      });
      if (
        account.id !== identity.accountId ||
        account.userId !== identity.userId ||
        account.providerId !== "credential" ||
        account.accountId !== identity.userId
      ) {
        throw new Error("Seed credential received an unexpected identifier");
      }
    }

    await ensureUserResourcesWithExecutor(database, {
      id: identity.userId,
      name: identity.name,
    });
  };
};

type AuthSession = NonNullable<
  Awaited<ReturnType<DarkFactoryAuth["api"]["getSession"]>>
>;

const userRole = (value: unknown): UserRole => {
  if (value === "member" || value === "admin" || value === "guest")
    return value;
  throw new TypeError("Auth user has an invalid role");
};

const userStatus = (value: unknown): UserStatus => {
  if (value === "active" || value === "suspended" || value === "deactivated") {
    return value;
  }
  throw new TypeError("Auth user has an invalid status");
};

const safeSession = (
  value: AuthSession,
  factorRequired = false
): SafeAuthSession => {
  const extendedUser = value.user as typeof value.user & {
    role?: unknown;
    status?: unknown;
  };
  const role = userRole(extendedUser.role);
  const status = userStatus(extendedUser.status);
  const rawFactorVerifiedAt = (
    value.session as typeof value.session & { factorVerifiedAt?: unknown }
  ).factorVerifiedAt;
  const verifiedAt = optionalDate(rawFactorVerifiedAt);
  const factor =
    verifiedAt === null
      ? null
      : {
          ageSeconds: Math.max(
            0,
            Math.floor((Date.now() - verifiedAt.getTime()) / 1000)
          ),
          verifiedAt,
        };

  return {
    factor,
    factorRequired,
    principal: {
      role,
      status,
      userId: value.user.id,
    },
    session: {
      createdAt: value.session.createdAt,
      expiresAt: value.session.expiresAt,
      id: value.session.id,
      ipAddress: value.session.ipAddress ?? null,
      updatedAt: value.session.updatedAt,
      userAgent: value.session.userAgent ?? null,
      userId: value.session.userId,
    },
    user: {
      createdAt: value.user.createdAt,
      email: value.user.email,
      emailVerified: value.user.emailVerified,
      id: value.user.id,
      image: value.user.image ?? null,
      name: value.user.name,
      role,
      status,
      updatedAt: value.user.updatedAt,
    },
  };
};

const activeSession = (
  value: AuthSession,
  factorRequired = false
): SafeAuthSession => {
  const session = safeSession(value, factorRequired);
  if (session.user.status === "suspended") {
    throw new AuthAuthorizationError(
      AUTHORIZATION_ERROR_CODES.ACCOUNT_SUSPENDED,
      403
    );
  }
  if (session.user.status === "deactivated") {
    throw new AuthAuthorizationError(
      AUTHORIZATION_ERROR_CODES.ACCOUNT_DEACTIVATED,
      403
    );
  }
  return session;
};

type SanitizedJson = Readonly<{ value: unknown; changed: boolean }>;

const sanitizeJsonTokens = (value: unknown): SanitizedJson => {
  if (Array.isArray(value)) {
    const entries = value.map(sanitizeJsonTokens);
    return {
      changed: entries.some((entry) => entry.changed),
      value: entries.map((entry) => entry.value),
    };
  }
  if (typeof value !== "object" || value === null) {
    return { changed: false, value };
  }

  const sanitized: Record<string, unknown> = {};
  let changed = false;
  for (const [key, child] of Object.entries(value)) {
    if (key === "token") {
      changed = true;
      continue;
    }
    const entry = sanitizeJsonTokens(child);
    sanitized[key] = entry.value;
    changed ||= entry.changed;
  }
  return { changed, value: sanitized };
};

const isJsonResponse = (response: Response): boolean => {
  return (
    (response.headers.get("content-type") ?? "")
      .split(";", 1)
      .join("")
      .trim()
      .toLowerCase() === "application/json"
  );
};

const parseAuthenticationJson = (body: string): unknown => {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error("Authentication JSON response is malformed");
  }
};

const sanitizeParsedTokenResponse = (
  response: Response,
  parsed: unknown
): Response => {
  const result = sanitizeJsonTokens(parsed);
  if (!result.changed) return response;

  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Response(JSON.stringify(result.value), {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};

const sanitizeTokenResponse = async (response: Response): Promise<Response> => {
  if (!isJsonResponse(response)) return response;
  const body = await response.clone().text();
  if (body.trim().length === 0) return response;
  return sanitizeParsedTokenResponse(response, parseAuthenticationJson(body));
};

export const requireSession = async (
  auth: DarkFactoryAuth,
  headers: Headers
): Promise<SafeAuthSession> => {
  const session = await auth.api.getSession({ headers });
  if (!session) {
    throw new AuthAuthorizationError(
      AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
      401
    );
  }
  const policy = authFactorPolicyMap.get(auth);
  const factorRequired =
    policy?.secondFactor === "enforced" &&
    policy.isFactorRequired(
      session.user as Readonly<{ role?: string; email?: string }>
    );
  return activeSession(session, factorRequired);
};

export const requireRole = async (
  auth: DarkFactoryAuth,
  headers: Headers,
  role: UserRole
): Promise<SafeAuthSession> => {
  const session = await requireSession(auth, headers);
  if (session.principal.role !== role) {
    throw new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.FORBIDDEN, 403);
  }
  if (session.factorRequired === true && session.factor === null) {
    throw new AuthAuthorizationError(
      AUTHORIZATION_ERROR_CODES.SECOND_FACTOR_REQUIRED,
      403
    );
  }
  return session;
};

const ledgerPermissions = (
  access: AgentApiKeyAccess
): Record<string, string[]> =>
  Object.fromEntries(
    Object.entries(
      access === "write"
        ? AGENT_API_KEY_PERMISSIONS
        : AGENT_API_KEY_READ_PERMISSIONS
    ).map(([resource, actions]) => [resource, [...actions]])
  );

const AGENT_API_KEY_MAX_LENGTH = 512;

const optionalDate = (value: unknown): Date | null => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
};

const optionalText = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

// Copies only display-safe fields. The hashed `key` column never leaves here.
export const toAgentApiKeyRecord = (
  value: unknown
): AgentApiKeyRecord | null => {
  if (typeof value !== "object" || value === null) return null;
  const id = field(value, "id");
  const createdAt = optionalDate(field(value, "createdAt"));
  if (typeof id !== "string" || id.length === 0 || createdAt === null)
    return null;
  return {
    access: agentApiKeyAccessFrom(field(value, "permissions")),
    createdAt,
    enabled: field(value, "enabled") !== false,
    expiresAt: optionalDate(field(value, "expiresAt")),
    id,
    lastUsedAt: optionalDate(field(value, "lastRequest")),
    name: optionalText(field(value, "name")),
    prefix: optionalText(field(value, "prefix")),
    start: optionalText(field(value, "start")),
  };
};

const apiErrorStatusCode = (error: unknown): number | null => {
  const statusCode = field(error, "statusCode");
  return typeof statusCode === "number" ? statusCode : null;
};

const verificationErrorCode = (result: unknown): string | null => {
  const code = field(field(result, "error"), "code");
  return typeof code === "string" ? code : null;
};

const agentKeyDenied = (): AuthAuthorizationError =>
  new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);

const verifiedAgentKeyRow = async (
  auth: DarkFactoryAuth,
  headers: Headers
): Promise<object> => {
  const presented = headers.get(AGENT_API_KEY_HEADER)?.trim() ?? "";
  if (presented.length === 0 || presented.length > AGENT_API_KEY_MAX_LENGTH) {
    throw agentKeyDenied();
  }
  // Validity only; the access level comes from the stored permissions.
  const result: unknown = await auth.api.verifyApiKey({
    body: { key: presented },
  });
  const keyRow = field(result, "valid") === true ? field(result, "key") : null;
  if (typeof keyRow !== "object" || keyRow === null) {
    const code = verificationErrorCode(result);
    if (code === "RATE_LIMITED" || code === "USAGE_EXCEEDED") {
      throw new AgentApiKeyRateLimitedError();
    }
    throw agentKeyDenied();
  }
  return keyRow;
};

// @better-auth/api-key starts its expired-key DELETE without await in
// createApiKey, listApiKeys and deleteApiKey (1.7.14 to 1.8.0-beta.10). That
// DELETE outlived the request and hit the closed request connection
// ("Connection terminated"). Run the cleanup here, awaited, before each of
// those calls: it finishes while the connection is open, and it starts the
// plugin's 10-second cleanup throttle, so the plugin's own call returns
// without a query. A DELETE failure is logged by the plugin and not thrown.
// Remove this when the installed plugin runs the cleanup through
// runInBackground (better-auth issue #12452, PR #12482).
const removeExpiredAgentApiKeys = async (
  auth: DarkFactoryAuth
): Promise<void> => {
  await auth.api.deleteAllExpiredApiKeys();
};

/** Binds the agent API key plugin to request headers. Never logs, returns or
 * persists the plaintext key except the single `create` response. */
export const createAgentApiKeyService = (
  auth: DarkFactoryAuth,
  database: Database
): AgentApiKeyService => ({
  authenticate: async (headers) => {
    const keyRow = await verifiedAgentKeyRow(auth, headers);
    const apiKeyId = field(keyRow, "id");
    const referenceId = field(keyRow, "referenceId");
    const access = agentApiKeyAccessFrom(field(keyRow, "permissions"));
    if (
      typeof apiKeyId !== "string" ||
      typeof referenceId !== "string" ||
      referenceId.length === 0 ||
      access === null
    ) {
      throw agentKeyDenied();
    }
    const [owner] = await database
      .select({
        email: users.email,
        emailVerified: users.emailVerified,
        role: users.role,
        status: users.status,
      })
      .from(users)
      .where(eq(users.id, referenceId))
      .limit(1);
    if (owner === undefined) {
      throw agentKeyDenied();
    }
    if (owner.status === "suspended") {
      throw new AuthAuthorizationError(
        AUTHORIZATION_ERROR_CODES.ACCOUNT_SUSPENDED,
        403
      );
    }
    if (owner.status !== "active") {
      throw new AuthAuthorizationError(
        AUTHORIZATION_ERROR_CODES.ACCOUNT_DEACTIVATED,
        403
      );
    }
    const principal: AgentApiKeyPrincipal = {
      access,
      apiKeyId,
      email: owner.email,
      emailVerified: owner.emailVerified === true,
      role: userRole(owner.role),
      status: "active",
      userId: referenceId,
    };
    return principal;
  },

  create: async (headers, input) => {
    const session = await requireSession(auth, headers);
    const name = input.name.trim();
    if (name.length === 0 || name.length > AGENT_API_KEY_NAME_MAX) {
      throw new RangeError(
        `Agent API key name must be 1-${AGENT_API_KEY_NAME_MAX} characters`
      );
    }
    await removeExpiredAgentApiKeys(auth);
    // Server-side call (no headers) so the ledger permission can be stored;
    // the owner is the verified session user, never caller input.
    const created: unknown = await auth.api.createApiKey({
      body: {
        name,
        permissions: ledgerPermissions(input.access ?? "read"),
        userId: session.user.id,
      },
    });
    const key = field(created, "key");
    const record = toAgentApiKeyRecord(created);
    if (
      typeof key !== "string" ||
      !key.startsWith(AGENT_API_KEY_PREFIX) ||
      record === null
    ) {
      throw new Error("Agent API key creation returned an unexpected shape");
    }
    return { key, record };
  },

  list: async (headers) => {
    await requireSession(auth, headers);
    await removeExpiredAgentApiKeys(auth);
    const result: unknown = await auth.api.listApiKeys({ headers });
    const rows = field(result, "apiKeys");
    if (!Array.isArray(rows)) return [];
    return rows
      .map(toAgentApiKeyRecord)
      .filter((row): row is AgentApiKeyRecord => row !== null)
      .sort(
        (left, right) => right.createdAt.getTime() - left.createdAt.getTime()
      );
  },

  revoke: async (headers, id) => {
    await requireSession(auth, headers);
    await removeExpiredAgentApiKeys(auth);
    try {
      await auth.api.deleteApiKey({ body: { keyId: id }, headers });
      return true;
    } catch (error) {
      if (apiErrorStatusCode(error) === 404) return false;
      throw error;
    }
  },
});

// The plugin's own /api/auth/api-key/* endpoints are not exposed: keys are
// issued, listed and revoked only through the session-gated oRPC
// agentApiKeys.* procedures, which attach the ledger-only permission.
// The path is compared in canonical form (request-path.ts). A path without a canonical form
// counts as a plugin request, so it is refused too.
export const isApiKeyPluginRequest = (request: Request): boolean => {
  const path = canonicalRequestPath(new URL(request.url).pathname);
  return (
    path === null ||
    path.includes("/api/auth/api-key/") ||
    path.endsWith("/api/auth/api-key")
  );
};

const isResetRequest = (request: Request): boolean => {
  return (
    request.method === "POST" &&
    new URL(request.url).pathname.endsWith("/api/auth/request-password-reset")
  );
};

const isVerificationResendRequest = (request: Request): boolean => {
  return (
    request.method === "POST" &&
    new URL(request.url).pathname.endsWith("/api/auth/send-verification-email")
  );
};

const isSignUpRequest = (request: Request): boolean => {
  return (
    request.method === "POST" &&
    new URL(request.url).pathname.endsWith("/api/auth/sign-up/email")
  );
};

const isGetSessionRequest = (request: Request): boolean => {
  return (
    request.method === "GET" &&
    new URL(request.url).pathname === "/api/auth/get-session"
  );
};

const hasJsonErrorCode = async (
  response: Response,
  code: string
): Promise<boolean> => {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return false;
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return body.code === code;
  } catch {
    return false;
  }
};

const normalizeSignUpResponse = async (
  response: Response,
  startedAt: number,
  signUpMode: AuthSignUpMode = "open"
): Promise<Response> => {
  const accepted =
    response.status === 200 ||
    (response.status === 422 &&
      (await hasJsonErrorCode(response, DUPLICATE_SIGN_UP_ERROR_CODE)));
  if (!accepted) return response;

  const remaining =
    SIGN_UP_RESPONSE_FLOOR_MILLISECONDS - (Date.now() - startedAt);
  if (remaining > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  }
  return Response.json(
    signUpMode === "guest"
      ? SAFE_GUEST_SIGN_UP_RESPONSE
      : SAFE_SIGN_UP_RESPONSE,
    {
      headers: { "cache-control": "no-store" },
      status: 200,
    }
  );
};

const isDeliveryFailure = async (
  response: Response,
  code: string
): Promise<boolean> => {
  if (response.status !== 503) return false;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return false;
  const body = (await response.clone().json()) as { code?: unknown };
  return body.code === code;
};

const isStatusGateExempt = (request: Request): boolean => {
  const path = new URL(request.url).pathname;
  return (
    path.endsWith("/api/auth/ok") ||
    path.endsWith("/api/auth/sign-up/email") ||
    path.endsWith("/api/auth/sign-in/email") ||
    path.endsWith("/api/auth/passkey/generate-authenticate-options") ||
    path.endsWith("/api/auth/passkey/verify-authentication") ||
    path.endsWith("/api/auth/sign-out") ||
    path.endsWith("/api/auth/request-password-reset") ||
    path.endsWith("/api/auth/send-verification-email") ||
    path.endsWith("/api/auth/verify-email") ||
    path.endsWith("/api/auth/reset-password") ||
    path.includes("/api/auth/reset-password/")
  );
};

const inactiveStatusResponse = (status: unknown): Response | undefined => {
  if (status === "active") return undefined;
  const code =
    status === "suspended"
      ? AUTHORIZATION_ERROR_CODES.ACCOUNT_SUSPENDED
      : status === "deactivated"
        ? AUTHORIZATION_ERROR_CODES.ACCOUNT_DEACTIVATED
        : AUTHORIZATION_ERROR_CODES.FORBIDDEN;
  return Response.json(
    { code, message: "Account is unavailable" },
    { status: 403 }
  );
};

const inactiveSessionResponse = async (
  auth: DarkFactoryAuth,
  request: Request
): Promise<Response | undefined> => {
  if (isStatusGateExempt(request)) return undefined;
  const session = await auth.api.getSession({ headers: request.headers });
  if (session === null) return undefined;
  return inactiveStatusResponse(sessionUserStatus(session));
};

const sanitizeGetSessionResponse = async (
  response: Response
): Promise<Response> => {
  if (!response.ok) return await sanitizeTokenResponse(response);
  const body = await response.clone().text();
  if (body.trim().length === 0) return response;
  if (!isJsonResponse(response)) {
    throw new Error("Authentication JSON response is malformed");
  }

  const session = parseAuthenticationJson(body);
  if (session !== null) {
    const inactiveResponse = inactiveStatusResponse(sessionUserStatus(session));
    if (inactiveResponse) return inactiveResponse;
  }
  return sanitizeParsedTokenResponse(response, session);
};

/** Fetch-native route bridge. It normalizes signup and reset responses so
 * public requests do not become account-existence or provider-availability
 * oracles. Verification delivery is scheduled independently. */
export const createAuthHandler = (
  auth: DarkFactoryAuth
): ((request: Request) => Promise<Response>) => {
  return async (request) => {
    if (isApiKeyPluginRequest(request)) {
      return new Response("Not Found", {
        headers: { "cache-control": "no-store" },
        status: 404,
      });
    }
    const signUpStartedAt = isSignUpRequest(request) ? Date.now() : undefined;
    if (isGetSessionRequest(request)) {
      return await sanitizeGetSessionResponse(await auth.handler(request));
    }
    const inactiveResponse = await inactiveSessionResponse(auth, request);
    if (inactiveResponse) return inactiveResponse;
    let response = await auth.handler(request);
    if (signUpStartedAt !== undefined) {
      response = await normalizeSignUpResponse(
        response,
        signUpStartedAt,
        authFactorPolicyMap.get(auth)?.signUpMode
      );
    }
    if (
      isResetRequest(request) &&
      (response.ok ||
        (await isDeliveryFailure(response, PASSWORD_RESET_DELIVERY_ERROR_CODE)))
    ) {
      response = Response.json(SAFE_RESET_RESPONSE, {
        headers: { "cache-control": "no-store" },
        status: 200,
      });
    }
    // Better Auth mails only existing unverified users; a delivery failure
    // must not reveal that such an account exists.
    if (
      isVerificationResendRequest(request) &&
      (response.ok ||
        (await isDeliveryFailure(
          response,
          EMAIL_VERIFICATION_DELIVERY_ERROR_CODE
        )))
    ) {
      response = Response.json(
        { status: true },
        { headers: { "cache-control": "no-store" }, status: 200 }
      );
    }
    return await sanitizeTokenResponse(response);
  };
};

export type {
  AgentApiKeyAccess,
  AgentApiKeyPrincipal,
  AgentApiKeyRecord,
  AgentApiKeyService,
  CreatedAgentApiKey,
  SafeAuthSession,
  SafeAuthUser,
  SafePrincipal,
  SafeSessionRecord,
  UserRole,
  UserStatus,
} from "./types.ts";
export {
  AGENT_API_KEY_ACCESS_VALUES,
  AGENT_API_KEY_HEADER,
  AGENT_API_KEY_NAME_MAX,
  AGENT_API_KEY_PERMISSIONS,
  AGENT_API_KEY_PREFIX,
  AGENT_API_KEY_READ_PERMISSIONS,
  AgentApiKeyRateLimitedError,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  agentApiKeyAccessFrom,
} from "./types.ts";
