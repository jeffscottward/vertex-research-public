CREATE TABLE "openbb_ais_vessels" (
	"call_sign" text,
	"cog_degrees" double precision,
	"coverage_region" text NOT NULL,
	"destination" text,
	"draught_meters" double precision,
	"heading_degrees" integer,
	"imo" integer,
	"is_moving" boolean NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"mmsi" text PRIMARY KEY NOT NULL,
	"nav_status" integer,
	"observed_at" timestamp with time zone NOT NULL,
	"ship_category" text NOT NULL,
	"ship_type_code" integer,
	"sog_knots" double precision,
	"source" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"vessel_name" text,
	CONSTRAINT "openbb_ais_vessels_check" CHECK ("openbb_ais_vessels"."mmsi" ~ '^[0-9]{9}$' and ("openbb_ais_vessels"."vessel_name" is null or char_length(trim("openbb_ais_vessels"."vessel_name")) between 1 and 120) and ("openbb_ais_vessels"."imo" is null or "openbb_ais_vessels"."imo" >= 1) and ("openbb_ais_vessels"."call_sign" is null or char_length(trim("openbb_ais_vessels"."call_sign")) between 1 and 32) and ("openbb_ais_vessels"."ship_type_code" is null or "openbb_ais_vessels"."ship_type_code" between 0 and 255) and "openbb_ais_vessels"."ship_category" in ('cargo', 'tanker', 'passenger', 'fishing', 'tug', 'pleasure', 'high_speed', 'other') and ("openbb_ais_vessels"."latitude" is null or ("openbb_ais_vessels"."latitude" > '-Infinity'::float8 and "openbb_ais_vessels"."latitude" < 'Infinity'::float8)) and "openbb_ais_vessels"."latitude" between -90 and 90 and ("openbb_ais_vessels"."longitude" is null or ("openbb_ais_vessels"."longitude" > '-Infinity'::float8 and "openbb_ais_vessels"."longitude" < 'Infinity'::float8)) and "openbb_ais_vessels"."longitude" between -180 and 180 and ("openbb_ais_vessels"."sog_knots" is null or ("openbb_ais_vessels"."sog_knots" > '-Infinity'::float8 and "openbb_ais_vessels"."sog_knots" < 'Infinity'::float8)) and ("openbb_ais_vessels"."sog_knots" is null or "openbb_ais_vessels"."sog_knots" >= 0) and ("openbb_ais_vessels"."cog_degrees" is null or ("openbb_ais_vessels"."cog_degrees" > '-Infinity'::float8 and "openbb_ais_vessels"."cog_degrees" < 'Infinity'::float8)) and ("openbb_ais_vessels"."cog_degrees" is null or "openbb_ais_vessels"."cog_degrees" between 0 and 360) and ("openbb_ais_vessels"."heading_degrees" is null or "openbb_ais_vessels"."heading_degrees" between 0 and 359) and ("openbb_ais_vessels"."nav_status" is null or "openbb_ais_vessels"."nav_status" between 0 and 15) and ("openbb_ais_vessels"."draught_meters" is null or ("openbb_ais_vessels"."draught_meters" > '-Infinity'::float8 and "openbb_ais_vessels"."draught_meters" < 'Infinity'::float8)) and ("openbb_ais_vessels"."draught_meters" is null or "openbb_ais_vessels"."draught_meters" >= 0) and ("openbb_ais_vessels"."destination" is null or char_length(trim("openbb_ais_vessels"."destination")) between 1 and 120) and "openbb_ais_vessels"."coverage_region" in ('baltic_nordic') and "openbb_ais_vessels"."source" = 'digitraffic')
);
--> statement-breakpoint
CREATE TABLE "openbb_company_fundamentals" (
	"accession_number" text NOT NULL,
	"cik" text NOT NULL,
	"filed_on" date NOT NULL,
	"fiscal_period" text NOT NULL,
	"fiscal_year" integer NOT NULL,
	"form_type" text NOT NULL,
	"metric" text NOT NULL,
	"period_end" date NOT NULL,
	"source" text NOT NULL,
	"symbol" text NOT NULL,
	"unit" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"value" double precision NOT NULL,
	CONSTRAINT "openbb_company_fundamentals_symbol_period_end_form_type_metric_pk" PRIMARY KEY("symbol","period_end","form_type","metric"),
	CONSTRAINT "openbb_company_fundamentals_check" CHECK ("openbb_company_fundamentals"."symbol" ~ '^[A-Z0-9.^=-]{1,16}$' and "openbb_company_fundamentals"."cik" ~ '^[0-9]{1,10}$' and "openbb_company_fundamentals"."form_type" in ('10-K', '10-Q') and "openbb_company_fundamentals"."fiscal_period" in ('FY', 'Q1', 'Q2', 'Q3', 'Q4') and "openbb_company_fundamentals"."fiscal_year" between 1900 and 2200 and "openbb_company_fundamentals"."metric" in ('revenue', 'gross_profit', 'operating_income', 'net_income', 'eps_diluted', 'research_and_development', 'total_assets', 'total_liabilities', 'stockholders_equity', 'cash_and_equivalents', 'long_term_debt', 'shares_outstanding', 'operating_cash_flow', 'capex', 'free_cash_flow', 'dividends_paid') and ("openbb_company_fundamentals"."value" is null or ("openbb_company_fundamentals"."value" > '-Infinity'::float8 and "openbb_company_fundamentals"."value" < 'Infinity'::float8)) and "openbb_company_fundamentals"."unit" in ('USD', 'USD/shares', 'shares') and "openbb_company_fundamentals"."accession_number" ~ '^[0-9]{10}-[0-9]{2}-[0-9]{6}$' and "openbb_company_fundamentals"."source" = 'sec_edgar')
);
--> statement-breakpoint
CREATE TABLE "openbb_corporate_actions" (
	"action_type" text NOT NULL,
	"amount" double precision NOT NULL,
	"currency" text,
	"ex_date" date NOT NULL,
	"source" text NOT NULL,
	"split_denominator" double precision,
	"split_numerator" double precision,
	"symbol" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "openbb_corporate_actions_symbol_ex_date_action_type_pk" PRIMARY KEY("symbol","ex_date","action_type"),
	CONSTRAINT "openbb_corporate_actions_check" CHECK ("openbb_corporate_actions"."symbol" ~ '^[A-Z0-9.^=-]{1,16}$' and "openbb_corporate_actions"."action_type" in ('dividend', 'split') and ("openbb_corporate_actions"."amount" is null or ("openbb_corporate_actions"."amount" > '-Infinity'::float8 and "openbb_corporate_actions"."amount" < 'Infinity'::float8)) and "openbb_corporate_actions"."amount" > 0 and ("openbb_corporate_actions"."split_numerator" is null or ("openbb_corporate_actions"."split_numerator" > '-Infinity'::float8 and "openbb_corporate_actions"."split_numerator" < 'Infinity'::float8)) and ("openbb_corporate_actions"."split_denominator" is null or ("openbb_corporate_actions"."split_denominator" > '-Infinity'::float8 and "openbb_corporate_actions"."split_denominator" < 'Infinity'::float8)) and (("openbb_corporate_actions"."action_type" = 'dividend' and "openbb_corporate_actions"."split_numerator" is null and "openbb_corporate_actions"."split_denominator" is null) or ("openbb_corporate_actions"."action_type" = 'split' and "openbb_corporate_actions"."split_numerator" > 0 and "openbb_corporate_actions"."split_denominator" > 0)) and ("openbb_corporate_actions"."currency" is null or "openbb_corporate_actions"."currency" ~ '^[A-Z]{3}$') and "openbb_corporate_actions"."source" = 'yahoo')
);
--> statement-breakpoint
CREATE INDEX "openbb_ais_vessels_category_observed_idx" ON "openbb_ais_vessels" USING btree ("ship_category","observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "openbb_ais_vessels_observed_idx" ON "openbb_ais_vessels" USING btree ("observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "openbb_company_fundamentals_symbol_period_idx" ON "openbb_company_fundamentals" USING btree ("symbol","period_end" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "openbb_corporate_actions_symbol_date_idx" ON "openbb_corporate_actions" USING btree ("symbol","ex_date" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "openbb_corporate_actions_type_date_idx" ON "openbb_corporate_actions" USING btree ("action_type","ex_date" DESC NULLS LAST);--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "openbb_company_fundamentals", "openbb_corporate_actions", "openbb_ais_vessels" TO "vertex_research";
  END IF;
END
$$;
