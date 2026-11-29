-- Guarded reversal of 0106_vertex_paper_orders only.
-- This file is not the rollback path: the rollback is "deploy the previous app"; it runs on the
-- migrated database and ignores these tables.
-- vertex_paper_accounts, vertex_paper_orders, vertex_paper_positions, and vertex_paper_fills hold
-- the isolated simulated paper-trading ledger (account_mode = 'paper'). Dropping them loses stored
-- paper trading history for good: check row counts first and drop only when loss is accepted.
-- No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is deliberately
-- not automated: after this rollback the 0105 row stays in drizzle.__drizzle_migrations, so
-- `db:migrate` skips 0105 and the tables stay missing. To re-apply, delete that ledger row (match
-- its hash) first, or apply 0105 alone again.
-- Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."vertex_paper_fills" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."vertex_paper_positions" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."vertex_paper_orders" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."vertex_paper_accounts" IN ACCESS EXCLUSIVE MODE;
DROP TABLE "public"."vertex_paper_fills";
DROP TABLE "public"."vertex_paper_positions";
DROP TABLE "public"."vertex_paper_orders";
DROP TABLE "public"."vertex_paper_accounts";
COMMIT;
