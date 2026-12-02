CREATE TABLE "sealed_holdout_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"scope_key" text NOT NULL,
	"strategy_id" text,
	"task_id" text,
	"instruments" text NOT NULL,
	"data_source" text NOT NULL,
	"holdout_start" date NOT NULL,
	"holdout_end" date NOT NULL,
	"status" text DEFAULT 'sealed' NOT NULL,
	"sealed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sealed_by" text NOT NULL,
	"seal_notes" text,
	"spec_hash" text,
	"trial_count_at_consume" integer,
	"consumed_at" timestamp with time zone,
	"consumed_by" text,
	"consumed_by_task_id" text,
	"consume_notes" text,
	"result_backtest_id" text,
	"verdict" text,
	"verdict_summary" text,
	"completed_at" timestamp with time zone,
	CONSTRAINT "sealed_holdout_ledger_scope_check" CHECK (("sealed_holdout_ledger"."scope" = 'strategy' and "sealed_holdout_ledger"."strategy_id" is not null and "sealed_holdout_ledger"."strategy_id" = "sealed_holdout_ledger"."scope_key" and "sealed_holdout_ledger"."task_id" is null) or ("sealed_holdout_ledger"."scope" = 'task' and "sealed_holdout_ledger"."task_id" is not null and "sealed_holdout_ledger"."task_id" = "sealed_holdout_ledger"."scope_key" and "sealed_holdout_ledger"."strategy_id" is null)),
	CONSTRAINT "sealed_holdout_ledger_window_check" CHECK ("sealed_holdout_ledger"."holdout_end" > "sealed_holdout_ledger"."holdout_start" and char_length(trim("sealed_holdout_ledger"."instruments")) between 1 and 500 and char_length(trim("sealed_holdout_ledger"."data_source")) between 1 and 300 and char_length(trim("sealed_holdout_ledger"."sealed_by")) between 1 and 200 and ("sealed_holdout_ledger"."seal_notes" is null or (char_length(trim("sealed_holdout_ledger"."seal_notes")) >= 1 and char_length("sealed_holdout_ledger"."seal_notes") <= 2000)) and ("sealed_holdout_ledger"."consume_notes" is null or (char_length(trim("sealed_holdout_ledger"."consume_notes")) >= 1 and char_length("sealed_holdout_ledger"."consume_notes") <= 2000)) and ("sealed_holdout_ledger"."verdict_summary" is null or (char_length(trim("sealed_holdout_ledger"."verdict_summary")) >= 1 and char_length("sealed_holdout_ledger"."verdict_summary") <= 2000))),
	CONSTRAINT "sealed_holdout_ledger_state_check" CHECK (("sealed_holdout_ledger"."status" = 'sealed' and "sealed_holdout_ledger"."spec_hash" is null and "sealed_holdout_ledger"."trial_count_at_consume" is null and "sealed_holdout_ledger"."consumed_at" is null and "sealed_holdout_ledger"."consumed_by" is null and "sealed_holdout_ledger"."consumed_by_task_id" is null and "sealed_holdout_ledger"."consume_notes" is null and "sealed_holdout_ledger"."result_backtest_id" is null and "sealed_holdout_ledger"."verdict" is null and "sealed_holdout_ledger"."verdict_summary" is null and "sealed_holdout_ledger"."completed_at" is null) or ("sealed_holdout_ledger"."status" = 'consumed' and "sealed_holdout_ledger"."spec_hash" ~ '^[0-9a-f]{64}$' and "sealed_holdout_ledger"."trial_count_at_consume" is not null and "sealed_holdout_ledger"."trial_count_at_consume" >= 0 and "sealed_holdout_ledger"."consumed_at" is not null and "sealed_holdout_ledger"."consumed_by" is not null and char_length(trim("sealed_holdout_ledger"."consumed_by")) between 1 and 200 and "sealed_holdout_ledger"."result_backtest_id" is null and "sealed_holdout_ledger"."verdict" is null and "sealed_holdout_ledger"."verdict_summary" is null and "sealed_holdout_ledger"."completed_at" is null) or ("sealed_holdout_ledger"."status" = 'completed' and "sealed_holdout_ledger"."spec_hash" ~ '^[0-9a-f]{64}$' and "sealed_holdout_ledger"."trial_count_at_consume" is not null and "sealed_holdout_ledger"."trial_count_at_consume" >= 0 and "sealed_holdout_ledger"."consumed_at" is not null and "sealed_holdout_ledger"."consumed_by" is not null and char_length(trim("sealed_holdout_ledger"."consumed_by")) between 1 and 200 and "sealed_holdout_ledger"."verdict" in ('passed', 'failed', 'inconclusive', 'abandoned') and "sealed_holdout_ledger"."completed_at" is not null and (("sealed_holdout_ledger"."verdict" = 'abandoned' and "sealed_holdout_ledger"."result_backtest_id" is null and "sealed_holdout_ledger"."verdict_summary" is not null) or ("sealed_holdout_ledger"."verdict" <> 'abandoned' and "sealed_holdout_ledger"."result_backtest_id" is not null))))
);
--> statement-breakpoint
ALTER TABLE "sealed_holdout_ledger" ADD CONSTRAINT "sealed_holdout_ledger_strategy_id_strategies_id_fk" FOREIGN KEY ("strategy_id") REFERENCES "public"."strategies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sealed_holdout_ledger" ADD CONSTRAINT "sealed_holdout_ledger_task_id_agent_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."agent_tasks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sealed_holdout_ledger" ADD CONSTRAINT "sealed_holdout_ledger_consumed_by_task_id_agent_tasks_id_fk" FOREIGN KEY ("consumed_by_task_id") REFERENCES "public"."agent_tasks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sealed_holdout_ledger" ADD CONSTRAINT "sealed_holdout_ledger_result_backtest_id_backtest_results_id_fk" FOREIGN KEY ("result_backtest_id") REFERENCES "public"."backtest_results"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sealed_holdout_ledger_scope_unique_idx" ON "sealed_holdout_ledger" USING btree ("scope","scope_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sealed_holdout_ledger_result_unique_idx" ON "sealed_holdout_ledger" USING btree ("result_backtest_id");--> statement-breakpoint
CREATE INDEX "sealed_holdout_ledger_status_idx" ON "sealed_holdout_ledger" USING btree ("status","sealed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sealed_holdout_ledger_strategy_idx" ON "sealed_holdout_ledger" USING btree ("strategy_id");
--> statement-breakpoint
-- One-shot Sealed Final Holdout ledger triggers (card vertex-kwaant-sealed-holdout-guard).
-- Enforced for every Postgres role, including the table owner, with pinned search_path so
-- holdout peeking, retroactive sealing of already-tested dates, holdout re-testing, bound
-- result tampering, mutation of sealed windows, deletion and truncation all fail at the DB.
CREATE FUNCTION sealed_holdout_ledger_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status <> 'sealed' THEN
    RAISE EXCEPTION 'sealed_holdout_initial_status: new holdout rows must start in sealed status'
      USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_initial_status';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('sealed_holdout:' || NEW.scope || ':' || NEW.scope_key, 0)
  );

  IF NEW.scope = 'strategy' THEN
    IF EXISTS (
      SELECT 1
      FROM "public"."backtest_results" br
      WHERE br.strategy_id = NEW.scope_key
        AND br.period_start <= NEW.holdout_end
        AND br.period_end >= NEW.holdout_start
    ) THEN
      RAISE EXCEPTION 'sealed_holdout_contaminated: prior backtest_results row already overlaps holdout window'
        USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_contaminated';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "public"."backtest_runs" r
      WHERE r.strategy_id = NEW.scope_key
        AND (
          r.spec->>'from' IS NULL
          OR r.spec->>'to' IS NULL
          OR r.spec->>'from' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z)?$'
          OR r.spec->>'to' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z)?$'
          OR left(r.spec->>'from', 10) > left(r.spec->>'to', 10)
          OR (
            left(r.spec->>'from', 10) <= to_char(NEW.holdout_end, 'YYYY-MM-DD')
            AND left(r.spec->>'to', 10) >= to_char(NEW.holdout_start, 'YYYY-MM-DD')
          )
        )
    ) THEN
      RAISE EXCEPTION 'sealed_holdout_contaminated: prior backtest_runs row already overlaps holdout window'
        USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_contaminated';
    END IF;
  ELSIF NEW.scope = 'task' THEN
    IF EXISTS (
      SELECT 1
      FROM "public"."backtest_results" br
      WHERE br.task_id = NEW.scope_key
        AND br.period_start <= NEW.holdout_end
        AND br.period_end >= NEW.holdout_start
    ) THEN
      RAISE EXCEPTION 'sealed_holdout_contaminated: prior backtest_results row already overlaps holdout window'
        USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_contaminated';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sealed_holdout_ledger_insert_guard
