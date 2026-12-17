-- Guarded reversal of 0118_vertex_order_placement_leases only.
-- Roll the web build back first: a build that serializes live placements across isolates writes
-- to this table on submit/comboSubmit and refuses placements while this table is missing.
-- Refuses while any active (non-expired) placement lease is held.
-- Run with `psql -v ON_ERROR_STOP=1` WITHOUT `--single-transaction`.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE "public"."vertex_order_placement_leases" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."vertex_order_placement_leases"
    WHERE "expires_at" > now()
  ) THEN
    RAISE EXCEPTION 'cannot drop vertex_order_placement_leases while an active placement lease is held';
  END IF;
END
$$;
DROP TABLE "public"."vertex_order_placement_leases";
COMMIT;
