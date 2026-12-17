CREATE TABLE "vertex_order_placement_leases" (
	"acquired_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"lease_id" text NOT NULL,
	"scope" text PRIMARY KEY NOT NULL,
	CONSTRAINT "vertex_order_placement_leases_fields_check" CHECK (char_length("vertex_order_placement_leases"."scope") between 1 and 64 and char_length("vertex_order_placement_leases"."lease_id") between 1 and 128 and "vertex_order_placement_leases"."expires_at" > "vertex_order_placement_leases"."acquired_at")
);--> statement-breakpoint
-- App-role privileges: the order intent repository acquires leases (INSERT ... ON CONFLICT DO
-- UPDATE ... RETURNING) and releases them on completion (DELETE), so "vertex_research" needs
-- SELECT, INSERT, UPDATE, and DELETE on this table.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_order_placement_leases" TO "vertex_research";
  END IF;
END
$$;