BEFORE INSERT ON "sealed_holdout_ledger"
FOR EACH ROW EXECUTE FUNCTION sealed_holdout_ledger_before_insert();
--> statement-breakpoint
CREATE FUNCTION sealed_holdout_ledger_guard_mutation() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sealed_holdout_immutable: sealed_holdout_ledger rows cannot be deleted'
      USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.scope_key IS DISTINCT FROM OLD.scope_key
     OR NEW.strategy_id IS DISTINCT FROM OLD.strategy_id
     OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.instruments IS DISTINCT FROM OLD.instruments
     OR NEW.data_source IS DISTINCT FROM OLD.data_source
     OR NEW.holdout_start IS DISTINCT FROM OLD.holdout_start
     OR NEW.holdout_end IS DISTINCT FROM OLD.holdout_end
     OR NEW.sealed_at IS DISTINCT FROM OLD.sealed_at
     OR NEW.sealed_by IS DISTINCT FROM OLD.sealed_by
     OR NEW.seal_notes IS DISTINCT FROM OLD.seal_notes THEN
    RAISE EXCEPTION 'sealed_holdout_immutable: seal metadata and holdout window are immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
  END IF;

  IF OLD.status = 'sealed' AND NEW.status = 'consumed' THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'consumed' AND NEW.status = 'completed' THEN
    IF NEW.spec_hash IS DISTINCT FROM OLD.spec_hash
       OR NEW.trial_count_at_consume IS DISTINCT FROM OLD.trial_count_at_consume
       OR NEW.consumed_at IS DISTINCT FROM OLD.consumed_at
       OR NEW.consumed_by IS DISTINCT FROM OLD.consumed_by
       OR NEW.consumed_by_task_id IS DISTINCT FROM OLD.consumed_by_task_id
       OR NEW.consume_notes IS DISTINCT FROM OLD.consume_notes THEN
      RAISE EXCEPTION 'sealed_holdout_immutable: consumption metadata is immutable'
        USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
    END IF;

    PERFORM pg_advisory_xact_lock(
      hashtextextended('sealed_holdout:' || OLD.scope || ':' || OLD.scope_key, 0)
    );

    IF NEW.result_backtest_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM "public"."backtest_results" br
        WHERE br.id = NEW.result_backtest_id
          AND (
            (OLD.scope = 'strategy' AND br.strategy_id = OLD.strategy_id)
            OR (OLD.scope = 'task' AND br.task_id = OLD.task_id)
          )
          AND br.period_start <= OLD.holdout_end
          AND br.period_end >= OLD.holdout_start
      ) THEN
        RAISE EXCEPTION 'sealed_holdout_result_mismatch: result_backtest_id must match holdout scope and overlap holdout window'
          USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_result_mismatch';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'sealed_holdout_immutable: invalid state transition from % to %', OLD.status, NEW.status
    USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sealed_holdout_ledger_immutable
