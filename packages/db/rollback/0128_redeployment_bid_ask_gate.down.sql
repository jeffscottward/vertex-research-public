-- Reversal of 0128_redeployment_bid_ask_gate only.
-- Refuses when any stored plan uses the new fields: the 0119 check cannot hold a sixth gate, and
-- dropping the columns would lose the bottom verdicts and blocked lists. Delete or re-ingest those
-- plans by hand first.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."daily_redeployment_plans", "public"."daily_redeployment_positions" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "public"."daily_redeployment_positions"
    WHERE jsonb_array_length("gates_json") <> 5
  ) THEN
    RAISE EXCEPTION 'redeployment bid/ask gate rollback refused: positions with a bid/ask gate exist';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "public"."daily_redeployment_plans"
    WHERE "bottom_verdict" IS NOT NULL
      OR jsonb_array_length("blocked_proposals_json") > 0
  ) THEN
    RAISE EXCEPTION 'redeployment bid/ask gate rollback refused: plans with a bottom verdict or blocked list exist';
  END IF;
END
$$;
ALTER TABLE "public"."daily_redeployment_positions" DROP CONSTRAINT "daily_redeployment_positions_json_check";
ALTER TABLE "public"."daily_redeployment_positions" ADD CONSTRAINT "daily_redeployment_positions_json_check" CHECK (jsonb_typeof("daily_redeployment_positions"."legs_json") = 'array' and jsonb_array_length("daily_redeployment_positions"."legs_json") between 1 and 2 and jsonb_typeof("daily_redeployment_positions"."gates_json") = 'array' and jsonb_array_length("daily_redeployment_positions"."gates_json") = 5);
ALTER TABLE "public"."daily_redeployment_plans" DROP CONSTRAINT "daily_redeployment_plans_bottom_verdict_check";
ALTER TABLE "public"."daily_redeployment_plans" DROP CONSTRAINT "daily_redeployment_plans_blocked_proposals_check";
ALTER TABLE "public"."daily_redeployment_plans" DROP COLUMN "bottom_verdict_reason";
ALTER TABLE "public"."daily_redeployment_plans" DROP COLUMN "bottom_verdict";
ALTER TABLE "public"."daily_redeployment_plans" DROP COLUMN "blocked_proposals_json";
COMMIT;
