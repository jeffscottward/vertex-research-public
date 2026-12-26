-- Guarded reversal of 0130_vertex_order_costs only.
-- This file is not the routine rollback path: the routine rollback is "deploy the previous app",
-- which runs on the migrated database and ignores these tables.
-- Refuses while any row exists, because the order-time quotes and the IBKR fills cannot be read
-- again later. No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is
-- deliberately not automated; coordinate it separately before re-application.
-- Outside discoverable migrations.
BEGIN;

SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;

LOCK TABLE "public"."vertex_order_fills" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."vertex_order_quotes" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."vertex_order_fills")
    OR EXISTS (SELECT 1 FROM "public"."vertex_order_quotes") THEN
    RAISE EXCEPTION 'vertex_order_fills or vertex_order_quotes is not empty; refusing rollback';
  END IF;
END
$$;

DROP TABLE "public"."vertex_order_fills";
DROP TABLE "public"."vertex_order_quotes";

COMMIT;
