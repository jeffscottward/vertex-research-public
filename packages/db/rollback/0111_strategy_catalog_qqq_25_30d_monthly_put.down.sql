-- Guarded reversal of 0111_strategy_catalog_qqq_25_30d_monthly_put only.
-- Deletes the catalog row only while it was not edited or referenced by any dependent table.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."strategies" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."strategies" s
    WHERE s."id" IN ('strategy-seed-qqq-25-30d-monthly-put-spread')
      AND (
        s."updated_at" <> s."created_at"
        OR EXISTS (SELECT 1 FROM "public"."strategy_presets" p WHERE p."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."backtest_results" b WHERE b."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."backtest_runs" br WHERE br."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."optimization_runs" o WHERE o."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."strategy_specs" sp WHERE sp."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."deployment_requests" dr WHERE dr."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."sealed_holdout_ledger" sh WHERE sh."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."autopilot_candidates" ac WHERE ac."strategy_id" = s."id")
      )
  ) THEN
    RAISE EXCEPTION 'catalog strategy has operator edits, presets or dependent rows; refusing rollback';
  END IF;
END
$$;
DELETE FROM "public"."strategies" WHERE "id" IN ('strategy-seed-qqq-25-30d-monthly-put-spread');
COMMIT;
