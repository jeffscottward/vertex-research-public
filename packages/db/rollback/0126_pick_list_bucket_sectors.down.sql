-- Reversal of 0126_pick_list_bucket_sectors only. Drops the stored bucket-member sectors; the next
-- Make or Refresh bucket cannot restore a sector whose snapshots are gone, so roll back only with
-- the app release that reads this table.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
DROP TABLE IF EXISTS "public"."pick_list_bucket_sectors";
COMMIT;
