-- Reversal of 0115_agent_step_checkpoints_reaper only.
-- Refuses when any assistant_turn_checkpoints row exists or any agent_model_runs row records
-- heartbeat_at or reaped_at so crash-recovery or audit data is never dropped silently.
-- To roll back intentionally after traffic, archive and clear those rows/columns by hand first.
-- Drizzle ledger reconciliation is deliberately not automated. Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."agent_model_runs", "public"."assistant_turn_checkpoints" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."assistant_turn_checkpoints") THEN
    RAISE EXCEPTION '0114 rollback refused: assistant_turn_checkpoints contains rows';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "public"."agent_model_runs"
    WHERE "heartbeat_at" IS NOT NULL OR "reaped_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION '0114 rollback refused: agent_model_runs rows with heartbeat_at or reaped_at exist';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_class
      WHERE oid = 'assistant_turn_checkpoints'::regclass
        AND relowner = (SELECT oid FROM pg_roles WHERE rolname = 'vertex_research')
    ) THEN
      REVOKE SELECT, INSERT, UPDATE ON TABLE "assistant_turn_checkpoints" FROM "vertex_research";
    END IF;
  END IF;
END
$$;
ALTER TABLE "public"."agent_model_runs" DROP CONSTRAINT "agent_model_runs_reaped_check";
DROP INDEX "public"."agent_model_runs_active_heartbeat_idx";
ALTER TABLE "public"."agent_model_runs" DROP COLUMN "reaped_at";
ALTER TABLE "public"."agent_model_runs" DROP COLUMN "heartbeat_at";
DROP INDEX "public"."assistant_turn_checkpoints_active_idx";
DROP INDEX "public"."assistant_turn_checkpoints_thread_idx";
DROP INDEX "public"."assistant_turn_checkpoints_idempotency_idx";
DROP INDEX "public"."assistant_turn_checkpoints_resume_token_idx";
DROP TABLE "public"."assistant_turn_checkpoints";
COMMIT;
