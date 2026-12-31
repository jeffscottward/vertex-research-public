CREATE TABLE "strategy_validation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"spec" jsonb NOT NULL,
	"report" jsonb,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "strategy_validation_runs_fields_check" CHECK (char_length("strategy_validation_runs"."id") between 1 and 128 and jsonb_typeof("strategy_validation_runs"."spec") = 'object' and ("strategy_validation_runs"."report" is null or jsonb_typeof("strategy_validation_runs"."report") = 'object') and ("strategy_validation_runs"."error" is null or char_length("strategy_validation_runs"."error") between 1 and 500) and "strategy_validation_runs"."attempts" >= 0 and char_length("strategy_validation_runs"."requested_by") between 1 and 200),
	CONSTRAINT "strategy_validation_runs_state_check" CHECK (("strategy_validation_runs"."status" = 'queued' and "strategy_validation_runs"."started_at" is null and "strategy_validation_runs"."finished_at" is null and "strategy_validation_runs"."report" is null and "strategy_validation_runs"."error" is null) or ("strategy_validation_runs"."status" = 'running' and "strategy_validation_runs"."started_at" is not null and "strategy_validation_runs"."finished_at" is null and "strategy_validation_runs"."report" is null and "strategy_validation_runs"."error" is null) or ("strategy_validation_runs"."status" = 'succeeded' and "strategy_validation_runs"."started_at" is not null and "strategy_validation_runs"."finished_at" is not null and "strategy_validation_runs"."report" is not null and "strategy_validation_runs"."error" is null) or ("strategy_validation_runs"."status" = 'failed' and "strategy_validation_runs"."started_at" is not null and "strategy_validation_runs"."finished_at" is not null and "strategy_validation_runs"."report" is null and "strategy_validation_runs"."error" is not null))
);
--> statement-breakpoint
CREATE INDEX "strategy_validation_runs_recent_idx" ON "strategy_validation_runs" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "strategy_validation_runs_queued_idx" ON "strategy_validation_runs" USING btree ("created_at") WHERE "strategy_validation_runs"."status" = 'queued';--> statement-breakpoint
-- App-role privileges: the repository adds, reads and updates validation runs. A table-level grant,
-- because infra/quant-vps/web/web-db-role.sql stops on a column-level grant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "strategy_validation_runs" TO "vertex_research";
  END IF;
END
$$;
