-- Stand-ins for the parts of Supabase our migrations rely on, so the
-- tests can run on a plain Postgres (locally and in GitHub Actions).
-- On the real Supabase project these already exist and this file is never used.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;   -- the secret key skips RLS, like Supabase
create schema auth;
create table auth.users (id uuid primary key, email text);
-- The sign-in token's claims, as Supabase's API sets them per request.
create function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
