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
	CONSTRAINT "sealed_holdout_ledger_window_check" CHECK ("sealed_holdout_ledger"."holdout_end" > "sealed_holdout_ledger"."holdout_start" and char_length(trim("sealed_holdout_ledger"."instruments")) between 1 and 500 and char_length(trim("sealed_holdout_ledger"."data_source")) between 1 and 300 and char_length(trim("sealed_holdout_ledger"."sealed_by")) between 1 and 200 and ("sealed_holdout_ledger"."seal_notes" is null or char_length("sealed_holdout_ledger"."seal_notes") between 1 and 2000) and ("sealed_holdout_ledger"."consume_notes" is null or char_length("sealed_holdout_ledger"."consume_notes") between 1 and 2000) and ("sealed_holdout_ledger"."verdict_summary" is null or char_length("sealed_holdout_ledger"."verdict_summary") between 1 and 2000)),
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
-- Enforced for every Postgres role, including the table owner, so holdout peeking,
-- retroactive sealing of already-tested dates, holdout re-testing, mutation of sealed
-- windows, deletion and truncation all fail at the database boundary.
CREATE FUNCTION sealed_holdout_ledger_before_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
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
        AND r.spec->>'from' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
        AND r.spec->>'to' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
        AND left(r.spec->>'from', 10) <= to_char(NEW.holdout_end, 'YYYY-MM-DD')
        AND left(r.spec->>'to', 10) >= to_char(NEW.holdout_start, 'YYYY-MM-DD')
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
LANGUAGE plpgsql AS $$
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
LANGUAGE plpgsql AS $$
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
LANGUAGE plpgsql AS $$
DECLARE
  matched record;
BEGIN
  -- Lock strategy scope before task scope (fixed total order: no deadlock).
  IF NEW.strategy_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('sealed_holdout:strategy:' || NEW.strategy_id, 0)
    );
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('sealed_holdout:task:' || NEW.task_id, 0)
  );

  FOR matched IN
    SELECT id, status, result_backtest_id
    FROM "public"."sealed_holdout_ledger"
    WHERE (
      (NEW.strategy_id IS NOT NULL AND scope = 'strategy' AND scope_key = NEW.strategy_id)
      OR (scope = 'task' AND scope_key = NEW.task_id)
    )
      AND NEW.period_start <= holdout_end
      AND NEW.period_end >= holdout_start
  LOOP
    IF TG_OP = 'UPDATE'
       AND OLD.id = NEW.id
       AND matched.result_backtest_id = NEW.id
       AND OLD.period_start = NEW.period_start
       AND OLD.period_end = NEW.period_end
       AND OLD.strategy_id IS NOT DISTINCT FROM NEW.strategy_id
       AND OLD.task_id = NEW.task_id THEN
      CONTINUE;
    END IF;

    IF TG_OP = 'INSERT'
       AND matched.status = 'consumed'
       AND matched.result_backtest_id IS NULL
       AND current_setting('vertex.sealed_holdout_id', true) = matched.id THEN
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
BEFORE INSERT OR UPDATE ON "backtest_results"
FOR EACH ROW EXECUTE FUNCTION backtest_results_guard_sealed_holdout();
--> statement-breakpoint
CREATE FUNCTION backtest_runs_guard_sealed_holdout() RETURNS trigger
LANGUAGE plpgsql AS $$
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

  spec_from := NEW.spec->>'from';
  spec_to := NEW.spec->>'to';
  IF spec_from IS NULL OR spec_to IS NULL
     OR spec_from !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
     OR spec_to !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('sealed_holdout:strategy:' || NEW.strategy_id, 0)
  );

  SELECT id, status
  INTO matched
  FROM "public"."sealed_holdout_ledger"
  WHERE scope = 'strategy'
    AND scope_key = NEW.strategy_id
    AND left(spec_from, 10) <= to_char(holdout_end, 'YYYY-MM-DD')
    AND left(spec_to, 10) >= to_char(holdout_start, 'YYYY-MM-DD')
  LIMIT 1;

  IF FOUND THEN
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
