// What: Host-side passkey enrollment code issuance and second-factor reset helpers.
// Used by: scripts/vertex-passkey-host.ts, packages/auth/src/passkey-factor.ts.
import { createHash, randomInt, randomUUID } from "node:crypto";
import {
  auditRecords,
  passkeys,
  sessions,
  users,
  verifications,
} from "@darkfactory/db/schema";
import type { DatabaseExecutor } from "@darkfactory/db/server";
import { eq, inArray } from "drizzle-orm";
import { ENROLLMENT_CODE_SECONDS } from "./types.ts";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ENROLLMENT_CODE_LENGTH = 20;
export const SELF_SERVICE_ENROLLMENT_CODE_SECONDS = 900;

const ENROLLMENT_IDENTIFIER_PREFIX = "passkey-enroll:";
const FACTOR_CHALLENGE_IDENTIFIER_PREFIX = "passkey-factor:";

export const enrollmentIdentifier = (userId: string): string =>
  `${ENROLLMENT_IDENTIFIER_PREFIX}${userId}`;

export const factorChallengeIdentifier = (sessionId: string): string =>
  `${FACTOR_CHALLENGE_IDENTIFIER_PREFIX}${sessionId}`;

export const hashEnrollmentCode = (code: string): string =>
  createHash("sha256").update(code.trim().toUpperCase(), "utf8").digest("hex");

export const hashCredentialId = (credentialID: string): string =>
  createHash("sha256").update(credentialID, "utf8").digest("hex");

export const generateEnrollmentCode = (): string => {
  let output = "";
  for (let i = 0; i < ENROLLMENT_CODE_LENGTH; i += 1) {
    output += BASE32_ALPHABET[randomInt(0, BASE32_ALPHABET.length)];
  }
  return output;
};

export type IssueEnrollmentCodeResult = Readonly<{
  userId: string;
  email: string;
  code: string;
  expiresAt: Date;
}>;

export const persistEnrollmentCode = async (
  database: DatabaseExecutor,
  input: Readonly<{
    userId: string;
    code: string;
    now: Date;
    ttlSeconds: number;
  }>
): Promise<Date> => {
  const expiresAt = new Date(input.now.getTime() + input.ttlSeconds * 1000);
  const identifier = enrollmentIdentifier(input.userId);
  const hashed = hashEnrollmentCode(input.code);

  await database
    .delete(verifications)
    .where(eq(verifications.identifier, identifier));

  await database.insert(verifications).values({
    createdAt: input.now,
    expiresAt,
    id: randomUUID(),
    identifier,
    updatedAt: input.now,
    value: hashed,
  });

  return expiresAt;
};

export const issueEnrollmentCode = async (
  database: DatabaseExecutor,
  email: string,
  options: Readonly<{ now?: () => Date }> = {}
): Promise<IssueEnrollmentCodeResult> => {
  const normalizedEmail = email.trim().toLowerCase();
  const found = await database
    .select({ email: users.email, id: users.id, status: users.status })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  const user = found[0];
  if (!user) {
    throw new Error(`User not found: ${normalizedEmail}`);
  }
  if (user.status !== "active") {
    throw new Error(`User is not active: ${normalizedEmail}`);
  }

  const now = options.now ? options.now() : new Date();
  const code = generateEnrollmentCode();
  const expiresAt = await persistEnrollmentCode(database, {
    code,
    now,
    ttlSeconds: ENROLLMENT_CODE_SECONDS,
    userId: user.id,
  });

  await database.insert(auditRecords).values({
    action: "auth.factor.code-issued",
    actorUserId: null,
    createdAt: now,
    entityId: user.id,
    entityType: "user",
    id: randomUUID(),
    metadata: { expiresAt: expiresAt.toISOString(), source: "host" },
    requestId: `host:${randomUUID()}`,
  });

  return { code, email: user.email, expiresAt, userId: user.id };
};

export type ResetSecondFactorResult = Readonly<{
  userId: string;
  email: string;
  deletedPasskeys: number;
  deletedSessions: number;
}>;

export const resetSecondFactor = async (
  database: DatabaseExecutor,
  email: string,
  options: Readonly<{ now?: () => Date }> = {}
): Promise<ResetSecondFactorResult> => {
  const normalizedEmail = email.trim().toLowerCase();
  const found = await database
    .select({ email: users.email, id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  const user = found[0];
  if (!user) {
    throw new Error(`User not found: ${normalizedEmail}`);
  }

  const now = options.now ? options.now() : new Date();

  // Order per EGM Round 2 B1: select session IDs -> delete passkey-factor:* -> delete passkey-enroll:* -> delete passkeys -> delete sessions.
  const userSessions = await database
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, user.id));

  const challengeIds = userSessions.map((s) => factorChallengeIdentifier(s.id));
  if (challengeIds.length > 0) {
    await database
      .delete(verifications)
      .where(inArray(verifications.identifier, challengeIds));
  }

  await database
    .delete(verifications)
    .where(eq(verifications.identifier, enrollmentIdentifier(user.id)));

  const deletedPasskeys = await database
    .delete(passkeys)
    .where(eq(passkeys.userId, user.id))
    .returning({ id: passkeys.id });

  const deletedSessions = await database
    .delete(sessions)
    .where(eq(sessions.userId, user.id))
    .returning({ id: sessions.id });

  await database.insert(auditRecords).values({
    action: "auth.factor.reset",
    actorUserId: null,
    createdAt: now,
    entityId: user.id,
    entityType: "user",
    id: randomUUID(),
    metadata: {
      deletedPasskeys: deletedPasskeys.length,
      deletedSessions: deletedSessions.length,
      source: "host",
    },
    requestId: `host:${randomUUID()}`,
  });

  return {
    deletedPasskeys: deletedPasskeys.length,
    deletedSessions: deletedSessions.length,
    email: user.email,
    userId: user.id,
  };
};
