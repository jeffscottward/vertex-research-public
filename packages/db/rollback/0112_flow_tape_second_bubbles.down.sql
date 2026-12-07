-- Guarded reversal of 0112_flow_tape_second_bubbles only.
-- This file is not the rollback path: the rollback is "deploy the previous app"; it runs on the
-- migrated database and ignores the table.
-- flow_tape_second_bubbles holds per-second signed tape bubble aggregates of the streamed tape
-- (7-day retention). Dropping it loses stored bubble history for good (single prints exist only in
-- the memory of vertex-history): check `select count(*) from flow_tape_second_bubbles` first and
-- drop only when it is 0 or the loss is accepted. Stop the collector first
-- (`systemctl stop vertex-flow.timer`): its per-second write would wait for the lock of this file.
-- No cascading drops, truncation or conditional drops. Drizzle ledger reconciliation is deliberately
-- not automated: after this rollback the 0112 row stays in drizzle.__drizzle_migrations, so
-- `db:migrate` skips 0112 and the table stays missing. To re-apply, delete that ledger row (match its
-- hash) first, or apply 0112 alone again.
-- Outside discoverable migrations.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."flow_tape_second_bubbles" IN ACCESS EXCLUSIVE MODE;
DROP TABLE "public"."flow_tape_second_bubbles";
COMMIT;
