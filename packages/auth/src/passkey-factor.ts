// What: Better Auth plugin for passkey second-factor checks, enrollment code redemption, and registration gating.
// Used by: packages/auth/src/server.ts.
import { randomUUID } from "node:crypto";
import {
  auditRecords,
  passkeys,
  sessions,
  verifications,
} from "@darkfactory/db/schema";
import type { DatabaseExecutor } from "@darkfactory/db/server";
import type { EmailDeliveryResult, EmailPort } from "@darkfactory/email";
import type {
  SemanticEvent,
  StructuredEventSink,
} from "@darkfactory/observability/port";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { and, eq, gt, lt, or } from "drizzle-orm";
import {
  enrollmentIdentifier,
  factorChallengeIdentifier,
  generateEnrollmentCode,
  hashCredentialId,
  hashEnrollmentCode,
  persistEnrollmentCode,
  SELF_SERVICE_ENROLLMENT_CODE_SECONDS,
} from "./passkey-enrollment.ts";
import { FACTOR_FRESH_SECONDS, REGISTRATION_WINDOW_SECONDS } from "./types.ts";
import { generateFactorOptions, verifyFactorAssertion } from "./webauthn.ts";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const DISABLED_PASSKEY_PATHS: Record<string, true> = {
  "/passkey/delete-passkey": true,
  "/passkey/update-passkey": true,
};

const REGISTER_PASSKEY_PATHS: Record<string, true> = {
  "/passkey/generate-register-options": true,
  "/passkey/verify-registration": true,
};

const CODE_PATTERN = /^[A-Z2-7]{20}$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseVerifyResponse = (
  body: unknown
): AuthenticationResponseJSON | null => {
  if (!(isPlainObject(body) && isPlainObject(body["response"]))) return null;
  const resp = body["response"];
  if (
    typeof resp["id"] !== "string" ||
    resp["id"].length === 0 ||
    typeof resp["rawId"] !== "string" ||
    resp["rawId"].length === 0 ||
    resp["type"] !== "public-key" ||
    !isPlainObject(resp["response"])
  ) {
    return null;
  }
  return resp as unknown as AuthenticationResponseJSON;
};

const parseRedeemCode = (body: unknown): string | null => {
  if (!isPlainObject(body) || typeof body["code"] !== "string") return null;
  const normalized = body["code"].trim().toUpperCase();
  return CODE_PATTERN.test(normalized) ? normalized : null;
};

const extractNewPasskeySession = (
  context: Record<string, unknown>
): Readonly<{ sessionId: string; userId: string }> | null => {
  const newSession = context["newSession"];
  if (!isPlainObject(newSession)) return null;
  const sessionObj = newSession["session"];
  const userObj = newSession["user"];
  if (!(isPlainObject(sessionObj) && isPlainObject(userObj))) return null;
  const sessionId = sessionObj["id"];
  const userId = userObj["id"];
  if (typeof sessionId !== "string" || typeof userId !== "string") return null;
  return { sessionId, userId };
};

const extractCredentialId = (body: unknown): string | null => {
  if (!isPlainObject(body)) return null;
  const rawResp = body["response"];
  if (!isPlainObject(rawResp)) return null;
  return typeof rawResp["id"] === "string" ? rawResp["id"] : null;
};

const deliverEnrollmentCodeEmail = async (
  options: PasskeyFactorPluginOptions,
  input: Readonly<{
    code: string;
    email: string;
    expiresInMinutes: number;
    name: string;
    now: Date;
    sendEnrollmentCode: NonNullable<EmailPort["sendPasskeyEnrollmentCode"]>;
    userId: string;
  }>
): Promise<string> => {
  let delivery: EmailDeliveryResult;
  try {
    delivery = await input.sendEnrollmentCode({
      code: input.code,
      expiresInMinutes: input.expiresInMinutes,
      recipientName: input.name,
      to: input.email,
    });
  } catch {
    await writeFactorAudit(options.database, options.observability, {
      action: "auth.factor.code-send-failed",
      actorUserId: input.userId,
      metadata: { reason: "provider-error" },
      now: input.now,
    });
    throw new APIError("SERVICE_UNAVAILABLE", {
      code: "EMAIL_DELIVERY_FAILED",
      message:
        "Could not send the enrollment code email. Try again or use a host CLI enrollment code.",
    });
  }

  if (delivery.status === "failed") {
    const notConfigured =
      delivery.code === "EMAIL_DELIVERY_DISABLED" ||
      delivery.code === "EMAIL_PROVIDER_NOT_CONFIGURED";
    await writeFactorAudit(options.database, options.observability, {
      action: "auth.factor.code-send-failed",
      actorUserId: input.userId,
      metadata: { code: delivery.code, provider: delivery.provider },
      now: input.now,
    });
    throw new APIError("SERVICE_UNAVAILABLE", {
      code: notConfigured ? "EMAIL_NOT_CONFIGURED" : "EMAIL_DELIVERY_FAILED",
      message: notConfigured
        ? "Email delivery is not configured in this environment. Request a code from the host CLI instead."
        : "Could not send the enrollment code email. Try again or use a host CLI enrollment code.",
    });
  }

  return delivery.provider;
};

