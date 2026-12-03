-- Guarded reversal of 0109_strategy_catalog_quant_16_models only.
-- Deletes the 16 catalog rows only while none were edited and no preset, spec, backtest, backtest run,
-- optimization run, deployment request, sealed holdout ledger or Autopilot candidate references any of them (no silent SET NULL).
-- No research_studies document belongs to these rows.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
-- Run with `psql -v ON_ERROR_STOP=1` WITHOUT `--single-transaction` (the file has its own BEGIN/COMMIT).
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."strategies" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."strategies" s
    WHERE s."id" IN (
      'strategy-seed-ols-factor-regression',
      'strategy-seed-elastic-net',
      'strategy-seed-garch-1-1',
      'strategy-seed-kalman-filter',
      'strategy-seed-cointegration-pairs',
      'strategy-seed-hidden-markov-model',
      'strategy-seed-pca',
      'strategy-seed-var-expected-shortfall',
      'strategy-seed-mean-variance',
      'strategy-seed-risk-parity-hrp',
      'strategy-seed-black-scholes',
      'strategy-seed-monte-carlo-simulation',
      'strategy-seed-gradient-boosting',
      'strategy-seed-lstm-transformer',
      'strategy-seed-reinforcement-learning',
      'strategy-seed-almgren-chriss'
    )
      AND (
        s."updated_at" <> s."created_at"
        OR EXISTS (SELECT 1 FROM "public"."strategy_presets" p WHERE p."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."backtest_results" b WHERE b."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."backtest_runs" r WHERE r."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."optimization_runs" o WHERE o."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."strategy_specs" q WHERE q."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."deployment_requests" d WHERE d."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."sealed_holdout_ledger" h WHERE h."strategy_id" = s."id")
        OR EXISTS (SELECT 1 FROM "public"."autopilot_candidates" a WHERE a."strategy_id" = s."id")
      )
  ) THEN
    RAISE EXCEPTION 'catalog strategy has operator edits or linked rows; refusing rollback';
  END IF;
END
$$;
DELETE FROM "public"."strategies" WHERE "id" IN (
  'strategy-seed-ols-factor-regression',
  'strategy-seed-elastic-net',
  'strategy-seed-garch-1-1',
  'strategy-seed-kalman-filter',
  'strategy-seed-cointegration-pairs',
  'strategy-seed-hidden-markov-model',
  'strategy-seed-pca',
  'strategy-seed-var-expected-shortfall',
  'strategy-seed-mean-variance',
  'strategy-seed-risk-parity-hrp',
  'strategy-seed-black-scholes',
  'strategy-seed-monte-carlo-simulation',
  'strategy-seed-gradient-boosting',
  'strategy-seed-lstm-transformer',
  'strategy-seed-reinforcement-learning',
  'strategy-seed-almgren-chriss'
);
COMMIT;
