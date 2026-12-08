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
-- The role Supabase Auth uses to run the sign-in token hook
-- (migration 20261208000300). Roles are shared by the whole server, so only
-- create it when it is missing; a second test database then reuses it.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin;
  end if;
end $$;
-- Supabase Auth's list of two-factor methods (only the columns the hook reads).
-- On Supabase, supabase_auth_admin owns this table.
create table auth.mfa_factors (id uuid primary key, user_id uuid not null, factor_type text not null, status text not null);
grant usage on schema auth to supabase_auth_admin;
grant select on auth.mfa_factors to supabase_auth_admin;
-- Like Supabase: new functions in public are callable by the API roles unless a
-- migration takes that away. (Keeps the tests honest about "who can call this".)
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
