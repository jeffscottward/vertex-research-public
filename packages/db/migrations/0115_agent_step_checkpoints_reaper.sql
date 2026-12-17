CREATE TABLE "assistant_turn_checkpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"user_message_id" text NOT NULL,
	"reply_message_id" text,
	"idempotency_key" text,
	"resume_token" text NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"lease_epoch" integer DEFAULT 1 NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"model_calls" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"stop_reason" text,
	"request_hash" text NOT NULL,
	"state" jsonb NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "assistant_turn_checkpoints_status_check" CHECK ("assistant_turn_checkpoints"."status" in ('running', 'completed', 'failed', 'stopped') and "assistant_turn_checkpoints"."mode" in ('plan', 'act') and ("assistant_turn_checkpoints"."stop_reason" is null or "assistant_turn_checkpoints"."stop_reason" in ('completed', 'step_limit', 'budget', 'stopped'))),
	CONSTRAINT "assistant_turn_checkpoints_counts_check" CHECK ("assistant_turn_checkpoints"."lease_epoch" >= 1 and "assistant_turn_checkpoints"."step" >= 0 and "assistant_turn_checkpoints"."step" <= 64 and "assistant_turn_checkpoints"."model_calls" >= 0 and "assistant_turn_checkpoints"."input_tokens" >= 0 and "assistant_turn_checkpoints"."output_tokens" >= 0),
	CONSTRAINT "assistant_turn_checkpoints_state_check" CHECK (jsonb_typeof("assistant_turn_checkpoints"."state") = 'object' and octet_length("assistant_turn_checkpoints"."state"::text) <= 524288),
	CONSTRAINT "assistant_turn_checkpoints_finished_check" CHECK ((("assistant_turn_checkpoints"."status" = 'running') = ("assistant_turn_checkpoints"."finished_at" is null)) and ("assistant_turn_checkpoints"."status" <> 'running' or ("assistant_turn_checkpoints"."stop_reason" is null and "assistant_turn_checkpoints"."reply_message_id" is null)) and ("assistant_turn_checkpoints"."status" <> 'completed' or ("assistant_turn_checkpoints"."stop_reason" is not null and "assistant_turn_checkpoints"."reply_message_id" is not null)) and ("assistant_turn_checkpoints"."status" <> 'stopped' or ("assistant_turn_checkpoints"."stop_reason" = 'stopped' and "assistant_turn_checkpoints"."reply_message_id" is not null)))
);
--> statement-breakpoint
ALTER TABLE "agent_model_runs" ADD COLUMN "heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_model_runs" ADD COLUMN "reaped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assistant_turn_checkpoints" ADD CONSTRAINT "assistant_turn_checkpoints_thread_id_assistant_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."assistant_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_turn_checkpoints" ADD CONSTRAINT "assistant_turn_checkpoints_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_turn_checkpoints" ADD CONSTRAINT "assistant_turn_checkpoints_user_message_id_assistant_messages_id_fk" FOREIGN KEY ("user_message_id") REFERENCES "public"."assistant_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_turn_checkpoints" ADD CONSTRAINT "assistant_turn_checkpoints_reply_message_id_assistant_messages_id_fk" FOREIGN KEY ("reply_message_id") REFERENCES "public"."assistant_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_turn_checkpoints_resume_token_idx" ON "assistant_turn_checkpoints" USING btree ("resume_token");--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_turn_checkpoints_idempotency_idx" ON "assistant_turn_checkpoints" USING btree ("user_id","thread_id","idempotency_key") WHERE "assistant_turn_checkpoints"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "assistant_turn_checkpoints_thread_idx" ON "assistant_turn_checkpoints" USING btree ("thread_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "assistant_turn_checkpoints_active_idx" ON "assistant_turn_checkpoints" USING btree ("status","heartbeat_at") WHERE "assistant_turn_checkpoints"."status" = 'running';--> statement-breakpoint
CREATE INDEX "agent_model_runs_active_heartbeat_idx" ON "agent_model_runs" USING btree ("status","heartbeat_at","updated_at") WHERE "agent_model_runs"."status" in ('queued', 'running');--> statement-breakpoint
ALTER TABLE "agent_model_runs" ADD CONSTRAINT "agent_model_runs_reaped_check" CHECK ("agent_model_runs"."reaped_at" is null or ("agent_model_runs"."status" = 'failed' and "agent_model_runs"."finished_at" is not null));
--> statement-breakpoint
-- App-role privileges: when an operator applies migrations as another role, the app role
-- "vertex_research" still gets SELECT, INSERT, and UPDATE on assistant_turn_checkpoints.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "assistant_turn_checkpoints" TO "vertex_research";
  END IF;
END
$$;