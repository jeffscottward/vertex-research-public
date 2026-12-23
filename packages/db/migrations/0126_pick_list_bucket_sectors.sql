CREATE TABLE "pick_list_bucket_sectors" (
	"pick_list_id" text NOT NULL,
	"symbol" text NOT NULL,
	"sector" text NOT NULL,
	"as_of" date NOT NULL,
	CONSTRAINT "pick_list_bucket_sectors_pick_list_id_symbol_pk" PRIMARY KEY("pick_list_id","symbol"),
	CONSTRAINT "pick_list_bucket_sectors_fields_check" CHECK ("pick_list_bucket_sectors"."symbol" ~ '^[A-Z][A-Z0-9.\-]{0,9}$' and char_length(trim("pick_list_bucket_sectors"."sector")) between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "pick_list_bucket_sectors" ADD CONSTRAINT "pick_list_bucket_sectors_pick_list_id_pick_lists_id_fk" FOREIGN KEY ("pick_list_id") REFERENCES "public"."pick_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- App-role privileges: setBucket replaces a list's rows (DELETE, INSERT); reads load them (SELECT).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN
    GRANT SELECT, INSERT, DELETE ON TABLE "pick_list_bucket_sectors" TO "vertex_research";
  END IF;
END
$$;--> statement-breakpoint
-- Backfill for buckets made before this table: each current bucket member gets its sector from the
-- newest snapshot of the list that names one. Later syncs replace these rows.
INSERT INTO "public"."pick_list_bucket_sectors" ("pick_list_id", "symbol", "sector", "as_of")
SELECT DISTINCT ON (l."id", b."symbol") l."id", b."symbol", m."sector", s."as_of"
FROM "public"."pick_lists" AS l
JOIN "public"."basket_members" AS b ON b."basket_id" = l."bucket_basket_id"
JOIN "public"."pick_list_snapshots" AS s ON s."pick_list_id" = l."id"
JOIN "public"."pick_list_members" AS m ON m."snapshot_id" = s."id" AND m."symbol" = b."symbol"
WHERE trim(m."sector") <> ''
ORDER BY l."id", b."symbol", s."as_of" DESC;
