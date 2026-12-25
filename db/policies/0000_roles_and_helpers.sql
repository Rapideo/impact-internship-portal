-- The roles and helper functions the policies in 0002 and 0003 rely on, plus table
-- privileges. Runs first; safe to run again. Works for a non-superuser owner with
-- CREATEROLE, which is what Neon gives us.

-- Roles that a transaction switches to with SET LOCAL ROLE. None can log in.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END $$;

-- Since Postgres 16, creating a role does not by itself allow SET ROLE to it.
GRANT anon, authenticated, service_role TO CURRENT_USER WITH SET TRUE;

-- Table privileges only let a role attempt a query; the RLS policies decide which
-- rows it sees.
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

-- The throttle tables are for the service client only. Must follow the grants above.
REVOKE ALL ON public.identity_attempts, public.login_attempts FROM anon, authenticated;

-- The caller's verified claims, set per transaction as `request.jwt.claims`.
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT (auth.jwt() ->> 'sub')::uuid
$$;

-- The functions, and nothing else in `auth`: its tables hold logins.
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.jwt(), auth.uid() TO anon, authenticated, service_role;
