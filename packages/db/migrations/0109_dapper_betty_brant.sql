--> statement-breakpoint
UPDATE "session" SET "expires_at" = LEAST("expires_at", "created_at" + interval '12 hours');
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "passkey" TO "vertex_research";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_order_confirm_nonces" TO "vertex_research";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_web') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "passkey" TO "vertex_web";
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "vertex_order_confirm_nonces" TO "vertex_web";
  END IF;
END
$$;