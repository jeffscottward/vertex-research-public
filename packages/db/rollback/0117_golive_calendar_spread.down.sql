-- Reversal of 0117_golive_calendar_spread only.
-- Refuses when any calendar spread draft (callCalendar, putCalendar, or non-null far_expiry)
-- or any golive_plans row containing a calendar sleeve exists: the old fields check and schema
-- cannot hold them. Remove those rows by hand first (an owner decision: they may be approved).
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."golive_drafts", "public"."golive_plans" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "public"."golive_drafts"
    WHERE "structure" IN ('callCalendar', 'putCalendar') OR "far_expiry" IS NOT NULL
  ) THEN
    RAISE EXCEPTION '0117 rollback refused: calendar spread drafts exist';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "public"."golive_plans" AS p,
         jsonb_array_elements(p."sleeves") AS s
    WHERE s->>'structure' IN ('callCalendar', 'putCalendar')
  ) THEN
    RAISE EXCEPTION '0117 rollback refused: golive_plans contains a calendar spread sleeve';
  END IF;
END
$$;
ALTER TABLE "public"."golive_drafts" DROP CONSTRAINT "golive_drafts_far_expiry_check";
ALTER TABLE "public"."golive_drafts" DROP CONSTRAINT "golive_drafts_fields_check";
ALTER TABLE "public"."golive_drafts" ADD CONSTRAINT "golive_drafts_fields_check" CHECK ("golive_drafts"."kind" in ('entry', 'exit') and "golive_drafts"."structure" in ('callDebitVertical', 'putDebitVertical', 'putCreditVertical', 'callCreditVertical', 'longCall', 'longPut') and "golive_drafts"."state" in ('proposed', 'approved', 'rejected', 'expired') and ("golive_drafts"."entry_basis" is null or "golive_drafts"."entry_basis" in ('signal_today', 'model_holds_account_does_not')) and ("golive_drafts"."exit_reason" is null or "golive_drafts"."exit_reason" in ('loser_3_trading_days_before_expiry', 'winner_expiry_day_1545_et', 'monthly_roll')) and ("golive_drafts"."node_badge_at_decision" is null or "golive_drafts"."node_badge_at_decision" in ('running-disarmed', 'running-armed', 'down', 'unknown')) and "golive_drafts"."exit_rule" = 'owner_standing_rule_v1' and "golive_drafts"."expiry" ~ '^[0-9]{8}$' and "golive_drafts"."long_strike" > 0 and "golive_drafts"."long_strike" < 'Infinity'::double precision and "golive_drafts"."short_strike" > 0 and "golive_drafts"."short_strike" < 'Infinity'::double precision and "golive_drafts"."long_strike" <> "golive_drafts"."short_strike" and char_length("golive_drafts"."sleeve_key") between 1 and 40 and char_length("golive_drafts"."symbol") between 1 and 10 and jsonb_typeof("golive_drafts"."signal_facts") = 'array');
ALTER TABLE "public"."golive_drafts" DROP COLUMN "far_expiry";
COMMIT;