BEFORE UPDATE OR DELETE ON "sealed_holdout_ledger"
FOR EACH ROW EXECUTE FUNCTION sealed_holdout_ledger_guard_mutation();
--> statement-breakpoint
CREATE FUNCTION sealed_holdout_ledger_reject_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'sealed_holdout_immutable: sealed_holdout_ledger cannot be truncated'
    USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sealed_holdout_ledger_no_truncate
BEFORE TRUNCATE ON "sealed_holdout_ledger"
FOR EACH STATEMENT EXECUTE FUNCTION sealed_holdout_ledger_reject_truncate();
--> statement-breakpoint
CREATE FUNCTION backtest_results_guard_sealed_holdout() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  lock_key text;
  matched record;
  old_protected boolean := false;
BEGIN
  -- Acquire advisory locks in strict deterministic order: strategy keys ASC, then task keys ASC.
  -- Prevents deadlocks even when concurrent UPDATEs swap strategy_id or task_id.
  FOR lock_key IN
    SELECT DISTINCT key
    FROM (
      SELECT CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.strategy_id ELSE NULL END AS key
      UNION ALL
      SELECT CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.strategy_id ELSE NULL END AS key
    ) s
    WHERE key IS NOT NULL
    ORDER BY key ASC
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('sealed_holdout:strategy:' || lock_key, 0)
    );
  END LOOP;

  FOR lock_key IN
    SELECT DISTINCT key
    FROM (
      SELECT CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.task_id ELSE NULL END AS key
      UNION ALL
      SELECT CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.task_id ELSE NULL END AS key
    ) t
    WHERE key IS NOT NULL
    ORDER BY key ASC
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('sealed_holdout:task:' || lock_key, 0)
    );
  END LOOP;

  -- Any backtest_results row bound to OR overlapping a sealed final holdout is immutable
  -- and cannot be deleted (preventing resetting the one-shot NOT EXISTS check while consumed).
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT EXISTS (
      SELECT 1
      FROM "public"."sealed_holdout_ledger" sh
      WHERE sh.result_backtest_id = OLD.id
         OR (
           (
             (OLD.strategy_id IS NOT NULL AND sh.scope = 'strategy' AND sh.scope_key = OLD.strategy_id)
             OR (sh.scope = 'task' AND sh.scope_key = OLD.task_id)
           )
           AND OLD.period_start <= sh.holdout_end
           AND OLD.period_end >= sh.holdout_start
         )
    ) INTO old_protected;

    IF TG_OP = 'DELETE' THEN
      IF old_protected THEN
        RAISE EXCEPTION 'sealed_holdout_immutable: holdout backtest result cannot be deleted'
          USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
      END IF;
      RETURN OLD;
    END IF;

    IF old_protected THEN
      IF NEW.paper_id IS NULL
         AND OLD.paper_id IS NOT NULL
         AND NEW.id = OLD.id
         AND NEW.task_id = OLD.task_id
         AND NEW.strategy_id IS NOT DISTINCT FROM OLD.strategy_id
         AND NEW.strategy = OLD.strategy
         AND NEW.instruments = OLD.instruments
         AND NEW.period_start = OLD.period_start
         AND NEW.period_end = OLD.period_end
         AND NEW.data_source = OLD.data_source
         AND NEW.is_split IS NOT DISTINCT FROM OLD.is_split
         AND NEW.metrics IS NOT DISTINCT FROM OLD.metrics
         AND NEW.equity IS NOT DISTINCT FROM OLD.equity
         AND NEW.drawdown IS NOT DISTINCT FROM OLD.drawdown
         AND NEW.max_drawdown IS NOT DISTINCT FROM OLD.max_drawdown
         AND NEW.trades IS NOT DISTINCT FROM OLD.trades
         AND NEW.trade_count = OLD.trade_count
         AND NEW.folds IS NOT DISTINCT FROM OLD.folds
         AND NEW.notes IS NOT DISTINCT FROM OLD.notes
         AND NEW.run_config IS NOT DISTINCT FROM OLD.run_config
         AND NEW.benchmark IS NOT DISTINCT FROM OLD.benchmark
         AND NEW.rating_series IS NOT DISTINCT FROM OLD.rating_series
         AND NEW.created_at = OLD.created_at THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'sealed_holdout_immutable: holdout backtest result cannot be modified'
        USING ERRCODE = '23514', CONSTRAINT = 'sealed_holdout_immutable';
    END IF;
  END IF;

  FOR matched IN
    SELECT id, scope, scope_key, status, holdout_start, holdout_end, result_backtest_id
    FROM "public"."sealed_holdout_ledger"
    WHERE (
      (NEW.strategy_id IS NOT NULL AND scope = 'strategy' AND scope_key = NEW.strategy_id)
      OR (scope = 'task' AND scope_key = NEW.task_id)
    )
      AND NEW.period_start <= holdout_end
      AND NEW.period_end >= holdout_start
  LOOP
    IF TG_OP = 'INSERT'
       AND matched.status = 'consumed'
       AND matched.result_backtest_id IS NULL
       AND current_setting('vertex.sealed_holdout_id', true) = matched.id
       AND NOT EXISTS (
         SELECT 1
         FROM "public"."backtest_results" br
         WHERE (
           (matched.scope = 'strategy' AND br.strategy_id = matched.scope_key)
           OR (matched.scope = 'task' AND br.task_id = matched.scope_key)
         )
           AND br.period_start <= matched.holdout_end
           AND br.period_end >= matched.holdout_start
       ) THEN
      -- Self-destruct the transaction-local token so at most one row can use it.
      PERFORM set_config('vertex.sealed_holdout_id', '', true);
      CONTINUE;
    END IF;

    RAISE EXCEPTION 'sealed_holdout_retest_blocked: backtest overlaps sealed final holdout % (status=%)',
      matched.id, matched.status
      USING ERRCODE = '23505', CONSTRAINT = 'sealed_holdout_retest_blocked';
  END LOOP;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER backtest_results_sealed_holdout_guard
