CREATE TABLE "master_rule_kbs" (
	"kb" text PRIMARY KEY NOT NULL,
	"tier" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "master_rule_kbs_fields_check" CHECK ("master_rule_kbs"."kb" ~ '^[a-z0-9][a-z0-9-]{0,63}$' and ("master_rule_kbs"."tier" is null or char_length("master_rule_kbs"."tier") between 1 and 32))
);
--> statement-breakpoint
CREATE TABLE "master_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"rule" text NOT NULL,
	"kind" text NOT NULL,
	"cls" text NOT NULL,
	"reason" text NOT NULL,
	"consensus" integer,
	"kbs" text[] DEFAULT '{}'::text[] NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"search_title_text" text DEFAULT '' NOT NULL,
	"search_kbs_text" text DEFAULT '' NOT NULL,
	"search_rule_text" text DEFAULT '' NOT NULL,
	"search_sources_text" text DEFAULT '' NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, "search_title_text"), 'A') || setweight(to_tsvector('simple'::regconfig, "search_kbs_text"), 'B') || setweight(to_tsvector('simple'::regconfig, "search_rule_text"), 'C') || setweight(to_tsvector('simple'::regconfig, "search_sources_text"), 'D')) STORED NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "master_rules_fields_check" CHECK (char_length("master_rules"."id") between 1 and 64 and "master_rules"."cls" in ('A', 'B', 'C', 'D') and ("master_rules"."consensus" is null or "master_rules"."consensus" >= 0) and char_length("master_rules"."title") between 1 and 500 and char_length("master_rules"."rule") between 1 and 4000 and char_length("master_rules"."kind") between 1 and 64 and char_length("master_rules"."reason") between 1 and 2000),
	CONSTRAINT "master_rules_sources_check" CHECK (jsonb_typeof("master_rules"."sources") = 'array' and jsonb_array_length("master_rules"."sources") <= 8)
);
--> statement-breakpoint
CREATE INDEX "master_rules_search_vector_idx" ON "master_rules" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "master_rules_kbs_idx" ON "master_rules" USING gin ("kbs");--> statement-breakpoint
CREATE INDEX "master_rules_cls_idx" ON "master_rules" USING btree ("cls");--> statement-breakpoint
-- App-role privileges: masterRules repository reads rules/KBs for oRPC search and imports updates
-- (SELECT, INSERT, UPDATE, DELETE) for advisory trader master-rules storage only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "master_rule_kbs", "master_rules" TO "vertex_research";
  END IF;
END
$$;