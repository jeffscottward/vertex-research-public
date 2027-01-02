-- Guarded reversal of 0134_flow_whale_contracts only. This file is not the rollback path: the rollback
-- is "deploy the previous app", which runs on the migrated database (the wider check and the new
-- table do not affect it).
-- Before this file runs, a person must delete the whale_oi rows from flow_samples; else the narrower
-- check fails and the transaction rolls back. Dropping flow_whale_contracts loses the stored whale
-- contracts: the option prints they come from are pruned after 14 days, so older days cannot be
-- built again. Keep the table unless it must go.
-- No cascading drops, truncation or row deletes. Drizzle ledger reconciliation is deliberately
-- not automated: after this rollback the 0134 row stays in drizzle.__drizzle_migrations.
-- Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
ALTER TABLE "public"."flow_samples" DROP CONSTRAINT "flow_samples_check";
ALTER TABLE "public"."flow_samples" ADD CONSTRAINT "flow_samples_check" CHECK (("flow_samples"."symbol" in ('SPY', 'ES', 'QQQ', 'NQ') or ("flow_samples"."symbol" in ('IWM', 'NVDA') and "flow_samples"."source" = 'options')) and "flow_samples"."source" in ('ticks', 'depth', 'options', 'gex', 'net_drift', 'market_premium') and "flow_samples"."status" in ('ok', 'empty', 'unavailable', 'skipped') and "flow_samples"."items" >= 0 and length(coalesce("flow_samples"."message", '')) <= 300);
LOCK TABLE "public"."flow_whale_contracts" IN ACCESS EXCLUSIVE MODE;
DROP TABLE "public"."flow_whale_contracts";
COMMIT;
