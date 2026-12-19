-- Reversal of 0119_daily_redeployment_plans.
-- Roll the web build back first before dropping these proposal-only tables.
-- Run with `psql -v ON_ERROR_STOP=1` WITHOUT `--single-transaction`.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
DROP TABLE IF EXISTS "public"."daily_redeployment_positions";
DROP TABLE IF EXISTS "public"."daily_redeployment_plans";
COMMIT;
