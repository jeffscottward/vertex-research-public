#!/usr/bin/env bun
// What: Host-only CLI for issuing one-time passkey enrollment codes and resetting a user's second factor.
// Usage:
//   bun scripts/vertex-passkey-host.ts issue-code --email <email>
//   bun scripts/vertex-passkey-host.ts reset --email <email>
import {
  issueEnrollmentCode,
  resetSecondFactor,
} from "@darkfactory/auth/server";
import { openRequestScope } from "@darkfactory/db/server";

const parseArgs = (
  argv: readonly string[]
): { command: string; email: string } => {
  const [command, ...rest] = argv;
  if (command !== "issue-code" && command !== "reset") {
    throw new Error(
      "Usage: bun scripts/vertex-passkey-host.ts <issue-code|reset> --email <email>"
    );
  }
  const emailIdx = rest.indexOf("--email");
  const email = emailIdx >= 0 ? rest[emailIdx + 1] : undefined;
  if (!email || email.trim().length === 0) {
    throw new Error("Missing required --email <email> argument");
  }
  return { command, email: email.trim() };
};

const main = async (): Promise<void> => {
  const databaseUrl = process.env["DATABASE_URL"]?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const { command, email } = parseArgs(process.argv.slice(2));
  const scope = await openRequestScope({
    connectionString: databaseUrl,
    schedule: (task) => {
      task.catch(() => undefined);
    },
  });
  try {
    if (command === "issue-code") {
      const result = await issueEnrollmentCode(scope.db, email);
      process.stdout.write(
        `Issued enrollment code for ${result.email} (expires ${result.expiresAt.toISOString()}):\n${result.code}\n`
      );
      return;
    }
    const result = await resetSecondFactor(scope.db, email);
    process.stdout.write(
      `Reset second factor for ${result.email}: deleted ${result.deletedPasskeys} passkey(s), ${result.deletedSessions} session(s).\n`
    );
  } finally {
    await scope.finalize();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exit(1);
});
