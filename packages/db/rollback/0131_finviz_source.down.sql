-- Reversal of 0131_finviz_source only.
-- This file is not the routine rollback path: the routine rollback is "deploy the previous app",
-- which runs on the migrated database and ignores these tables.
-- The snapshots are a cache: every row can be read again from the source, so rows do not block the
-- reversal. A running pause after a refusal does: dropping it would let the reader start again early.
-- No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is deliberately
-- not automated; coordinate it separately before re-application.
-- Outside discoverable migrations.
BEGIN;

SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;

LOCK TABLE "public"."finviz_request_gate" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."finviz_stock_snapshots" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."finviz_request_gate" WHERE "paused_until" > now()) THEN
    RAISE EXCEPTION 'finviz_request_gate has a running pause; refusing rollback';
  END IF;
END
$$;

DROP TABLE "public"."finviz_stock_snapshots";
DROP TABLE "public"."finviz_request_gate";

COMMIT;
