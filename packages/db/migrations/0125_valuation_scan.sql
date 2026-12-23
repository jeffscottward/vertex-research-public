CREATE TABLE "valuation_scan_rows" (
	"as_of" date NOT NULL,
	"symbol" text NOT NULL,
	"cik" text,
	"name" text NOT NULL,
	"sector" text,
	"industry" text,
	"price" double precision,
	"market_cap" double precision,
	"revenue_ttm" double precision,
	"net_income_ttm" double precision,
	"ttm_through" date,
	"equity" double precision,
	"balance_date" date,
	"long_term_debt" double precision,
	"long_term_debt_reported" boolean,
	"price_to_sales" double precision,
	"long_term_debt_to_equity" double precision,
	"net_margin" double precision,
	"price_to_book" double precision,
	"list" text NOT NULL,
	CONSTRAINT "valuation_scan_rows_as_of_symbol_pk" PRIMARY KEY("as_of","symbol"),
	CONSTRAINT "valuation_scan_rows_fields_check" CHECK ("valuation_scan_rows"."list" in ('full', 'wide', 'outside', 'undecided') and char_length("valuation_scan_rows"."symbol") between 1 and 12 and char_length("valuation_scan_rows"."name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "valuation_scan_runs" (
	"as_of" date PRIMARY KEY NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"universe" integer NOT NULL,
	"stored" integer NOT NULL,
	"full_count" integer NOT NULL,
	"wide_count" integer NOT NULL,
	"outside_count" integer NOT NULL,
	"undecided_count" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "valuation_scan_runs_fields_check" CHECK (char_length("valuation_scan_runs"."source") between 1 and 300 and "valuation_scan_runs"."universe" >= 0 and "valuation_scan_runs"."stored" >= 0 and "valuation_scan_runs"."full_count" >= 0 and "valuation_scan_runs"."wide_count" >= 0 and "valuation_scan_runs"."outside_count" >= 0 and "valuation_scan_runs"."undecided_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "valuation_scan_rows" ADD CONSTRAINT "valuation_scan_rows_as_of_valuation_scan_runs_as_of_fk" FOREIGN KEY ("as_of") REFERENCES "public"."valuation_scan_runs"("as_of") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "valuation_scan_rows_as_of_list_idx" ON "valuation_scan_rows" USING btree ("as_of","list");--> statement-breakpoint
-- App-role privileges: the valuation_scan repository replaces a run (DELETE, INSERT), prunes old
-- runs (DELETE; rows cascade) and reads runs and rows (SELECT).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, DELETE ON TABLE "valuation_scan_runs", "valuation_scan_rows" TO "vertex_research";
  END IF;
END
$$;
