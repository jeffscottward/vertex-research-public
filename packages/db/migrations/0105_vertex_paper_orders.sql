CREATE TABLE "vertex_paper_accounts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"account_mode" text DEFAULT 'paper' NOT NULL,
	"starting_cash" double precision DEFAULT 100000 NOT NULL,
	"cash" double precision DEFAULT 100000 NOT NULL,
	"reserved_collateral" double precision DEFAULT 0 NOT NULL,
	"reset_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vertex_paper_accounts_mode_check" CHECK ("vertex_paper_accounts"."account_mode" = 'paper'),
	CONSTRAINT "vertex_paper_accounts_bounds_check" CHECK ("vertex_paper_accounts"."starting_cash" >= 1000 and "vertex_paper_accounts"."starting_cash" <= 10000000 and "vertex_paper_accounts"."reserved_collateral" >= 0 and "vertex_paper_accounts"."reset_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "vertex_paper_fills" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"order_id" text NOT NULL,
	"account_mode" text DEFAULT 'paper' NOT NULL,
	"symbol" text NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"quantity" integer NOT NULL,
	"fill_price" double precision NOT NULL,
	"net_cash_delta" double precision NOT NULL,
	"realized_pnl" double precision,
	"filled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vertex_paper_fills_mode_check" CHECK ("vertex_paper_fills"."account_mode" = 'paper'),
	CONSTRAINT "vertex_paper_fills_fields_check" CHECK ("vertex_paper_fills"."kind" in ('single', 'combo') and "vertex_paper_fills"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "vertex_paper_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_mode" text DEFAULT 'paper' NOT NULL,
	"order_ref" text NOT NULL,
	"kind" text NOT NULL,
	"symbol" text NOT NULL,
	"structure" text NOT NULL,
	"side" text NOT NULL,
	"quantity" integer NOT NULL,
	"limit_price" double precision NOT NULL,
	"legs_json" jsonb NOT NULL,
	"status" text NOT NULL,
	"fill_price" double precision,
	"max_loss" double precision,
	"collateral_delta" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vertex_paper_orders_order_ref_unique" UNIQUE("order_ref"),
	CONSTRAINT "vertex_paper_orders_mode_check" CHECK ("vertex_paper_orders"."account_mode" = 'paper'),
	CONSTRAINT "vertex_paper_orders_fields_check" CHECK ("vertex_paper_orders"."kind" in ('single', 'combo') and "vertex_paper_orders"."side" in ('BUY', 'SELL', 'COMBO') and "vertex_paper_orders"."status" in ('working', 'filled', 'cancelled') and "vertex_paper_orders"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "vertex_paper_positions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_mode" text DEFAULT 'paper' NOT NULL,
	"symbol" text NOT NULL,
	"expiry" text NOT NULL,
	"strike" double precision NOT NULL,
	"right" text NOT NULL,
	"quantity" integer NOT NULL,
	"avg_price" double precision NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vertex_paper_positions_mode_check" CHECK ("vertex_paper_positions"."account_mode" = 'paper'),
	CONSTRAINT "vertex_paper_positions_fields_check" CHECK ("vertex_paper_positions"."right" in ('C', 'P') and "vertex_paper_positions"."strike" > 0 and "vertex_paper_positions"."quantity" <> 0 and "vertex_paper_positions"."avg_price" > 0)
);
--> statement-breakpoint
ALTER TABLE "vertex_paper_fills" ADD CONSTRAINT "vertex_paper_fills_user_id_vertex_paper_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."vertex_paper_accounts"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vertex_paper_fills" ADD CONSTRAINT "vertex_paper_fills_order_id_vertex_paper_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."vertex_paper_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vertex_paper_orders" ADD CONSTRAINT "vertex_paper_orders_user_id_vertex_paper_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."vertex_paper_accounts"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vertex_paper_positions" ADD CONSTRAINT "vertex_paper_positions_user_id_vertex_paper_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."vertex_paper_accounts"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vertex_paper_fills_user_filled_idx" ON "vertex_paper_fills" USING btree ("user_id","filled_at");--> statement-breakpoint
CREATE INDEX "vertex_paper_orders_user_created_idx" ON "vertex_paper_orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vertex_paper_positions_contract_uidx" ON "vertex_paper_positions" USING btree ("user_id","symbol","expiry","strike","right");
--> statement-breakpoint
-- App-role privileges: when an operator applies migrations as another role, the app role
-- "vertex_research" still gets the privileges the paper-orders repository uses.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_paper_accounts" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_paper_orders" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_paper_positions" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_paper_fills" TO "vertex_research";
  END IF;
END
$$;
