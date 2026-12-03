-- Guarded rollback for 0109 (passkey second factor and order confirm nonces).
-- Refuses to run while any passkey row exists; run the host reset command first.
DO $$
BEGIN
  IF to_regclass('public.passkey') IS NOT NULL AND EXISTS (SELECT 1 FROM "passkey" LIMIT 1) THEN
    RAISE EXCEPTION 'Refusing rollback: passkey table is non-empty; run host reset first';
  END IF;
END
$$;

DROP TABLE IF EXISTS "vertex_order_confirm_nonces";
DROP TABLE IF EXISTS "passkey";
ALTER TABLE "session" DROP COLUMN IF EXISTS "registration_allowed_until";
ALTER TABLE "session" DROP COLUMN IF EXISTS "factor_verified_at";
