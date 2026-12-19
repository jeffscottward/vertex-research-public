-- Replace retired copy-book semantic term with generic copy_trading_leg and
-- remove retired external SOX checklist strategy catalog seed (owner decision 2026-12-19).
DELETE FROM "public"."strategies"
WHERE "id" = 'strategy-seed-nicholascrown-sox-macro-checklist'
  AND NOT EXISTS (SELECT 1 FROM "public"."strategy_presets" p WHERE p."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."backtest_results" b WHERE b."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."backtest_runs" br WHERE br."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."optimization_runs" o WHERE o."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."strategy_specs" sp WHERE sp."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."deployment_requests" dr WHERE dr."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."sealed_holdout_ledger" sh WHERE sh."strategy_id" = "strategies"."id")
  AND NOT EXISTS (SELECT 1 FROM "public"."autopilot_candidates" ac WHERE ac."strategy_id" = "strategies"."id");
--> statement-breakpoint
DELETE FROM "public"."semantic_terms"
WHERE "id" = 'crown_copy_leg';
--> statement-breakpoint
INSERT INTO "public"."semantic_terms" (
  "id", "label", "description", "synonyms", "source", "feed_path", "mapped_columns", "unit", "params", "certified", "certified_at", "certified_by", "certification_note"
) VALUES (
  'copy_trading_leg',
  'Copy-trading book legs',
  'Copy-trading book legs and their share of NLV. Vertex has no data source for them (copyTrading is only an input flag of the risk allocator). The answer is not available; do not estimate.',
  '["copy trading", "copy trading book", "copy book", "copy legs"]'::jsonb,
  'none',
  null,
  '[]'::jsonb,
  'count',
  '[]'::jsonb,
  true,
  now(),
  'migration 0120',
  'Renamed to generic copy-trading sleeve terminology per owner decision 2026-12-19.'
)
ON CONFLICT ("id") DO UPDATE SET
  "label" = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "synonyms" = EXCLUDED."synonyms",
  "certified_at" = EXCLUDED."certified_at",
  "certified_by" = EXCLUDED."certified_by",
  "certification_note" = EXCLUDED."certification_note";
