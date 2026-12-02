-- Guarded reversal of 0108_sealed_holdout_ledger only.
-- Refuses while any sealed_holdout_ledger row exists: those rows are the tamper-resistant
-- one-shot holdout consumption ledger and must never be dropped silently. Export or clear
-- them deliberately first if an environment reset is intended.
-- No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is
-- deliberately not automated; coordinate it separately before re-application.
-- Run with `psql -v ON_ERROR_STOP=1` WITHOUT `--single-transaction` (the file has its own BEGIN/COMMIT).
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."sealed_holdout_ledger" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."sealed_holdout_ledger") THEN
    RAISE EXCEPTION 'sealed_holdout_ledger is not empty; refusing rollback';
  END IF;
END
$$;
DROP TRIGGER backtest_runs_sealed_holdout_guard ON "public"."backtest_runs";
DROP FUNCTION "public".backtest_runs_guard_sealed_holdout();
DROP TRIGGER backtest_results_sealed_holdout_guard ON "public"."backtest_results";
DROP FUNCTION "public".backtest_results_guard_sealed_holdout();
DROP TRIGGER sealed_holdout_ledger_no_truncate ON "public"."sealed_holdout_ledger";
DROP FUNCTION "public".sealed_holdout_ledger_reject_truncate();
DROP TRIGGER sealed_holdout_ledger_immutable ON "public"."sealed_holdout_ledger";
DROP FUNCTION "public".sealed_holdout_ledger_guard_mutation();
DROP TRIGGER sealed_holdout_ledger_insert_guard ON "public"."sealed_holdout_ledger";
DROP FUNCTION "public".sealed_holdout_ledger_before_insert();
DROP INDEX "public"."sealed_holdout_ledger_strategy_idx";
DROP INDEX "public"."sealed_holdout_ledger_status_idx";
DROP INDEX "public"."sealed_holdout_ledger_result_unique_idx";
DROP INDEX "public"."sealed_holdout_ledger_scope_unique_idx";
DROP TABLE "public"."sealed_holdout_ledger";
COMMIT;
