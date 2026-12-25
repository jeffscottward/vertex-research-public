-- Reversal of 0128_option_chain_quote_source only. Drops who gave bid and ask of each stored option quote;
-- the values cannot be computed again. Roll back only with the app release that reads this column.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
ALTER TABLE "public"."option_chain_snapshot_quotes" DROP CONSTRAINT IF EXISTS "option_chain_snapshot_quotes_quote_source_check";
ALTER TABLE "public"."option_chain_snapshot_quotes" DROP COLUMN IF EXISTS "quote_source";
COMMIT;