export type PasskeyFactorAuditAction =
  | "auth.factor.code-emailed"
  | "auth.factor.code-send-failed"
  | "auth.factor.code-redeemed"
  | "auth.factor.passkey-added"
  | "auth.factor.check-passed"
  | "auth.factor.check-failed";

export type PasskeyFactorPluginOptions = Readonly<{
  database: DatabaseExecutor;
  rpID: string;
  origin: string;
  isFactorRequired: (
    user: Readonly<{ role?: string; email?: string }>
  ) => boolean;
  email?: EmailPort;
  allowEnrollmentEmail?: (email: string) => Promise<boolean>;
  now?: () => Date;
  observability?: Readonly<{
    sink: StructuredEventSink;
    requestId: string;
  }>;
}>;

const writeFactorAudit = async (
  database: DatabaseExecutor,
  observability: PasskeyFactorPluginOptions["observability"],
  input: Readonly<{
    actorUserId: string;
    action: PasskeyFactorAuditAction;
    metadata: Record<string, string | number | boolean | null>;
    now: Date;
  }>
): Promise<void> => {
  const requestId = observability?.requestId.trim() || randomUUID();
  await database.insert(auditRecords).values({
    action: input.action,
    actorUserId: input.actorUserId,
    createdAt: input.now,
    entityId: input.actorUserId,
    entityType: "user",
    id: randomUUID(),
    metadata: input.metadata,
    requestId,
  });

  if (observability) {
    const event: SemanticEvent = Object.freeze({
      action: input.action,
      attributes: Object.freeze({ ...input.metadata }),
      correlation: Object.freeze({
        requestId,
        route: "/api/auth/passkey-factor",
      }),
      eventId: randomUUID(),
      name: input.action,
      occurredAt: input.now.toISOString(),
      outcome:
        input.action === "auth.factor.check-failed" ||
        input.action === "auth.factor.code-send-failed"
          ? "failure"
          : "success",
    });
    await Promise.resolve()
      .then(() => observability.sink.emit(event))
      .catch(() => undefined);
  }
};

