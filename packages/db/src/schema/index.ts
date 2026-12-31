// What: Drizzle schema barrel re-exporting all domain schema modules plus the order-confirmation replay nonce table.
// Used by: packages/db/src/server/repositories.ts, packages/auth/src/server.ts, packages/db/src/seeds/index.ts, packages/db/drizzle.config.ts.
// See: packages/db/migrations/; docs/deploy.md#migrations.
import { index, pgTable, text } from "drizzle-orm/pg-core";
import { utcTimestamp } from "./timestamp.ts";

export * from "./vertex.ts";
export * from "./notification.ts";
export * from "./object-metadata.ts";
export * from "./vertex-authorization.ts";
export * from "./vertex-commands.ts";
export * from "./vertex-native-facts.ts";
export * from "./vertex-policy.ts";
export * from "./vertex-worker.ts";
export * from "./notification-grants.ts";
export * from "./vertex-model-use.ts";
export * from "./vertex-epoch-transitions.ts";
export * from "./vertex-native-approval-audit.ts";
export {
  vertexResearchChatThreads,
  vertexResearchChatMessages,
} from "./vertex-research-chat.ts";
export * from "./vertex-research-chat-copies.ts";
export * from "./vertex-research-chat-execution.ts";
export * from "./vertex-research-chat-worker.ts";
export * from "./vertex-research-chat-model-privacy.ts";
export * from "./vertex-research-chat-advisory.ts";
export * from "./vertex-research-chat-debate.ts";
export * from "./vertex-research-chat-native-evidence.ts";
export * from "./research-reports.ts";
export * from "./research-studies.ts";
export * from "./research-screen.ts";
export * from "./sector-breadth.ts";
export * from "./valuation-scan.ts";
export * from "./finviz.ts";
export * from "./jev-verdict-log.ts";
export * from "./flow.ts";
export * from "./openbb.ts";
export * from "./openbb-catalysts.ts";
export * from "./openbb-freshness.ts";
export * from "./semantic-layer.ts";
export * from "./academy-content.ts";
export * from "./golive.ts";
export * from "./leveraged-etf.ts";
export * from "./option-chain-snapshots.ts";
export * from "./order-costs.ts";
export * from "./vertex-order-claims.ts";
export * from "./paper-orders.ts";
export * from "./sealed-holdout.ts";
export * from "./agent-durable-outcomes.ts";
export * from "./daily-redeployment.ts";
export * from "./master-rules.ts";
export * from "./assistant-checkpoints.ts";
export * from "../generated/schema-registry.ts";
export * from "./agent-production.ts";
export * from "./auth-core.ts";
export * from "./watchlist-baskets.ts";
export * from "./research-ops.ts";
export * from "./assistant.ts";
export * from "./collector-jobs.ts";
export * from "./strategy-validation-runs.ts";
export * from "./market-signals.ts";

export const vertexOrderConfirmNonces = pgTable(
  "vertex_order_confirm_nonces",
  {
    nonce: text("nonce").primaryKey(),
    expiresAt: utcTimestamp("expires_at").notNull(),
    consumedAt: utcTimestamp("consumed_at").defaultNow().notNull(),
  },
  (table) => [
    index("vertex_order_confirm_nonces_expires_at_idx").on(table.expiresAt),
  ]
);
