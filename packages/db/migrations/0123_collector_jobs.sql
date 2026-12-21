CREATE TABLE "collector_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"collector" text NOT NULL,
	"status" text NOT NULL,
	"trigger" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb,
	"error" text,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"requested_by" text,
	"pruned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collector_jobs_enums_check" CHECK ("collector_jobs"."collector" in ('sector_rotation', 'sector_breadth', 'flow') and "collector_jobs"."status" in ('queued', 'running', 'succeeded', 'failed') and "collector_jobs"."trigger" in ('scheduled', 'operator', 'api')),
	CONSTRAINT "collector_jobs_fields_check" CHECK (char_length("collector_jobs"."id") between 1 and 128 and jsonb_typeof("collector_jobs"."payload") = 'object' and octet_length("collector_jobs"."payload"::text) <= 4096 and ("collector_jobs"."result" is null or (jsonb_typeof("collector_jobs"."result") = 'object' and octet_length("collector_jobs"."result"::text) <= 16384)) and ("collector_jobs"."error" is null or char_length("collector_jobs"."error") between 1 and 500) and ("collector_jobs"."lease_owner" is null or char_length("collector_jobs"."lease_owner") between 1 and 128) and ("collector_jobs"."requested_by" is null or char_length("collector_jobs"."requested_by") between 1 and 200)),
	CONSTRAINT "collector_jobs_state_check" CHECK (("collector_jobs"."status" = 'queued' and "collector_jobs"."started_at" is null and "collector_jobs"."finished_at" is null and "collector_jobs"."lease_owner" is null and "collector_jobs"."lease_expires_at" is null and "collector_jobs"."result" is null and "collector_jobs"."error" is null) or ("collector_jobs"."status" = 'running' and "collector_jobs"."started_at" is not null and "collector_jobs"."finished_at" is null and "collector_jobs"."lease_owner" is not null and "collector_jobs"."lease_expires_at" is not null and "collector_jobs"."lease_expires_at" > "collector_jobs"."started_at" and "collector_jobs"."result" is null and "collector_jobs"."error" is null) or ("collector_jobs"."status" = 'succeeded' and "collector_jobs"."started_at" is not null and "collector_jobs"."finished_at" is not null and "collector_jobs"."lease_owner" is null and "collector_jobs"."lease_expires_at" is null and "collector_jobs"."error" is null) or ("collector_jobs"."status" = 'failed' and "collector_jobs"."finished_at" is not null and "collector_jobs"."lease_owner" is null and "collector_jobs"."lease_expires_at" is null and "collector_jobs"."error" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "collector_jobs_one_running_idx" ON "collector_jobs" USING btree ("collector") WHERE "collector_jobs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "collector_jobs_queued_idx" ON "collector_jobs" USING btree ("collector","created_at") WHERE "collector_jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "collector_jobs_recent_idx" ON "collector_jobs" USING btree ("collector","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "collector_jobs_pruned_idx" ON "collector_jobs" USING btree ("collector","pruned_at" DESC NULLS LAST) WHERE "collector_jobs"."pruned_at" is not null;--> statement-breakpoint
-- App-role privileges: collector_jobs repository enqueues, claims, renews, completes, fails,
-- and prunes background collector jobs (SELECT, INSERT, UPDATE, DELETE).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "collector_jobs" TO "vertex_research";
  END IF;
END
$$;