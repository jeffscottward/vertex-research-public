CREATE TABLE "finviz_page_snapshots" (
	"checked_at" timestamp with time zone NOT NULL,
	"fetched_at" timestamp with time zone,
	"page" text PRIMARY KEY NOT NULL,
	"payload" jsonb,
	"problem" text,
	"source" text,
	CONSTRAINT "finviz_page_snapshots_fields_check" CHECK (char_length("finviz_page_snapshots"."page") between 1 and 60 and ("finviz_page_snapshots"."problem" is null or "finviz_page_snapshots"."problem" in ('not_covered', 'unreadable')) and ("finviz_page_snapshots"."payload" is null) = ("finviz_page_snapshots"."fetched_at" is null) and ("finviz_page_snapshots"."payload" is null) = ("finviz_page_snapshots"."source" is null) and ("finviz_page_snapshots"."payload" is not null or "finviz_page_snapshots"."problem" is not null))
);
--> statement-breakpoint
-- App-role privileges: the Finviz repository reads, adds and updates rows of this table. A table-level
-- grant, because infra/quant-vps/web/web-db-role.sql stops on a column-level grant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "finviz_page_snapshots" TO "vertex_research";
  END IF;
END
$$;
