-- Reversal of 0125_valuation_scan only. Drops the whole-market valuation scan runs and rows
-- (research data that the next collector run writes again).
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
DROP TABLE IF EXISTS "public"."valuation_scan_rows";
DROP TABLE IF EXISTS "public"."valuation_scan_runs";
COMMIT;
