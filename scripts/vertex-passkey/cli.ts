// What: Host-only CLI implementation for issuing passkey enrollment codes and resetting second factor.
// Used by: scripts/vertex-passkey-host.ts.
import {
  issueEnrollmentCode,
  resetSecondFactor,
} from "@darkfactory/auth/server";
import { openRequestScope } from "@darkfactory/db/server";

export const parsePasskeyHostArgs = (
  argv: readonly string[]
): Readonly<{ command: "issue-code" | "reset"; email: string }> => {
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

export const runPasskeyHostCli = async (
  argv: readonly string[] = process.argv.slice(2)
): Promise<number> => {
  try {
    const databaseUrl = process.env["DATABASE_URL"]?.trim();
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required");
    }
    const { command, email } = parsePasskeyHostArgs(argv);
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
        return 0;
      }
      const result = await resetSecondFactor(scope.db, email);
      process.stdout.write(
        `Reset second factor for ${result.email}: deleted ${result.deletedPasskeys} passkey(s), ${result.deletedSessions} session(s).\n`
      );
      return 0;
    } finally {
      await scope.finalize();
    }
  } catch (error: unknown) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
};
