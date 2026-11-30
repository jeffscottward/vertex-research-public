-- Guarded reversal of 0107_sector_breadth only.
-- Refuses while any member-day row exists: those rows are the point-in-time breadth history since
-- the first accepted member list, and Yahoo cannot serve the same frozen values again. Export or
-- delete them on purpose first. The member list and the status row are rebuilt by the next
-- sectorBreadth.collect, so they do not block the rollback.
-- No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is deliberately
-- not automated; coordinate it separately before re-application. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."sector_breadth_member_days" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."sector_breadth_members" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "public"."sector_breadth_status" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."sector_breadth_member_days") THEN
    RAISE EXCEPTION 'sector_breadth_member_days is not empty; refusing rollback';
  END IF;
END
$$;
DROP INDEX "public"."sector_breadth_member_days_session_idx";
DROP TABLE "public"."sector_breadth_status";
DROP TABLE "public"."sector_breadth_member_days";
DROP TABLE "public"."sector_breadth_members";
COMMIT;
