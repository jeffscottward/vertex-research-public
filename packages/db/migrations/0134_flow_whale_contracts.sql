CREATE TABLE "flow_whale_contracts" (
	"attempts" integer NOT NULL,
	"bearish_premium" double precision NOT NULL,
	"bullish_premium" double precision NOT NULL,
	"check_day" date NOT NULL,
	"expiry" date NOT NULL,
	"found_at" timestamp with time zone NOT NULL,
	"graded_at" timestamp with time zone,
	"history_next_open_interest" double precision,
	"history_open_interest" double precision,
	"last_attempt_at" timestamp with time zone,
	"last_message" text,
	"next_open_interest" double precision,
	"next_source" text,
	"open_interest" double precision NOT NULL,
	"other_premium" double precision NOT NULL,
	"right" text NOT NULL,
	"rules_version" text NOT NULL,
	"state" text NOT NULL,
	"strike" double precision NOT NULL,
	"sweep_premium" double precision NOT NULL,
	"sweeps" integer NOT NULL,
	"sweep_size" double precision NOT NULL,
	"ticker" text NOT NULL,
	"trade_day" date NOT NULL,
	CONSTRAINT "flow_whale_contracts_pk" PRIMARY KEY("ticker","trade_day","expiry","strike","right"),
	CONSTRAINT "flow_whale_contracts_check" CHECK ("flow_whale_contracts"."ticker" in ('SPY', 'SPX', 'QQQ', 'NDX', 'IWM', 'NVDA') and "flow_whale_contracts"."right" in ('call', 'put') and "flow_whale_contracts"."strike" > 0 and "flow_whale_contracts"."sweeps" > 0 and "flow_whale_contracts"."sweep_premium" > 0 and "flow_whale_contracts"."open_interest" > 0 and "flow_whale_contracts"."sweep_size" > "flow_whale_contracts"."open_interest" and "flow_whale_contracts"."bullish_premium" >= 0 and "flow_whale_contracts"."bearish_premium" >= 0 and "flow_whale_contracts"."other_premium" >= 0 and "flow_whale_contracts"."check_day" > "flow_whale_contracts"."trade_day" and "flow_whale_contracts"."expiry" > "flow_whale_contracts"."check_day" and "flow_whale_contracts"."attempts" >= 0 and length("flow_whale_contracts"."rules_version") between 1 and 40 and length(coalesce("flow_whale_contracts"."last_message", '')) <= 300 and coalesce("flow_whale_contracts"."history_open_interest", 0) >= 0 and coalesce("flow_whale_contracts"."history_next_open_interest", 0) >= 0),
	CONSTRAINT "flow_whale_contracts_state_check" CHECK ("flow_whale_contracts"."state" in ('waiting', 'still_open', 'partly_open', 'gone', 'no_data') and ("flow_whale_contracts"."state" = 'waiting') = ("flow_whale_contracts"."graded_at" is null) and ("flow_whale_contracts"."state" in ('still_open', 'partly_open', 'gone')) = ("flow_whale_contracts"."next_open_interest" is not null) and ("flow_whale_contracts"."next_open_interest" is null) = ("flow_whale_contracts"."next_source" is null) and coalesce("flow_whale_contracts"."next_open_interest", 1) > 0 and coalesce("flow_whale_contracts"."next_source", 'prints') in ('prints', 'history'))
);
--> statement-breakpoint
ALTER TABLE "flow_samples" DROP CONSTRAINT "flow_samples_check";--> statement-breakpoint
CREATE INDEX "flow_whale_contracts_waiting_idx" ON "flow_whale_contracts" USING btree ("check_day") WHERE "flow_whale_contracts"."state" = 'waiting';--> statement-breakpoint
ALTER TABLE "flow_samples" ADD CONSTRAINT "flow_samples_check" CHECK (("flow_samples"."symbol" in ('SPY', 'ES', 'QQQ', 'NQ') or ("flow_samples"."symbol" in ('IWM', 'NVDA') and "flow_samples"."source" = 'options')) and "flow_samples"."source" in ('ticks', 'depth', 'options', 'gex', 'net_drift', 'market_premium', 'whale_oi') and "flow_samples"."status" in ('ok', 'empty', 'unavailable', 'skipped') and "flow_samples"."items" >= 0 and length(coalesce("flow_samples"."message", '')) <= 300);--> statement-breakpoint
-- App-role privileges, as in 0052_flow_pipeline: when an operator applies migrations as another role,
-- the app role "vertex_research" still gets the privileges the flow repository uses (flow.collect
-- adds whale contracts and grades them; flow.optionWhales reads them). Rows are never deleted.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "flow_whale_contracts" TO "vertex_research";
  END IF;
END
$$;
