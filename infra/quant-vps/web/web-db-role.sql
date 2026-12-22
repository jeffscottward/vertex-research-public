-- Least-privilege login of the QuantVPS web app (roadmap P0-2). Idempotent.
--
-- vertex_research owns the database and most tables; the web app no longer logs in as it.
-- vertex_web gets exactly the data privileges (SELECT, INSERT, UPDATE, DELETE; for sequences
-- USAGE, SELECT, UPDATE) that vertex_research holds on each object in schema public, and nothing
-- else: no ownership, no membership, no DDL, no TRUNCATE, no access to schema drizzle.
--
-- Run as postgres in vertex-postgres after creating the login role vertex_web (see "First
-- install" in infra/quant-vps/web/README.md, "Web service account") and after every migration that
-- is applied by hand:
--   docker exec -i vertex-postgres psql -U postgres -d vertex_research_development \
--     -v ON_ERROR_STOP=1 --single-transaction < infra/quant-vps/web/web-db-role.sql
-- The deploy migration guard (scripts/migrations/check-applied.ts) refuses a deploy while the
-- privileges of vertex_web and vertex_research differ on a public table.
DO $$
DECLARE
  web oid := (SELECT oid FROM pg_roles WHERE rolname = 'vertex_web');
  app oid := (SELECT oid FROM pg_roles WHERE rolname = 'vertex_research');
  member_of record;
  rel record;
  priv text;
  kind text;
BEGIN
  IF web IS NULL OR app IS NULL THEN
    RAISE EXCEPTION 'roles vertex_web and vertex_research must both exist';
  END IF;

  ALTER ROLE vertex_web LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  -- Defense-in-depth for persistent pg.Pool connections: bound runaway queries and idle transactions.
  ALTER ROLE vertex_web SET statement_timeout = '15s';
  ALTER ROLE vertex_web SET idle_in_transaction_session_timeout = '15s';
  -- Since PostgreSQL 16 a REVOKE removes only the grant of the named grantor.
  FOR member_of IN
    SELECT r.rolname AS role_name, g.rolname AS grantor_name
    FROM pg_auth_members m
    JOIN pg_roles r ON r.oid = m.roleid
    JOIN pg_roles g ON g.oid = m.grantor
    WHERE m.member = web
  LOOP
    EXECUTE format('REVOKE %I FROM vertex_web GRANTED BY %I', member_of.role_name, member_of.grantor_name);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = web) THEN
    RAISE EXCEPTION 'vertex_web is still a member of another role';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_database WHERE datdba = web)
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = web)
    OR EXISTS (SELECT 1 FROM pg_class WHERE relowner = web)
    OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = web)
  THEN
    RAISE EXCEPTION 'vertex_web owns objects; reassign them to vertex_research first';
  END IF;

  -- Column-level grants are not copied; stop instead of silently leaving them out.
  IF EXISTS (
    SELECT 1
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE n.nspname = 'public' AND acl.grantee = app
  ) THEN
    RAISE EXCEPTION 'vertex_research has column-level grants in schema public; extend web-db-role.sql first';
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO vertex_web', current_database());
  GRANT USAGE ON SCHEMA public TO vertex_web;
  REVOKE CREATE ON SCHEMA public FROM vertex_web;
  IF to_regnamespace('drizzle') IS NOT NULL THEN
    REVOKE ALL ON SCHEMA drizzle FROM vertex_web;
    REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM vertex_web;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA drizzle FROM vertex_web;
  END IF;

  FOR rel IN
    SELECT c.oid, c.relname, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ORDER BY c.relname
  LOOP
    kind := CASE WHEN rel.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END;
    EXECUTE format('REVOKE ALL ON %s public.%I FROM vertex_web', kind, rel.relname);
    IF rel.relkind = 'S' THEN
      FOREACH priv IN ARRAY ARRAY['USAGE', 'SELECT', 'UPDATE'] LOOP
        IF has_sequence_privilege(app, rel.oid, priv) THEN
          EXECUTE format('GRANT %s ON SEQUENCE public.%I TO vertex_web', priv, rel.relname);
        END IF;
      END LOOP;
    ELSE
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
        IF has_table_privilege(app, rel.oid, priv) THEN
          EXECUTE format('GRANT %s ON TABLE public.%I TO vertex_web', priv, rel.relname);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END
$$;