export const createPasskeyFactorPlugin = (
  options: PasskeyFactorPluginOptions
): BetterAuthPlugin => {
  const nowFn = options.now ?? (() => new Date());

  return {
    endpoints: {
      passkeyFactorOptions: createAuthEndpoint(
        "/passkey-factor/options",
        { method: "POST" },
        async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (!session) {
            throw new APIError("UNAUTHORIZED", {
              code: "AUTH_REQUIRED",
              message: "Authentication required",
            });
          }

          const creds = await options.database
            .select({
              counter: passkeys.counter,
              credentialID: passkeys.credentialID,
              id: passkeys.id,
              publicKey: passkeys.publicKey,
              transports: passkeys.transports,
            })
            .from(passkeys)
            .where(eq(passkeys.userId, session.user.id));

          if (creds.length === 0) {
            throw new APIError("CONFLICT", {
              code: "NO_PASSKEY_ENROLLED",
              message: "No passkey enrolled for this account",
            });
          }

          const authOptions = await generateFactorOptions({
            credentials: creds,
            rpID: options.rpID,
          });

          const now = nowFn();
          const identifier = factorChallengeIdentifier(session.session.id);
          await options.database
            .delete(verifications)
            .where(eq(verifications.identifier, identifier));

          await options.database.insert(verifications).values({
            createdAt: now,
            expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
            id: randomUUID(),
            identifier,
            updatedAt: now,
            value: authOptions.challenge,
          });

          return ctx.json(authOptions);
        }
      ),

      passkeyFactorRedeemCode: createAuthEndpoint(
        "/passkey-factor/redeem-code",
        { method: "POST" },
        async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (!session) {
            throw new APIError("UNAUTHORIZED", {
              code: "AUTH_REQUIRED",
              message: "Authentication required",
            });
          }

          if (!options.isFactorRequired(session.user)) {
            throw new APIError("FORBIDDEN", {
              code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
              message: "Passkey registration is not enabled for this account",
            });
          }

          const parsedCode = parseRedeemCode(ctx.body);
          if (!parsedCode) {
            throw new APIError("BAD_REQUEST", {
              code: "ENROLLMENT_CODE_INVALID",
              message: "Enrollment code is invalid or expired",
            });
          }

          const now = nowFn();
          const identifier = enrollmentIdentifier(session.user.id);
          const hashed = hashEnrollmentCode(parsedCode);

          const consumed = await options.database
            .delete(verifications)
            .where(
              and(
                eq(verifications.identifier, identifier),
                eq(verifications.value, hashed),
                gt(verifications.expiresAt, now)
              )
            )
            .returning({ id: verifications.id });

          if (consumed.length === 0) {
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.check-failed",
              actorUserId: session.user.id,
              metadata: { reason: "code-invalid" },
              now,
            });
            throw new APIError("BAD_REQUEST", {
              code: "ENROLLMENT_CODE_INVALID",
              message: "Enrollment code is invalid or expired",
            });
          }

          const registrationAllowedUntil = new Date(
            now.getTime() + REGISTRATION_WINDOW_SECONDS * 1000
          );

          await options.database
            .update(sessions)
            .set({ registrationAllowedUntil, updatedAt: now })
            .where(eq(sessions.id, session.session.id));

          await writeFactorAudit(options.database, options.observability, {
            action: "auth.factor.code-redeemed",
            actorUserId: session.user.id,
            metadata: {
              registrationAllowedUntil: registrationAllowedUntil.toISOString(),
            },
            now,
          });

          return ctx.json({
            registrationAllowedUntil: registrationAllowedUntil.toISOString(),
          });
        }
      ),

      passkeyFactorSendEnrollmentCode: createAuthEndpoint(
        "/passkey-factor/send-enrollment-code",
        { method: "POST" },
        async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (!session) {
            throw new APIError("UNAUTHORIZED", {
              code: "AUTH_REQUIRED",
              message: "Authentication required",
            });
          }

          if (!options.isFactorRequired(session.user)) {
            throw new APIError("FORBIDDEN", {
              code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
              message: "Passkey registration is not enabled for this account",
            });
          }

          if (session.user.emailVerified !== true) {
            throw new APIError("FORBIDDEN", {
              code: "EMAIL_NOT_VERIFIED",
              message:
                "Verify your email address before requesting a passkey enrollment code.",
            });
          }

          const existingPasskeys = await options.database
            .select({ id: passkeys.id })
            .from(passkeys)
            .where(eq(passkeys.userId, session.user.id))
            .limit(1);

          if (existingPasskeys.length > 0) {
            throw new APIError("CONFLICT", {
              code: "PASSKEY_ALREADY_ENROLLED",
              message:
                "A passkey is already enrolled for this account. Use Verify with passkey to sign in.",
            });
          }

          const sendEnrollmentCode = options.email?.sendPasskeyEnrollmentCode;
          if (!sendEnrollmentCode) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "EMAIL_NOT_CONFIGURED",
              message:
                "Email delivery is not configured in this environment. Request a code from the host CLI instead.",
            });
          }

          if (
            options.allowEnrollmentEmail &&
            !(await options.allowEnrollmentEmail(session.user.email))
          ) {
            throw new APIError("TOO_MANY_REQUESTS", {
              code: "RATE_LIMITED",
              message:
                "Too many enrollment code requests. Wait a few minutes, then try again.",
            });
          }

          const now = nowFn();
          const expiresInMinutes = SELF_SERVICE_ENROLLMENT_CODE_SECONDS / 60;
          const code = generateEnrollmentCode();
          const provider = await deliverEnrollmentCodeEmail(options, {
            code,
            email: session.user.email,
            expiresInMinutes,
            name: session.user.name,
            now,
            sendEnrollmentCode,
            userId: session.user.id,
          });

          const expiresAt = await persistEnrollmentCode(options.database, {
            code,
            now,
            ttlSeconds: SELF_SERVICE_ENROLLMENT_CODE_SECONDS,
            userId: session.user.id,
          });

          await writeFactorAudit(options.database, options.observability, {
            action: "auth.factor.code-emailed",
            actorUserId: session.user.id,
            metadata: {
              expiresAt: expiresAt.toISOString(),
              provider,
            },
            now,
          });

          ctx.setHeader("cache-control", "no-store");
          return ctx.json({
            expiresAt: expiresAt.toISOString(),
            expiresInMinutes,
          });
        }
      ),
      passkeyFactorStatus: createAuthEndpoint(
        "/passkey-factor/status",
        { method: "GET" },
        async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (!session) {
            throw new APIError("UNAUTHORIZED", {
              code: "AUTH_REQUIRED",
              message: "Authentication required",
            });
          }

          const creds = await options.database
            .select({ id: passkeys.id })
            .from(passkeys)
            .where(eq(passkeys.userId, session.user.id));

          ctx.setHeader("cache-control", "no-store");
          return ctx.json({
            enrolledCount: creds.length,
            hasPasskey: creds.length > 0,
          });
        }
      ),

      passkeyFactorVerify: createAuthEndpoint(
        "/passkey-factor/verify",
        { method: "POST" },
        async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (!session) {
            throw new APIError("UNAUTHORIZED", {
              code: "AUTH_REQUIRED",
              message: "Authentication required",
            });
          }

          const responsePayload = parseVerifyResponse(ctx.body);
          if (!responsePayload) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_PAYLOAD",
              message: "Invalid passkey assertion payload",
            });
          }

          const now = nowFn();
          const identifier = factorChallengeIdentifier(session.session.id);
          const consumed = await options.database
            .delete(verifications)
            .where(
              and(
                eq(verifications.identifier, identifier),
                gt(verifications.expiresAt, now)
              )
            )
            .returning({ value: verifications.value });

          const challengeRow = consumed[0];
          if (!challengeRow) {
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.check-failed",
              actorUserId: session.user.id,
              metadata: { reason: "no-challenge" },
              now,
            });
            throw new APIError("UNAUTHORIZED", {
              code: "PASSKEY_CHECK_FAILED",
              message: "Passkey check failed. Try again.",
            });
          }

          const foundCreds = await options.database
            .select({
              counter: passkeys.counter,
              credentialID: passkeys.credentialID,
              id: passkeys.id,
              publicKey: passkeys.publicKey,
              transports: passkeys.transports,
              userId: passkeys.userId,
            })
            .from(passkeys)
            .where(eq(passkeys.credentialID, responsePayload.id))
            .limit(1);

          const cred = foundCreds[0];
          if (!cred) {
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.check-failed",
              actorUserId: session.user.id,
              metadata: { reason: "unknown-credential" },
              now,
            });
            throw new APIError("UNAUTHORIZED", {
              code: "PASSKEY_CHECK_FAILED",
              message: "Passkey check failed. Try again.",
            });
          }

          if (cred.userId !== session.user.id) {
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.check-failed",
              actorUserId: session.user.id,
              metadata: {
                credentialHash: hashCredentialId(cred.credentialID),
                reason: "wrong-user",
              },
              now,
            });
            throw new APIError("UNAUTHORIZED", {
              code: "PASSKEY_CHECK_FAILED",
              message: "Passkey check failed. Try again.",
            });
          }

          const verification = await verifyFactorAssertion({
            credential: cred,
            expectedChallenge: challengeRow.value,
            expectedOrigin: options.origin,
            expectedRPID: options.rpID,
            response: responsePayload,
          });

          if (!verification.ok) {
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.check-failed",
              actorUserId: session.user.id,
              metadata: {
                credentialHash: hashCredentialId(cred.credentialID),
                reason: verification.reason,
              },
              now,
            });
            throw new APIError("UNAUTHORIZED", {
              code: "PASSKEY_CHECK_FAILED",
              message: "Passkey check failed. Try again.",
            });
          }

          await options.database
            .update(passkeys)
            .set({ counter: verification.newCounter })
            .where(
              and(
                eq(passkeys.id, cred.id),
                or(
                  eq(passkeys.counter, 0),
                  lt(passkeys.counter, verification.newCounter)
                )
              )
            );

          await options.database
            .update(sessions)
            .set({ factorVerifiedAt: now, updatedAt: now })
            .where(eq(sessions.id, session.session.id));

          await writeFactorAudit(options.database, options.observability, {
            action: "auth.factor.check-passed",
            actorUserId: session.user.id,
            metadata: { credentialHash: hashCredentialId(cred.credentialID) },
            now,
          });

          return ctx.json({ verifiedAt: now.toISOString() });
        }
      ),
    },
    hooks: {
      after: [
        {
          handler: createAuthMiddleware(async (ctx) => {
            const returned = isPlainObject(ctx.context)
              ? ctx.context["returned"]
              : undefined;
            if (returned === undefined || returned instanceof APIError) return;
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const now = nowFn();
            await options.database
              .update(sessions)
              .set({ registrationAllowedUntil: null, updatedAt: now })
              .where(eq(sessions.id, session.session.id));
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.passkey-added",
              actorUserId: session.user.id,
              metadata: {},
              now,
            });
          }),
          matcher: (context) => context.path === "/passkey/verify-registration",
        },
        {
          handler: createAuthMiddleware((ctx): Promise<unknown> => {
            const returned = isPlainObject(ctx.context)
              ? ctx.context["returned"]
              : undefined;
            if (!isPlainObject(returned) || returned instanceof APIError) {
              return Promise.resolve(undefined);
            }
            return Promise.resolve(
              ctx.json({ ...returned, userVerification: "required" })
            );
          }),
          matcher: (context) =>
            context.path === "/passkey/generate-authenticate-options",
        },
        {
          handler: createAuthMiddleware(async (ctx): Promise<unknown> => {
            if (!isPlainObject(ctx.context)) return undefined;
            const returned = ctx.context["returned"];
            if (returned === undefined || returned instanceof APIError) {
              return undefined;
            }
            const created = extractNewPasskeySession(ctx.context);
            if (!created) return undefined;
            const now = nowFn();
            await options.database
              .update(sessions)
              .set({ factorVerifiedAt: now, updatedAt: now })
              .where(eq(sessions.id, created.sessionId));
            const credentialId = extractCredentialId(ctx.body);
            await writeFactorAudit(options.database, options.observability, {
              action: "auth.factor.check-passed",
              actorUserId: created.userId,
              metadata: {
                ...(credentialId
                  ? { credentialHash: hashCredentialId(credentialId) }
                  : {}),
                method: "passkey-sign-in",
              },
              now,
            });
            if (isPlainObject(returned) && isPlainObject(returned["session"])) {
              return ctx.json({
                ...returned,
                session: {
                  ...returned["session"],
                  factorVerifiedAt: now,
                },
              });
            }
            return undefined;
          }),
          matcher: (context) =>
            context.path === "/passkey/verify-authentication",
        },
      ],
      before: [
        {
          handler: createAuthMiddleware(() => {
            throw new APIError("NOT_FOUND", {
              code: "NOT_FOUND",
              message: "Not found",
            });
          }),
          matcher: (context) =>
            typeof context.path === "string" &&
            DISABLED_PASSKEY_PATHS[context.path] === true,
        },
        {
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (session === null) {
              throw new APIError("UNAUTHORIZED", {
                code: "AUTH_REQUIRED",
                message: "Authentication required",
              });
            }
            if (!options.isFactorRequired(session.user)) {
              throw new APIError("FORBIDDEN", {
                code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
                message: "Passkey registration is not allowed",
              });
            }

            const rawRows = await options.database
              .select({
                factorVerifiedAt: sessions.factorVerifiedAt,
                registrationAllowedUntil: sessions.registrationAllowedUntil,
              })
              .from(sessions)
              .where(eq(sessions.id, session.session.id))
              .limit(1);

            const row = rawRows[0];
            const now = nowFn();
            const hasWindow =
              row?.registrationAllowedUntil !== null &&
              row?.registrationAllowedUntil !== undefined &&
              row.registrationAllowedUntil.getTime() > now.getTime();
            const hasFreshFactor =
              row?.factorVerifiedAt !== null &&
              row?.factorVerifiedAt !== undefined &&
              now.getTime() - row.factorVerifiedAt.getTime() <=
                FACTOR_FRESH_SECONDS * 1000;

            if (hasWindow || hasFreshFactor) return;
            throw new APIError("FORBIDDEN", {
              code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
              message:
                "Redeem an enrollment code or complete a fresh passkey check first",
            });
          }),
          matcher: (context) =>
            typeof context.path === "string" &&
            REGISTER_PASSKEY_PATHS[context.path] === true,
        },
      ],
    },
    id: "passkey-factor",
  };
};
