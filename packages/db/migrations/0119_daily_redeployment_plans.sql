CREATE TABLE "daily_redeployment_plans" (
	"plan_date" date PRIMARY KEY NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"regime_summary" text NOT NULL,
	"nlv_reference_usd" double precision NOT NULL,
	"nlv_source" text NOT NULL,
	"current_at_risk_pct" double precision NOT NULL,
	"target_at_risk_pct" double precision NOT NULL,
	"summary_headline" text NOT NULL,
	"buckets_json" jsonb NOT NULL,
	"phases_json" jsonb NOT NULL,
	"market_notes_json" jsonb NOT NULL,
	"report_urls_json" jsonb NOT NULL,
	"source_metadata_json" jsonb NOT NULL,
	CONSTRAINT "daily_redeployment_plans_regime_check" CHECK ("daily_redeployment_plans"."regime_summary" in ('risk_on', 'mixed', 'risk_off', 'incomplete')),
	CONSTRAINT "daily_redeployment_plans_nlv_check" CHECK ("daily_redeployment_plans"."nlv_reference_usd" > 0 and "daily_redeployment_plans"."nlv_source" in ('configured_reference', 'model_reference')),
	CONSTRAINT "daily_redeployment_plans_risk_pct_check" CHECK ("daily_redeployment_plans"."current_at_risk_pct" >= 0 and "daily_redeployment_plans"."current_at_risk_pct" <= 100 and "daily_redeployment_plans"."target_at_risk_pct" >= 0 and "daily_redeployment_plans"."target_at_risk_pct" <= 100),
	CONSTRAINT "daily_redeployment_plans_headline_check" CHECK (char_length("daily_redeployment_plans"."summary_headline") between 1 and 280),
	CONSTRAINT "daily_redeployment_plans_json_arrays_check" CHECK (jsonb_typeof("daily_redeployment_plans"."buckets_json") = 'array' and jsonb_typeof("daily_redeployment_plans"."phases_json") = 'array' and jsonb_typeof("daily_redeployment_plans"."market_notes_json") = 'array')
);
--> statement-breakpoint
CREATE TABLE "daily_redeployment_positions" (
	"plan_date" date NOT NULL,
	"position_key" text NOT NULL,
	"rank" integer NOT NULL,
	"symbol" text NOT NULL,
	"bucket_id" text NOT NULL,
	"action" text NOT NULL,
	"structure" text NOT NULL,
	"execution_mode" text NOT NULL,
	"phase_id" text NOT NULL,
	"current_nlv_pct" double precision NOT NULL,
	"target_nlv_pct" double precision NOT NULL,
	"max_loss_nlv_pct" double precision NOT NULL,
	"max_loss_usd" double precision NOT NULL,
	"max_profit_usd" double precision,
	"spot_price" double precision NOT NULL,
	"contracts" integer NOT NULL,
	"dte" integer NOT NULL,
	"exit_rule" text NOT NULL,
	"legs_json" jsonb NOT NULL,
	"gate_inputs_json" jsonb NOT NULL,
	"gates_json" jsonb NOT NULL,
	"rationale" text NOT NULL,
	"operator_preference" text DEFAULT 'manual_pending' NOT NULL,
	"operator_note" text,
	"preference_updated_at" timestamp with time zone,
	"preference_updated_by" text,
	CONSTRAINT "daily_redeployment_positions_plan_date_position_key_pk" PRIMARY KEY("plan_date","position_key"),
	CONSTRAINT "daily_redeployment_positions_key_symbol_check" CHECK ("daily_redeployment_positions"."position_key" ~ '^[a-z0-9][a-z0-9_-]{0,63}$' and "daily_redeployment_positions"."symbol" ~ '^[A-Z]{1,6}(?:[.-][A-Z])?$' and "daily_redeployment_positions"."rank" >= 1),
	CONSTRAINT "daily_redeployment_positions_enums_check" CHECK ("daily_redeployment_positions"."action" in ('open', 'add', 'rebalance', 'roll', 'hold', 'trim') and "daily_redeployment_positions"."structure" in ('callDebitVertical', 'putDebitVertical', 'putCreditVertical', 'callCreditVertical', 'longCall', 'longPut') and "daily_redeployment_positions"."execution_mode" in ('manual_approval', 'auto_eligible_intraday') and "daily_redeployment_positions"."exit_rule" = 'owner_standing_rule_v1' and "daily_redeployment_positions"."operator_preference" in ('manual_pending', 'approved_proposal', 'auto_rebalance_eligible', 'skipped')),
	CONSTRAINT "daily_redeployment_positions_numbers_check" CHECK ("daily_redeployment_positions"."current_nlv_pct" >= 0 and "daily_redeployment_positions"."current_nlv_pct" <= 100 and "daily_redeployment_positions"."target_nlv_pct" >= 0 and "daily_redeployment_positions"."target_nlv_pct" <= 100 and "daily_redeployment_positions"."max_loss_nlv_pct" >= 0 and "daily_redeployment_positions"."max_loss_nlv_pct" <= 100 and "daily_redeployment_positions"."max_loss_usd" >= 0 and ("daily_redeployment_positions"."max_profit_usd" is null or "daily_redeployment_positions"."max_profit_usd" >= 0) and "daily_redeployment_positions"."spot_price" > 0 and "daily_redeployment_positions"."contracts" >= 0 and "daily_redeployment_positions"."dte" >= 0),
	CONSTRAINT "daily_redeployment_positions_json_check" CHECK (jsonb_typeof("daily_redeployment_positions"."legs_json") = 'array' and jsonb_array_length("daily_redeployment_positions"."legs_json") between 1 and 2 and jsonb_typeof("daily_redeployment_positions"."gates_json") = 'array' and jsonb_array_length("daily_redeployment_positions"."gates_json") = 5),
	CONSTRAINT "daily_redeployment_positions_text_check" CHECK (char_length("daily_redeployment_positions"."rationale") between 1 and 1000 and ("daily_redeployment_positions"."operator_note" is null or char_length("daily_redeployment_positions"."operator_note") <= 500)),
	CONSTRAINT "daily_redeployment_positions_pref_rules_check" CHECK (("daily_redeployment_positions"."operator_preference" <> 'auto_rebalance_eligible' or "daily_redeployment_positions"."execution_mode" = 'auto_eligible_intraday') and (("daily_redeployment_positions"."preference_updated_at" is null) = ("daily_redeployment_positions"."preference_updated_by" is null)))
);
--> statement-breakpoint
ALTER TABLE "daily_redeployment_positions" ADD CONSTRAINT "daily_redeployment_positions_plan_date_daily_redeployment_plans_plan_date_fk" FOREIGN KEY ("plan_date") REFERENCES "public"."daily_redeployment_plans"("plan_date") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "daily_redeployment_positions_date_rank_idx" ON "daily_redeployment_positions" USING btree ("plan_date","rank");--> statement-breakpoint
CREATE INDEX "daily_redeployment_positions_date_symbol_idx" ON "daily_redeployment_positions" USING btree ("plan_date","symbol");--> statement-breakpoint
-- App-role privileges: dailyRedeployment repository upserts daily plans and positions
-- (SELECT, INSERT, UPDATE, DELETE) for proposal and operator-preference storage only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "daily_redeployment_plans", "daily_redeployment_positions" TO "vertex_research";
  END IF;
END
$$;