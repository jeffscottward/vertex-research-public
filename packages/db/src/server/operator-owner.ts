import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { users } from "../schema/index.ts";

/**
 * The owner (`userId` column) is still an operator: an active, email-verified user whose email is
 * on the list (case-insensitive). Null when the list names no email, so no owner qualifies.
 */
export const operatorOwnerCondition = (
  userId: AnyPgColumn,
  operatorEmails: readonly string[] | undefined
): SQL | null => {
  const emails = [
    ...new Set(
      (operatorEmails ?? [])
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email.length > 0)
    ),
  ];
  if (emails.length === 0) return null;
  return sql`${userId} in (select ${users.id} from ${users} where ${users.status} = 'active' and ${users.emailVerified} = true and lower(${users.email}) in (${sql.join(
    emails.map((email) => sql`${email}`),
    sql`, `
  )}))`;
};
