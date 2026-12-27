CREATE TABLE "finviz_request_gate" (
	"day" date NOT NULL,
	"day_count" integer NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"paused_until" timestamp with time zone,
	"pause_reason" text,
	"source" text PRIMARY KEY NOT NULL,
	CONSTRAINT "finviz_request_gate_fields_check" CHECK (char_length("finviz_request_gate"."source") between 1 and 40 and "finviz_request_gate"."day_count" >= 0 and ("finviz_request_gate"."paused_until" is null or isfinite("finviz_request_gate"."paused_until")) and ("finviz_request_gate"."pause_reason" is null or char_length("finviz_request_gate"."pause_reason") between 1 and 200))
);
--> statement-breakpoint
CREATE TABLE "finviz_stock_snapshots" (
	"checked_at" timestamp with time zone NOT NULL,
	"fetched_at" timestamp with time zone,
	"payload" jsonb,
	"problem" text,
	"source" text,
	"ticker" text PRIMARY KEY NOT NULL,
	CONSTRAINT "finviz_stock_snapshots_fields_check" CHECK (char_length("finviz_stock_snapshots"."ticker") between 1 and 12 and ("finviz_stock_snapshots"."problem" is null or "finviz_stock_snapshots"."problem" in ('not_covered', 'unreadable')) and ("finviz_stock_snapshots"."payload" is null) = ("finviz_stock_snapshots"."fetched_at" is null) and ("finviz_stock_snapshots"."payload" is null) = ("finviz_stock_snapshots"."source" is null) and ("finviz_stock_snapshots"."payload" is not null or "finviz_stock_snapshots"."problem" is not null))
);
--> statement-breakpoint
-- App-role privileges: the Finviz repository reads, adds and updates rows of both tables. Table-level
-- grants, because infra/quant-vps/web/web-db-role.sql stops on a column-level grant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "finviz_request_gate" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE ON TABLE "finviz_stock_snapshots" TO "vertex_research";
  END IF;
END
$$;
