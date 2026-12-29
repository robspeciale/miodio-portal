-- Stand-ins for the parts of Supabase our migrations rely on, so the
-- tests can run on a plain Postgres (locally and in GitHub Actions).
-- On the real Supabase project these already exist and this file is never used.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;   -- the secret key skips RLS, like Supabase
create schema auth;
-- email_confirmed_at: set once the person proved they read that inbox.
-- last_sign_in_at: the person's latest sign-in (the retention job reads it as activity).
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, encrypted_password text,
  raw_user_meta_data jsonb default '{}'::jsonb, last_sign_in_at timestamptz);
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
-- Ways of signing in a person has connected (only the columns our functions read).
create table auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid not null, provider text not null, created_at timestamptz not null default now());
grant usage on schema auth to supabase_auth_admin;
grant select on auth.mfa_factors to supabase_auth_admin;
-- Like Supabase: new functions in public are callable by the API roles unless a
-- migration takes that away. (Keeps the tests honest about "who can call this".)
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

-- Supabase Storage stand-in: just the parts our storage policies use.
-- On a real Supabase project these exist already; "if not exists" keeps this
-- harmless if a database already has them.
create schema if not exists storage;
create table if not exists storage.buckets (
  id     text primary key,
  name   text not null,
  public boolean default false,
  file_size_limit    bigint,   -- largest file the bucket accepts, in bytes
  allowed_mime_types text[]    -- file types the bucket accepts (null: any)
);
create table if not exists storage.objects (
  id        uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name      text,
  owner     uuid,          -- older owner column (Supabase keeps both)
  owner_id  text,          -- the uploader's user id, set by the Storage API
  metadata  jsonb
);
-- "a/b/c.pdf" -> {a,b}: the folders a file sits in, like Supabase's helper.
create or replace function storage.foldername(name text) returns text[]
language plpgsql immutable as $$
declare _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1 : array_length(_parts, 1) - 1];
end $$;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to authenticated, service_role;
grant select on storage.buckets to authenticated, service_role;

-- Supabase keeps extensions such as pgcrypto in their own "extensions" schema.
create schema if not exists extensions;

-- Supabase Vault stand-in: secrets readable by the database owner by name.
-- On Supabase, vault.decrypted_secrets is a view that decrypts on read.
create schema if not exists vault;
create table if not exists vault.decrypted_secrets (
  name             text primary key,
  decrypted_secret text not null
);
