// What: shared UTC timestamp column helper for Drizzle pgTable definitions.
// Used by: packages/db/src/schema/{index,auth-core,watchlist-baskets,research-ops,assistant,market-signals,sealed-holdout,sector-breadth}.ts.
import { timestamp } from "drizzle-orm/pg-core";

export const utcTimestamp = (name: string) => {
  return timestamp(name, { withTimezone: true });
};
