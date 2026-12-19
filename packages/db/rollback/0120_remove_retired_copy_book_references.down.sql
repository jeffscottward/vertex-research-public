-- Guarded reversal of 0120_remove_retired_copy_book_references.
-- Removes the generic copy_trading_leg row only while unedited since migration 0120.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."semantic_terms" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."semantic_terms"
    WHERE "id" = 'copy_trading_leg'
      AND ("updated_by" IS NOT NULL OR "certified_by" IS DISTINCT FROM 'migration 0120')
  ) THEN
    RAISE EXCEPTION 'copy_trading_leg was edited after migration 0120; refusing rollback';
  END IF;
END
$$;
DELETE FROM "public"."semantic_terms" WHERE "id" = 'copy_trading_leg';
COMMIT;
