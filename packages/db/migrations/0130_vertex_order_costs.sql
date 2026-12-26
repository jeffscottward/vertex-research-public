CREATE TABLE "vertex_order_fills" (
	"exec_id" text PRIMARY KEY NOT NULL,
	"executed_at" timestamp with time zone,
	"expiry" text NOT NULL,
	"mark_1d" double precision,
	"mark_1d_at" timestamp with time zone,
	"mark_30m" double precision,
	"mark_30m_at" timestamp with time zone,
	"order_ref" text NOT NULL,
	"price" double precision NOT NULL,
	"quantity" double precision NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"right" text NOT NULL,
	"side" text NOT NULL,
	"strike" double precision NOT NULL,
	"symbol" text NOT NULL,
	CONSTRAINT "vertex_order_fills_fields_check" CHECK (char_length("vertex_order_fills"."exec_id") between 1 and 80 and char_length("vertex_order_fills"."order_ref") between 1 and 80 and char_length("vertex_order_fills"."symbol") between 1 and 24 and "vertex_order_fills"."expiry" ~ '^[0-9]{8}$' and "vertex_order_fills"."right" in ('C', 'P') and "vertex_order_fills"."side" in ('BUY', 'SELL') and "vertex_order_fills"."strike" > 0 and "vertex_order_fills"."strike" < 'Infinity'::float8 and "vertex_order_fills"."quantity" > 0 and "vertex_order_fills"."quantity" < 'Infinity'::float8 and "vertex_order_fills"."price" >= 0 and "vertex_order_fills"."price" < 'Infinity'::float8),
	CONSTRAINT "vertex_order_fills_marks_check" CHECK (("vertex_order_fills"."mark_30m" is null) = ("vertex_order_fills"."mark_30m_at" is null) and ("vertex_order_fills"."mark_1d" is null) = ("vertex_order_fills"."mark_1d_at" is null) and ("vertex_order_fills"."mark_30m" is null or ("vertex_order_fills"."mark_30m" >= 0 and "vertex_order_fills"."mark_30m" < 'Infinity'::float8)) and ("vertex_order_fills"."mark_1d" is null or ("vertex_order_fills"."mark_1d" >= 0 and "vertex_order_fills"."mark_1d" < 'Infinity'::float8)))
);
--> statement-breakpoint
CREATE TABLE "vertex_order_quotes" (
	"legs_json" jsonb NOT NULL,
	"order_ref" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"symbol" text NOT NULL,
	CONSTRAINT "vertex_order_quotes_pk" PRIMARY KEY("order_ref","submitted_at"),
	CONSTRAINT "vertex_order_quotes_fields_check" CHECK (char_length("vertex_order_quotes"."order_ref") between 1 and 80 and char_length("vertex_order_quotes"."symbol") between 1 and 24 and jsonb_typeof("vertex_order_quotes"."legs_json") = 'array' and jsonb_array_length("vertex_order_quotes"."legs_json") between 1 and 6)
);
--> statement-breakpoint
CREATE INDEX "vertex_order_fills_executed_at_idx" ON "vertex_order_fills" USING btree ("executed_at");--> statement-breakpoint
CREATE INDEX "vertex_order_fills_recorded_at_idx" ON "vertex_order_fills" USING btree ("recorded_at");--> statement-breakpoint
CREATE INDEX "vertex_order_quotes_submitted_at_idx" ON "vertex_order_quotes" USING btree ("submitted_at");--> statement-breakpoint
-- App-role privileges: the order cost repository adds rows and reads them (SELECT, INSERT), and sets
-- a mark column of a stored fill once (UPDATE). Table-level grants, because
-- infra/quant-vps/web/web-db-role.sql stops on a column-level grant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT ON TABLE "vertex_order_quotes" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE ON TABLE "vertex_order_fills" TO "vertex_research";
  END IF;
END
$$;
