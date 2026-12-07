CREATE TABLE "flow_tape_second_bubbles" (
	"buy_contracts" integer[] NOT NULL,
	"contract" text NOT NULL,
	"covered" text NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"sell_contracts" integer[] NOT NULL,
	"symbol" text NOT NULL,
	"total_trades" integer NOT NULL,
	"trades" integer[] NOT NULL,
	"unknown_contracts" integer[] NOT NULL,
	"vwap_prices" double precision[] NOT NULL,
	CONSTRAINT "flow_tape_second_bubbles_symbol_minute_pk" PRIMARY KEY("symbol","minute"),
	CONSTRAINT "flow_tape_second_bubbles_check" CHECK ("flow_tape_second_bubbles"."symbol" in ('ES', 'NQ') and coalesce(array_ndims("flow_tape_second_bubbles"."trades"), 0) = 1 and coalesce(array_ndims("flow_tape_second_bubbles"."buy_contracts"), 0) = 1 and coalesce(array_ndims("flow_tape_second_bubbles"."sell_contracts"), 0) = 1 and coalesce(array_ndims("flow_tape_second_bubbles"."unknown_contracts"), 0) = 1 and coalesce(array_ndims("flow_tape_second_bubbles"."vwap_prices"), 0) = 1 and cardinality("flow_tape_second_bubbles"."trades") = 60 and cardinality("flow_tape_second_bubbles"."buy_contracts") = 60 and cardinality("flow_tape_second_bubbles"."sell_contracts") = 60 and cardinality("flow_tape_second_bubbles"."unknown_contracts") = 60 and cardinality("flow_tape_second_bubbles"."vwap_prices") = 60 and array_position("flow_tape_second_bubbles"."trades", NULL) is null and array_position("flow_tape_second_bubbles"."buy_contracts", NULL) is null and array_position("flow_tape_second_bubbles"."sell_contracts", NULL) is null and array_position("flow_tape_second_bubbles"."unknown_contracts", NULL) is null and array_position("flow_tape_second_bubbles"."vwap_prices", NULL) is null and 0 <= all("flow_tape_second_bubbles"."trades") and 0 <= all("flow_tape_second_bubbles"."buy_contracts") and 0 <= all("flow_tape_second_bubbles"."sell_contracts") and 0 <= all("flow_tape_second_bubbles"."unknown_contracts") and 0 <= all("flow_tape_second_bubbles"."vwap_prices") and 'Infinity'::double precision > all("flow_tape_second_bubbles"."vwap_prices") and "flow_tape_second_bubbles"."covered" ~ '^[01]{60}$' and "flow_tape_second_bubbles"."total_trades" >= 0 and length("flow_tape_second_bubbles"."contract") between 1 and 20)
);
--> statement-breakpoint
-- App-role privileges, as in 0091_flow_tape_seconds and 0094_flow_book_snapshots: when an operator
-- applies migrations as another role, the app role "vertex_research" still gets the privileges the
-- flow repository uses (flow.collect upserts per-second tape bubbles and prunes after 7 days;
-- flow.liquidityHeatmap reads them).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "flow_tape_second_bubbles" TO "vertex_research";
  END IF;
END
$$;
