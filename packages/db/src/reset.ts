import { sql } from "drizzle-orm";
import type { DevelopmentEnvironment } from "./seeds/index.ts";
import { type Database, withTransaction } from "./server/client.ts";

export type ResetDevelopmentOptions = Readonly<{
  environment: DevelopmentEnvironment;
}>;

export type ResetDevelopmentResult = Readonly<{
  tablesCleared: number;
}>;

export class DevelopmentResetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DevelopmentResetError";
  }
}

// The product tables that a reset names. CASCADE also empties every table that
// references them, such as the operator-plane tables owned by @darkfactory/jobs,
// so this package never needs to know their names.
const RESET_TABLES = [
  "session",
  "account",
  "addresses",
  "profiles",
  "user_preferences",
  "feature_items",
  "watchlist_items",
  "baskets",
  "basket_members",
  "pick_lists",
  "pick_list_snapshots",
  "pick_list_members",
  "pick_list_bucket_sectors",
  "plays",
  "contact_rate_limits",
  "audit_records",
  "user",
  "verification",
  "rate_limit",
  "outbox_events",
] as const;

export const resetDevelopment = async (
  database: Database,
  options: ResetDevelopmentOptions
): Promise<ResetDevelopmentResult> => {
  if (options.environment !== "development" && options.environment !== "test") {
    throw new DevelopmentResetError(
      "Development reset requires an explicit development or test environment"
    );
  }

  await withTransaction(database, async (transaction) => {
    return await transaction.execute(
      sql`TRUNCATE TABLE ${sql.join(
        RESET_TABLES.map((table) => sql.identifier(table)),
        sql`, `
      )} RESTART IDENTITY CASCADE`
    );
  });

  return Object.freeze({ tablesCleared: RESET_TABLES.length });
};
