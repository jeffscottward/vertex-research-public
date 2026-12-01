-- Reversal of 0105_openbb_lse_data_gap_feeds: drops the three LSE data-gap OpenBB tables.
-- Refuses while rows exist; drops only empty tables.
-- Drizzle ledger reconciliation is deliberately not automated.
-- Run with `psql -v ON_ERROR_STOP=1` WITHOUT `--single-transaction` (the file has its own BEGIN/COMMIT).
BEGIN;
SET LOCAL search_path = pg_catalog, public;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."openbb_company_fundamentals")
    OR EXISTS (SELECT 1 FROM "public"."openbb_corporate_actions")
    OR EXISTS (SELECT 1 FROM "public"."openbb_ais_vessels") THEN
    RAISE EXCEPTION 'openbb LSE data-gap tables are not empty; refusing rollback';
  END IF;
END
$$;
DROP TABLE "public"."openbb_ais_vessels";
DROP TABLE "public"."openbb_corporate_actions";
DROP TABLE "public"."openbb_company_fundamentals";
COMMIT;