BEFORE INSERT OR UPDATE OR DELETE ON "backtest_results"
FOR EACH ROW EXECUTE FUNCTION backtest_results_guard_sealed_holdout();
--> statement-breakpoint
CREATE FUNCTION backtest_runs_guard_sealed_holdout() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  spec_from text;
  spec_to text;
  matched record;
BEGIN
  IF NEW.strategy_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.strategy_id IS NOT DISTINCT FROM NEW.strategy_id
     AND (OLD.spec->>'from') IS NOT DISTINCT FROM (NEW.spec->>'from')
     AND (OLD.spec->>'to') IS NOT DISTINCT FROM (NEW.spec->>'to') THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('sealed_holdout:strategy:' || NEW.strategy_id, 0)
  );

  SELECT id, status, holdout_start, holdout_end
  INTO matched
  FROM "public"."sealed_holdout_ledger"
  WHERE scope = 'strategy'
    AND scope_key = NEW.strategy_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Fail closed when a strategy has a sealed holdout ledger row: missing, malformed,
  -- inverted, or overlapping spec date bounds are all blocked.
  spec_from := NEW.spec->>'from';
  spec_to := NEW.spec->>'to';
  IF spec_from IS NULL
     OR spec_to IS NULL
     OR spec_from !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z)?$'
     OR spec_to !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z)?$'
     OR left(spec_from, 10) > left(spec_to, 10)
     OR (
       left(spec_from, 10) <= to_char(matched.holdout_end, 'YYYY-MM-DD')
       AND left(spec_to, 10) >= to_char(matched.holdout_start, 'YYYY-MM-DD')
     ) THEN
    RAISE EXCEPTION 'sealed_holdout_retest_blocked: backtest run overlaps sealed final holdout % (status=%)',
      matched.id, matched.status
      USING ERRCODE = '23505', CONSTRAINT = 'sealed_holdout_retest_blocked';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER backtest_runs_sealed_holdout_guard
BEFORE INSERT OR UPDATE ON "backtest_runs"
FOR EACH ROW EXECUTE FUNCTION backtest_runs_guard_sealed_holdout();
--> statement-breakpoint
-- App-role privileges, as in 0039_app_role_grants and 0107_sector_breadth: when an operator
-- applies migrations as another role, the app role "vertex_research" still gets SELECT, INSERT,
-- and UPDATE (never DELETE or TRUNCATE; triggers also enforce immutability for every role).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE "sealed_holdout_ledger" TO "vertex_research";
  END IF;
END
$$;
