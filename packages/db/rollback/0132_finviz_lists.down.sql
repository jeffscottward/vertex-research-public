-- Reversal of 0132_finviz_lists only.
-- This file is not the routine rollback path: the routine rollback is "deploy the previous app",
-- which runs on the migrated database and ignores this table.
-- The snapshots are a cache: every row can be read again from the source, so rows do not block the
-- reversal. The request gate with its pause belongs to 0131 and stays.
-- No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is deliberately
-- not automated; coordinate it separately before re-application.
-- Outside discoverable migrations.
BEGIN;

SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;

DROP TABLE "public"."finviz_page_snapshots";

COMMIT;
