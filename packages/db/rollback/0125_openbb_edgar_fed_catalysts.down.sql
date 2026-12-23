-- Reversal of 0125_openbb_edgar_fed_catalysts: drops the four EDGAR & Fed catalyst OpenBB tables.
-- Refuses while rows exist; drops only empty tables.
-- Drizzle ledger reconciliation is deliberately not automated.
-- Run with `psql -v ON_ERROR_STOP=1` WITHOUT `--single-transaction` (the file has its own BEGIN/COMMIT).
BEGIN;
SET LOCAL search_path = pg_catalog, public;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."openbb_fomc_statements")
    OR EXISTS (SELECT 1 FROM "public"."openbb_fomc_dot_plot")
    OR EXISTS (SELECT 1 FROM "public"."openbb_sec_forensic_sections")
    OR EXISTS (SELECT 1 FROM "public"."openbb_sec_equity_catalysts") THEN
    RAISE EXCEPTION 'openbb EDGAR/Fed catalyst tables are not empty; refusing rollback';
  END IF;
END
$$;
DROP TABLE "public"."openbb_sec_equity_catalysts";
DROP TABLE "public"."openbb_sec_forensic_sections";
DROP TABLE "public"."openbb_fomc_dot_plot";
DROP TABLE "public"."openbb_fomc_statements";
COMMIT;
