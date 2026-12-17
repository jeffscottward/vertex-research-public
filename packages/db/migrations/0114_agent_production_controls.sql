CREATE TABLE "agent_alert_events" (
	"acknowledged_at" timestamp with time zone,
	"delivery_status" text NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fired_window_bucket" integer NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"metric" text NOT NULL,
	"observed_value" double precision NOT NULL,
	"rule_id" text,
	"rule_name" text NOT NULL,
	"sample_count" integer NOT NULL,
	"summary" text NOT NULL,
	"target_framework" text,
	"threshold" double precision NOT NULL,
	"window_minutes" integer NOT NULL,
	CONSTRAINT "agent_alert_events_check" CHECK ("agent_alert_events"."id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and char_length(trim("agent_alert_events"."rule_name")) between 1 and 120 and ("agent_alert_events"."target_framework" is null or "agent_alert_events"."target_framework" ~ '^[a-z][a-z0-9_-]{0,39}$') and "agent_alert_events"."metric" in ('error_rate', 'p95_latency_ms', 'outcome_score') and "agent_alert_events"."delivery_status" in ('pending', 'sent', 'not-configured', 'failed', 'skipped') and "agent_alert_events"."sample_count" >= 1 and "agent_alert_events"."window_minutes" between 5 and 10080 and "agent_alert_events"."fired_window_bucket" >= 0 and "agent_alert_events"."observed_value" <> 'NaN'::double precision and "agent_alert_events"."threshold" <> 'NaN'::double precision and char_length(trim("agent_alert_events"."summary")) between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "agent_alert_rules" (
	"comparator" text NOT NULL,
	"cooldown_minutes" integer DEFAULT 60 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"last_evaluated_at" timestamp with time zone,
	"last_triggered_at" timestamp with time zone,
	"metric" text NOT NULL,
	"min_samples" integer DEFAULT 5 NOT NULL,
	"name" text NOT NULL,
	"notify_phone" boolean DEFAULT true NOT NULL,
	"purpose" text DEFAULT 'live' NOT NULL,
	"target_framework" text,
	"threshold" double precision NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"window_minutes" integer DEFAULT 60 NOT NULL,
	CONSTRAINT "agent_alert_rules_text_check" CHECK ("agent_alert_rules"."id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and char_length(trim("agent_alert_rules"."name")) between 1 and 120 and ("agent_alert_rules"."target_framework" is null or "agent_alert_rules"."target_framework" ~ '^[a-z][a-z0-9_-]{0,39}$')),
	CONSTRAINT "agent_alert_rules_enum_threshold_check" CHECK ("agent_alert_rules"."purpose" in ('live', 'backtest', 'benchmark', 'imported', 'all') and "agent_alert_rules"."threshold" <> 'NaN'::double precision and "agent_alert_rules"."threshold" <> 'Infinity'::double precision and "agent_alert_rules"."threshold" <> '-Infinity'::double precision and (("agent_alert_rules"."metric" = 'error_rate' and "agent_alert_rules"."comparator" = 'gte' and "agent_alert_rules"."threshold" > 0 and "agent_alert_rules"."threshold" <= 1) or ("agent_alert_rules"."metric" = 'p95_latency_ms' and "agent_alert_rules"."comparator" = 'gte' and "agent_alert_rules"."threshold" > 0 and "agent_alert_rules"."threshold" <= 3600000) or ("agent_alert_rules"."metric" = 'outcome_score' and "agent_alert_rules"."comparator" = 'lte' and "agent_alert_rules"."threshold" >= 0 and "agent_alert_rules"."threshold" < 1))),
	CONSTRAINT "agent_alert_rules_bounds_check" CHECK ("agent_alert_rules"."window_minutes" between 5 and 10080 and "agent_alert_rules"."min_samples" between 1 and 1000 and "agent_alert_rules"."cooldown_minutes" between 1 and 1440)
);
--> statement-breakpoint
CREATE TABLE "agent_memory_entries" (
	"confidence" double precision DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"entry_key" text NOT NULL,
	"expires_at" timestamp with time zone,
	"id" text PRIMARY KEY NOT NULL,
	"namespace" text NOT NULL,
	"scope_key" text NOT NULL,
	"source_run_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"summary" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_memory_entries_check" CHECK ("agent_memory_entries"."id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and "agent_memory_entries"."namespace" ~ '^[a-z0-9][a-z0-9._-]{0,63}$' and "agent_memory_entries"."scope_key" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$' and "agent_memory_entries"."entry_key" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and char_length(trim("agent_memory_entries"."summary")) between 1 and 2000 and ("agent_memory_entries"."source_run_id" is null or "agent_memory_entries"."source_run_id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') and "agent_memory_entries"."confidence" <> 'NaN'::double precision and "agent_memory_entries"."confidence" >= 0 and "agent_memory_entries"."confidence" <= 1 and "agent_memory_entries"."status" in ('active', 'archived') and char_length(trim("agent_memory_entries"."created_by")) between 1 and 128 and jsonb_typeof("agent_memory_entries"."tags") = 'array' and jsonb_array_length("agent_memory_entries"."tags") <= 12 and not jsonb_path_exists("agent_memory_entries"."tags", '$[*] ? (@.type() != "string")') and octet_length("agent_memory_entries"."tags"::text) <= 1024)
);
--> statement-breakpoint
CREATE TABLE "agent_rollout_experiments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"experiment_key" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"notes" text,
	"opt_in_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"target_framework" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"variants" jsonb NOT NULL,
	CONSTRAINT "agent_rollout_experiments_text_check" CHECK ("agent_rollout_experiments"."id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and "agent_rollout_experiments"."experiment_key" ~ '^[a-z0-9][a-z0-9._-]{0,63}$' and char_length(trim("agent_rollout_experiments"."name")) between 1 and 120 and "agent_rollout_experiments"."target_framework" ~ '^[a-z][a-z0-9_-]{0,39}$' and "agent_rollout_experiments"."status" in ('draft', 'active', 'paused', 'archived') and ("agent_rollout_experiments"."notes" is null or char_length("agent_rollout_experiments"."notes") <= 1000)),
	CONSTRAINT "agent_rollout_experiments_json_check" CHECK (jsonb_typeof("agent_rollout_experiments"."variants") = 'array' and jsonb_array_length("agent_rollout_experiments"."variants") between 1 and 10 and octet_length("agent_rollout_experiments"."variants"::text) <= 8192 and jsonb_typeof("agent_rollout_experiments"."opt_in_overrides") = 'object' and octet_length("agent_rollout_experiments"."opt_in_overrides"::text) <= 8192)
);
--> statement-breakpoint
CREATE TABLE "agent_steering_directives" (
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	"child_run_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"id" text PRIMARY KEY NOT NULL,
	"instruction" text NOT NULL,
	"issued_by" text NOT NULL,
	"kind" text NOT NULL,
	"parent_run_id" text NOT NULL,
	"seq" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "agent_steering_directives_check" CHECK ("agent_steering_directives"."id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and "agent_steering_directives"."parent_run_id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and "agent_steering_directives"."child_run_id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and "agent_steering_directives"."seq" >= 1 and "agent_steering_directives"."kind" in ('focus', 'constrain', 'reprioritize', 'pause', 'cancel') and "agent_steering_directives"."status" in ('pending', 'acknowledged', 'superseded') and char_length(trim("agent_steering_directives"."instruction")) between 1 and 1000 and char_length(trim("agent_steering_directives"."issued_by")) between 1 and 128 and (("agent_steering_directives"."status" = 'acknowledged' and "agent_steering_directives"."acknowledged_at" is not null and "agent_steering_directives"."acknowledged_by" is not null and char_length(trim("agent_steering_directives"."acknowledged_by")) between 1 and 128) or ("agent_steering_directives"."status" <> 'acknowledged' and "agent_steering_directives"."acknowledged_at" is null and "agent_steering_directives"."acknowledged_by" is null)))
);
--> statement-breakpoint
ALTER TABLE "agent_alert_events" ADD CONSTRAINT "agent_alert_events_rule_id_agent_alert_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."agent_alert_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_alert_events_rule_bucket_idx" ON "agent_alert_events" USING btree ("rule_id","fired_window_bucket") WHERE "agent_alert_events"."rule_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_alert_events_fired_idx" ON "agent_alert_events" USING btree ("fired_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_alert_rules_enabled_idx" ON "agent_alert_rules" USING btree ("enabled","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "agent_memory_entries_key_idx" ON "agent_memory_entries" USING btree ("namespace","scope_key","entry_key");--> statement-breakpoint
CREATE INDEX "agent_memory_entries_ns_status_idx" ON "agent_memory_entries" USING btree ("namespace","status","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_memory_entries_tags_idx" ON "agent_memory_entries" USING gin ("tags");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_rollout_experiments_key_idx" ON "agent_rollout_experiments" USING btree ("experiment_key");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_rollout_active_framework_idx" ON "agent_rollout_experiments" USING btree ("target_framework") WHERE "agent_rollout_experiments"."status" = 'active';--> statement-breakpoint
CREATE INDEX "agent_rollout_experiments_framework_status_idx" ON "agent_rollout_experiments" USING btree ("target_framework","status");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_steering_parent_seq_idx" ON "agent_steering_directives" USING btree ("parent_run_id","seq");--> statement-breakpoint
CREATE INDEX "agent_steering_poll_idx" ON "agent_steering_directives" USING btree ("parent_run_id","child_run_id","status","seq");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "agent_alert_rules" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE ON TABLE "agent_alert_events" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "agent_rollout_experiments" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE ON TABLE "agent_steering_directives" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "agent_memory_entries" TO "vertex_research";
  END IF;
END $$;