CREATE TABLE "sector_breadth_member_days" (
	"above" boolean NOT NULL,
	"basis" text NOT NULL,
	"close" double precision NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"sector" text NOT NULL,
	"session" date NOT NULL,
	"sma20" double precision NOT NULL,
	"symbol" text NOT NULL,
	CONSTRAINT "sector_breadth_member_days_symbol_session_pk" PRIMARY KEY("symbol","session"),
	CONSTRAINT "sector_breadth_member_days_check" CHECK ("sector_breadth_member_days"."symbol" ~ '^[A-Z][A-Z0-9-]{0,9}$' and "sector_breadth_member_days"."sector" in ('XLB', 'XLC', 'XLE', 'XLF', 'XLI', 'XLK', 'XLP', 'XLRE', 'XLU', 'XLV', 'XLY') and "sector_breadth_member_days"."basis" in ('adjclose', 'close') and "sector_breadth_member_days"."close" > 0 and "sector_breadth_member_days"."close" < 'Infinity'::double precision and "sector_breadth_member_days"."sma20" > 0 and "sector_breadth_member_days"."sma20" < 'Infinity'::double precision)
);
--> statement-breakpoint
CREATE TABLE "sector_breadth_members" (
	"active" boolean NOT NULL,
	"first_seen_on" date NOT NULL,
	"last_seen_on" date NOT NULL,
	"sector" text NOT NULL,
	"symbol" text PRIMARY KEY NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sector_breadth_members_check" CHECK ("sector_breadth_members"."symbol" ~ '^[A-Z][A-Z0-9-]{0,9}$' and "sector_breadth_members"."sector" in ('XLB', 'XLC', 'XLE', 'XLF', 'XLI', 'XLK', 'XLP', 'XLRE', 'XLU', 'XLV', 'XLY') and "sector_breadth_members"."first_seen_on" <= "sector_breadth_members"."last_seen_on")
);
--> statement-breakpoint
CREATE TABLE "sector_breadth_status" (
	"accepted_at" timestamp with time zone,
	"id" integer PRIMARY KEY NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_attempt_reason" text,
	"last_attempt_status" text,
	"last_collect_at" timestamp with time zone,
	"last_collect_status" text,
	"last_collect_summary" text,
	"launch_session" date,
	"member_count" integer,
	"revision_id" bigint,
	"sha256" text,
	CONSTRAINT "sector_breadth_status_check" CHECK ("sector_breadth_status"."id" = 1 and ("sector_breadth_status"."last_attempt_status" is null or "sector_breadth_status"."last_attempt_status" in ('accepted', 'rejected', 'failed')) and ("sector_breadth_status"."last_collect_status" is null or "sector_breadth_status"."last_collect_status" in ('complete', 'partial', 'throttled')) and ("sector_breadth_status"."sha256" is null or "sector_breadth_status"."sha256" ~ '^[0-9a-f]{64}$') and ("sector_breadth_status"."last_attempt_reason" is null or char_length("sector_breadth_status"."last_attempt_reason") <= 300) and ("sector_breadth_status"."last_collect_summary" is null or char_length("sector_breadth_status"."last_collect_summary") <= 300) and ("sector_breadth_status"."member_count" is null or "sector_breadth_status"."member_count" >= 0))
);
--> statement-breakpoint
CREATE INDEX "sector_breadth_member_days_session_idx" ON "sector_breadth_member_days" USING btree ("session","sector");--> statement-breakpoint
-- App-role privileges, as in 0039_app_role_grants: when an operator applies migrations as another
-- role, the app role "vertex_research" still gets the privileges the sector breadth repository uses.
-- No DELETE: the app never deletes breadth rows (a manual repair runs as the database owner).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "sector_breadth_members" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE ON TABLE "sector_breadth_member_days" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE ON TABLE "sector_breadth_status" TO "vertex_research";
  END IF;
END
$$;
