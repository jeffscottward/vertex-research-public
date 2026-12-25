CREATE TABLE "openbb_fomc_dot_plot" (
	"horizon" text NOT NULL,
	"median" double precision NOT NULL,
	"meeting_date" date NOT NULL,
	"range_high" double precision,
	"range_low" double precision,
	"source" text NOT NULL,
	"source_url" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"variable" text NOT NULL,
	CONSTRAINT "openbb_fomc_dot_plot_meeting_date_variable_horizon_pk" PRIMARY KEY("meeting_date","variable","horizon"),
	CONSTRAINT "openbb_fomc_dot_plot_check" CHECK ("openbb_fomc_dot_plot"."variable" in ('fed_funds_rate', 'real_gdp', 'unemployment_rate', 'pce_inflation', 'core_pce_inflation') and ("openbb_fomc_dot_plot"."horizon" ~ '^[0-9]{4}$' or "openbb_fomc_dot_plot"."horizon" = 'longer_run') and ("openbb_fomc_dot_plot"."median" is null or ("openbb_fomc_dot_plot"."median" > '-Infinity'::float8 and "openbb_fomc_dot_plot"."median" < 'Infinity'::float8)) and ("openbb_fomc_dot_plot"."range_low" is null or ("openbb_fomc_dot_plot"."range_low" > '-Infinity'::float8 and "openbb_fomc_dot_plot"."range_low" < 'Infinity'::float8)) and ("openbb_fomc_dot_plot"."range_high" is null or ("openbb_fomc_dot_plot"."range_high" > '-Infinity'::float8 and "openbb_fomc_dot_plot"."range_high" < 'Infinity'::float8)) and ("openbb_fomc_dot_plot"."range_low" is null or "openbb_fomc_dot_plot"."range_high" is null or "openbb_fomc_dot_plot"."range_low" <= "openbb_fomc_dot_plot"."range_high") and "openbb_fomc_dot_plot"."source_url" ~ '^https://' and ("openbb_fomc_dot_plot"."source_url" is null or char_length(trim("openbb_fomc_dot_plot"."source_url")) between 1 and 500) and "openbb_fomc_dot_plot"."source" = 'federal_reserve')
);
--> statement-breakpoint
CREATE TABLE "openbb_fomc_statements" (
	"body_sha256" text NOT NULL,
	"body_text" text NOT NULL,
	"meeting_date" date PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"source_url" text NOT NULL,
	"target_rate_high" double precision,
	"target_rate_low" double precision,
	"title" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"word_count" integer NOT NULL,
	CONSTRAINT "openbb_fomc_statements_check" CHECK (("openbb_fomc_statements"."title" is null or char_length(trim("openbb_fomc_statements"."title")) between 1 and 300) and "openbb_fomc_statements"."source_url" ~ '^https://' and ("openbb_fomc_statements"."source_url" is null or char_length(trim("openbb_fomc_statements"."source_url")) between 1 and 500) and char_length(trim("openbb_fomc_statements"."body_text")) between 1 and 32000 and "openbb_fomc_statements"."body_sha256" ~ '^[0-9a-f]{64}$' and "openbb_fomc_statements"."word_count" >= 1 and ("openbb_fomc_statements"."target_rate_low" is null or ("openbb_fomc_statements"."target_rate_low" > '-Infinity'::float8 and "openbb_fomc_statements"."target_rate_low" < 'Infinity'::float8)) and ("openbb_fomc_statements"."target_rate_high" is null or ("openbb_fomc_statements"."target_rate_high" > '-Infinity'::float8 and "openbb_fomc_statements"."target_rate_high" < 'Infinity'::float8)) and ("openbb_fomc_statements"."target_rate_low" is null) = ("openbb_fomc_statements"."target_rate_high" is null) and ("openbb_fomc_statements"."target_rate_low" is null or ("openbb_fomc_statements"."target_rate_low" >= 0 and "openbb_fomc_statements"."target_rate_high" >= "openbb_fomc_statements"."target_rate_low" and "openbb_fomc_statements"."target_rate_high" <= 30)) and "openbb_fomc_statements"."source" = 'federal_reserve')
);
--> statement-breakpoint
CREATE TABLE "openbb_sec_equity_catalysts" (
	"accession_number" text NOT NULL,
	"catalyst_kind" text NOT NULL,
	"cik" text NOT NULL,
	"company_name" text NOT NULL,
	"event_date" date,
	"filed_on" date NOT NULL,
	"form_type" text NOT NULL,
	"lockup_basis" text,
	"lockup_days" integer,
	"offering_amount_usd" double precision,
	"shares_offered" double precision,
	"source" text NOT NULL,
	"source_url" text NOT NULL,
	"summary" text,
	"symbol" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "openbb_sec_equity_catalysts_accession_number_catalyst_kind_pk" PRIMARY KEY("accession_number","catalyst_kind"),
	CONSTRAINT "openbb_sec_equity_catalysts_check" CHECK ("openbb_sec_equity_catalysts"."accession_number" ~ '^[0-9]{10}-[0-9]{2}-[0-9]{6}$' and "openbb_sec_equity_catalysts"."catalyst_kind" in ('ipo_lockup_expiry', 'shelf_registration', 'atm_offering', 'secondary_offering', 'resale_registration') and ("openbb_sec_equity_catalysts"."symbol" is null or "openbb_sec_equity_catalysts"."symbol" ~ '^[A-Z0-9.^=-]{1,16}$') and "openbb_sec_equity_catalysts"."cik" ~ '^[0-9]{1,10}$' and ("openbb_sec_equity_catalysts"."company_name" is null or char_length(trim("openbb_sec_equity_catalysts"."company_name")) between 1 and 240) and "openbb_sec_equity_catalysts"."form_type" in ('S-1', 'S-1/A', 'F-1', '424B4', 'S-3', 'S-3ASR', 'S-3/A', 'F-3', '424B5', 'EFFECT') and ("openbb_sec_equity_catalysts"."lockup_days" is null or "openbb_sec_equity_catalysts"."lockup_days" between 1 and 1825) and ("openbb_sec_equity_catalysts"."lockup_basis" is null or "openbb_sec_equity_catalysts"."lockup_basis" in ('explicit_prospectus', 'assumed_180d')) and ("openbb_sec_equity_catalysts"."lockup_days" is null) = ("openbb_sec_equity_catalysts"."lockup_basis" is null) and ("openbb_sec_equity_catalysts"."offering_amount_usd" is null or ("openbb_sec_equity_catalysts"."offering_amount_usd" > '-Infinity'::float8 and "openbb_sec_equity_catalysts"."offering_amount_usd" < 'Infinity'::float8)) and ("openbb_sec_equity_catalysts"."offering_amount_usd" is null or "openbb_sec_equity_catalysts"."offering_amount_usd" > 0) and ("openbb_sec_equity_catalysts"."shares_offered" is null or ("openbb_sec_equity_catalysts"."shares_offered" > '-Infinity'::float8 and "openbb_sec_equity_catalysts"."shares_offered" < 'Infinity'::float8)) and ("openbb_sec_equity_catalysts"."shares_offered" is null or "openbb_sec_equity_catalysts"."shares_offered" > 0) and ("openbb_sec_equity_catalysts"."summary" is null or char_length(trim("openbb_sec_equity_catalysts"."summary")) between 1 and 500) and "openbb_sec_equity_catalysts"."source_url" ~ '^https://' and ("openbb_sec_equity_catalysts"."source_url" is null or char_length(trim("openbb_sec_equity_catalysts"."source_url")) between 1 and 500) and "openbb_sec_equity_catalysts"."source" = 'sec_edgar')
);
--> statement-breakpoint
CREATE TABLE "openbb_sec_forensic_sections" (
	"accession_number" text NOT NULL,
	"auditor_change_hits" integer NOT NULL,
	"cik" text NOT NULL,
	"excerpt" text NOT NULL,
	"filed_on" date NOT NULL,
	"form_type" text NOT NULL,
	"going_concern_hits" integer NOT NULL,
	"liquidity_stress_hits" integer NOT NULL,
	"material_weakness_hits" integer NOT NULL,
	"off_balance_sheet_hits" integer NOT NULL,
	"related_party_hits" integer NOT NULL,
	"report_date" date,
	"restatement_hits" integer NOT NULL,
	"sec_inquiry_hits" integer NOT NULL,
	"section_key" text NOT NULL,
	"section_sha256" text NOT NULL,
	"source" text NOT NULL,
	"source_url" text NOT NULL,
	"symbol" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"word_count" integer NOT NULL,
	CONSTRAINT "openbb_sec_forensic_sections_symbol_accession_number_section_key_pk" PRIMARY KEY("symbol","accession_number","section_key"),
	CONSTRAINT "openbb_sec_forensic_sections_check" CHECK ("openbb_sec_forensic_sections"."symbol" ~ '^[A-Z0-9.^=-]{1,16}$' and "openbb_sec_forensic_sections"."cik" ~ '^[0-9]{1,10}$' and "openbb_sec_forensic_sections"."accession_number" ~ '^[0-9]{10}-[0-9]{2}-[0-9]{6}$' and "openbb_sec_forensic_sections"."form_type" in ('10-K', '10-Q') and "openbb_sec_forensic_sections"."section_key" in ('risk_factors', 'mda', 'auditor_controls') and "openbb_sec_forensic_sections"."word_count" >= 0 and "openbb_sec_forensic_sections"."section_sha256" ~ '^[0-9a-f]{64}$' and char_length("openbb_sec_forensic_sections"."excerpt") <= 8000 and "openbb_sec_forensic_sections"."going_concern_hits" >= 0 and "openbb_sec_forensic_sections"."material_weakness_hits" >= 0 and "openbb_sec_forensic_sections"."restatement_hits" >= 0 and "openbb_sec_forensic_sections"."auditor_change_hits" >= 0 and "openbb_sec_forensic_sections"."sec_inquiry_hits" >= 0 and "openbb_sec_forensic_sections"."liquidity_stress_hits" >= 0 and "openbb_sec_forensic_sections"."related_party_hits" >= 0 and "openbb_sec_forensic_sections"."off_balance_sheet_hits" >= 0 and "openbb_sec_forensic_sections"."source_url" ~ '^https://' and ("openbb_sec_forensic_sections"."source_url" is null or char_length(trim("openbb_sec_forensic_sections"."source_url")) between 1 and 500) and "openbb_sec_forensic_sections"."source" = 'sec_edgar')
);
--> statement-breakpoint
CREATE INDEX "openbb_fomc_dot_plot_variable_meeting_idx" ON "openbb_fomc_dot_plot" USING btree ("variable","meeting_date" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "openbb_sec_equity_catalysts_event_date_idx" ON "openbb_sec_equity_catalysts" USING btree ("event_date");--> statement-breakpoint
CREATE INDEX "openbb_sec_equity_catalysts_symbol_filed_idx" ON "openbb_sec_equity_catalysts" USING btree ("symbol","filed_on" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "openbb_sec_equity_catalysts_kind_event_idx" ON "openbb_sec_equity_catalysts" USING btree ("catalyst_kind","event_date");--> statement-breakpoint
CREATE INDEX "openbb_sec_forensic_symbol_filed_idx" ON "openbb_sec_forensic_sections" USING btree ("symbol","filed_on" DESC NULLS LAST,"section_key");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "openbb_fomc_statements", "openbb_fomc_dot_plot", "openbb_sec_forensic_sections", "openbb_sec_equity_catalysts" TO "vertex_research";
  END IF;
END
$$;
