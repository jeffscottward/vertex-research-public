-- Reversal of 0113_golive_topdown_thesis only.
-- Refuses when any draft holds a stored top_down_thesis record so audit data is never dropped
-- silently. Remove or archive those rows by hand first (an owner decision: they may be approved
-- drafts).
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."golive_drafts" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."golive_drafts" WHERE "top_down_thesis" IS NOT NULL) THEN
    RAISE EXCEPTION '0113 rollback refused: drafts with stored top_down_thesis exist';
  END IF;
END
$$;
ALTER TABLE "public"."golive_drafts" DROP CONSTRAINT "golive_drafts_top_down_thesis_check";
ALTER TABLE "public"."golive_drafts" DROP COLUMN "top_down_thesis";
COMMIT;
