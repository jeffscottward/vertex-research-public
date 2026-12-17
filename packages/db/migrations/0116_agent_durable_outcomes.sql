CREATE TABLE "agent_chat_spans" (
	"trace_id" text NOT NULL,
	"span_id" text NOT NULL,
	"span_order" integer NOT NULL,
	"parent_span_id" text,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"start_offset_ms" double precision NOT NULL,
	"duration_ms" double precision,
	"status" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "agent_chat_spans_pk" PRIMARY KEY("trace_id","span_id"),
	CONSTRAINT "agent_chat_spans_fields_check" CHECK (char_length(trim("agent_chat_spans"."span_id")) between 1 and 128 and "agent_chat_spans"."span_order" >= 0 and "agent_chat_spans"."span_order" < 200 and ("agent_chat_spans"."parent_span_id" is null or "agent_chat_spans"."parent_span_id" <> "agent_chat_spans"."span_id") and "agent_chat_spans"."kind" in ('prompt', 'model', 'step', 'tool') and char_length(trim("agent_chat_spans"."name")) between 1 and 96 and "agent_chat_spans"."status" in ('open', 'ok', 'error') and ("agent_chat_spans"."error_code" is null or char_length("agent_chat_spans"."error_code") <= 96)),
	CONSTRAINT "agent_chat_spans_counts_check" CHECK ("agent_chat_spans"."start_offset_ms" >= 0 and ("agent_chat_spans"."duration_ms" is null or "agent_chat_spans"."duration_ms" >= 0) and "agent_chat_spans"."input_tokens" >= 0 and "agent_chat_spans"."output_tokens" >= 0),
	CONSTRAINT "agent_chat_spans_attributes_check" CHECK (jsonb_typeof("agent_chat_spans"."attributes") = 'object' and octet_length("agent_chat_spans"."attributes"::text) <= 8192)
);
--> statement-breakpoint
CREATE TABLE "agent_chat_traces" (
	"trace_id" text PRIMARY KEY NOT NULL,
	"session_id" text,
	"parent_trace_id" text,
	"name" text NOT NULL,
	"request_id" text,
	"model" text,
	"prompt_version" text,
	"toolset_version" text,
	"variant" text,
	"started_at" timestamp (3) with time zone NOT NULL,
	"duration_ms" double precision,
	"status" text NOT NULL,
	"outcome_status" text DEFAULT 'pending' NOT NULL,
	"outcome_score" double precision,
	"outcome_reason" text,
	"outcome_updated_at" timestamp (3) with time zone,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"dropped_spans" integer DEFAULT 0 NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_chat_traces_id_name_check" CHECK (char_length(trim("agent_chat_traces"."trace_id")) between 1 and 128 and char_length(trim("agent_chat_traces"."name")) between 1 and 96),
	CONSTRAINT "agent_chat_traces_lineage_check" CHECK (("agent_chat_traces"."session_id" is null or char_length(trim("agent_chat_traces"."session_id")) between 1 and 96) and ("agent_chat_traces"."parent_trace_id" is null or (char_length(trim("agent_chat_traces"."parent_trace_id")) between 1 and 128 and "agent_chat_traces"."parent_trace_id" <> "agent_chat_traces"."trace_id"))),
	CONSTRAINT "agent_chat_traces_metadata_check" CHECK (("agent_chat_traces"."request_id" is null or char_length(trim("agent_chat_traces"."request_id")) between 1 and 96) and ("agent_chat_traces"."model" is null or char_length(trim("agent_chat_traces"."model")) between 1 and 96) and ("agent_chat_traces"."prompt_version" is null or char_length(trim("agent_chat_traces"."prompt_version")) between 1 and 96) and ("agent_chat_traces"."toolset_version" is null or char_length(trim("agent_chat_traces"."toolset_version")) between 1 and 96) and ("agent_chat_traces"."variant" is null or char_length(trim("agent_chat_traces"."variant")) between 1 and 96) and ("agent_chat_traces"."error_code" is null or char_length("agent_chat_traces"."error_code") <= 96)),
	CONSTRAINT "agent_chat_traces_status_check" CHECK ("agent_chat_traces"."status" in ('open', 'ok', 'error') and "agent_chat_traces"."outcome_status" in ('pending', 'scored', 'expired')),
	CONSTRAINT "agent_chat_traces_outcome_score_check" CHECK (("agent_chat_traces"."outcome_score" is null or ("agent_chat_traces"."outcome_score" >= 0 and "agent_chat_traces"."outcome_score" <= 1)) and (("agent_chat_traces"."outcome_status" = 'pending' and "agent_chat_traces"."outcome_score" is null) or ("agent_chat_traces"."outcome_status" in ('scored', 'expired') and "agent_chat_traces"."outcome_score" is not null)) and ("agent_chat_traces"."outcome_reason" is null or char_length("agent_chat_traces"."outcome_reason") <= 120)),
	CONSTRAINT "agent_chat_traces_counts_check" CHECK (("agent_chat_traces"."duration_ms" is null or "agent_chat_traces"."duration_ms" >= 0) and "agent_chat_traces"."input_tokens" >= 0 and "agent_chat_traces"."output_tokens" >= 0 and "agent_chat_traces"."dropped_spans" >= 0),
	CONSTRAINT "agent_chat_traces_attributes_check" CHECK (jsonb_typeof("agent_chat_traces"."attributes") = 'object' and octet_length("agent_chat_traces"."attributes"::text) <= 8192)
);
--> statement-breakpoint
CREATE TABLE "agent_concurrency_leases" (
	"lease_id" text PRIMARY KEY NOT NULL,
	"scope_key" text NOT NULL,
	"holder_id" text NOT NULL,
	"acquired_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "agent_concurrency_leases_fields_check" CHECK (char_length(trim("agent_concurrency_leases"."lease_id")) between 1 and 128 and char_length(trim("agent_concurrency_leases"."scope_key")) between 1 and 160 and char_length(trim("agent_concurrency_leases"."holder_id")) between 1 and 128 and "agent_concurrency_leases"."expires_at" > "agent_concurrency_leases"."acquired_at")
);
--> statement-breakpoint
CREATE TABLE "agent_eval_dataset_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"trace_id" text NOT NULL,
	"bucket" text NOT NULL,
	"curated_note" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_eval_dataset_entries_trace_id_unique" UNIQUE("trace_id"),
	CONSTRAINT "agent_eval_dataset_entries_check" CHECK (char_length(trim("agent_eval_dataset_entries"."id")) between 1 and 128 and "agent_eval_dataset_entries"."bucket" in ('golden', 'failure') and ("agent_eval_dataset_entries"."curated_note" is null or char_length("agent_eval_dataset_entries"."curated_note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "agent_outcome_watchers" (
	"watcher_id" text PRIMARY KEY NOT NULL,
	"trace_id" text NOT NULL,
	"event_type" text NOT NULL,
	"match_key_hash" text NOT NULL,
	"registered_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"decay_half_life_ms" double precision,
	"absent_score" double precision DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_at" timestamp (3) with time zone,
	"final_score" double precision,
	"reason" text,
	"outbox_event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_outcome_watchers_id_keys_check" CHECK (char_length(trim("agent_outcome_watchers"."watcher_id")) between 1 and 128 and char_length(trim("agent_outcome_watchers"."event_type")) between 1 and 96 and "agent_outcome_watchers"."match_key_hash" ~ '^[0-9a-f]{64}$' and char_length(trim("agent_outcome_watchers"."outbox_event_id")) >= 1),
	CONSTRAINT "agent_outcome_watchers_timing_check" CHECK ("agent_outcome_watchers"."expires_at" > "agent_outcome_watchers"."registered_at" and ("agent_outcome_watchers"."decay_half_life_ms" is null or "agent_outcome_watchers"."decay_half_life_ms" > 0) and "agent_outcome_watchers"."absent_score" >= 0 and "agent_outcome_watchers"."absent_score" <= 1),
	CONSTRAINT "agent_outcome_watchers_state_check" CHECK ("agent_outcome_watchers"."status" in ('open', 'resolved', 'expired') and ("agent_outcome_watchers"."final_score" is null or ("agent_outcome_watchers"."final_score" >= 0 and "agent_outcome_watchers"."final_score" <= 1)) and (("agent_outcome_watchers"."status" = 'open' and "agent_outcome_watchers"."resolved_at" is null and "agent_outcome_watchers"."final_score" is null) or ("agent_outcome_watchers"."status" in ('resolved', 'expired') and "agent_outcome_watchers"."resolved_at" is not null and "agent_outcome_watchers"."final_score" is not null)) and ("agent_outcome_watchers"."reason" is null or char_length("agent_outcome_watchers"."reason") <= 120))
);
--> statement-breakpoint
ALTER TABLE "agent_chat_spans" ADD CONSTRAINT "agent_chat_spans_trace_id_agent_chat_traces_trace_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."agent_chat_traces"("trace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_eval_dataset_entries" ADD CONSTRAINT "agent_eval_dataset_entries_trace_id_agent_chat_traces_trace_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."agent_chat_traces"("trace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_outcome_watchers" ADD CONSTRAINT "agent_outcome_watchers_trace_id_agent_chat_traces_trace_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."agent_chat_traces"("trace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_chat_spans_trace_order_idx" ON "agent_chat_spans" USING btree ("trace_id","span_order");--> statement-breakpoint
CREATE INDEX "agent_chat_traces_started_idx" ON "agent_chat_traces" USING btree ("started_at" DESC NULLS LAST,"trace_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_chat_traces_session_idx" ON "agent_chat_traces" USING btree ("session_id","started_at" DESC NULLS LAST) WHERE "agent_chat_traces"."session_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_chat_traces_parent_idx" ON "agent_chat_traces" USING btree ("parent_trace_id") WHERE "agent_chat_traces"."parent_trace_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_chat_traces_variant_outcome_idx" ON "agent_chat_traces" USING btree ("variant","outcome_status","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_concurrency_leases_scope_expires_idx" ON "agent_concurrency_leases" USING btree ("scope_key","expires_at");--> statement-breakpoint
CREATE INDEX "agent_concurrency_leases_expires_idx" ON "agent_concurrency_leases" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "agent_eval_dataset_bucket_updated_idx" ON "agent_eval_dataset_entries" USING btree ("bucket","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "agent_outcome_watchers_one_open_per_trace_idx" ON "agent_outcome_watchers" USING btree ("trace_id") WHERE "agent_outcome_watchers"."status" = 'open';--> statement-breakpoint
CREATE INDEX "agent_outcome_watchers_open_match_idx" ON "agent_outcome_watchers" USING btree ("event_type","match_key_hash","expires_at") WHERE "agent_outcome_watchers"."status" = 'open';--> statement-breakpoint
CREATE INDEX "agent_outcome_watchers_trace_idx" ON "agent_outcome_watchers" USING btree ("trace_id","registered_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_outcome_watchers_open_expires_idx" ON "agent_outcome_watchers" USING btree ("expires_at") WHERE "agent_outcome_watchers"."status" = 'open';
--> statement-breakpoint
-- App-role privileges: when an operator applies migrations as another role, the app role
-- "vertex_research" still gets the privileges the durable agent outcomes repository uses
-- (upsert/read/prune traces and spans, register/settle/prune deferred watchers, acquire/delete
-- concurrency leases, and sync/annotate curated eval dataset entries).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "agent_chat_traces", "agent_chat_spans", "agent_outcome_watchers", "agent_concurrency_leases", "agent_eval_dataset_entries" TO "vertex_research";
  END IF;
END
$$;