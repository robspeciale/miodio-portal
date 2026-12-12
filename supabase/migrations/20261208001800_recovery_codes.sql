-- =====================================================================
-- Two-factor recovery codes (stage 1, Build spec "Second factors" table:
-- "Recovery codes (10 one-time codes), anyone with a factor")
--
-- What this file sets up, in plain words:
--   * private.recovery_codes          one row per recovery code: whose it is,
--                                     a slow salted fingerprint (scrypt) of
--                                     the code, and when it was used. Never
--                                     the code itself.
--   * private.recovery_code_attempts  one row per try at a recovery code, so
--                                     the server can allow at most 5 tries per
--                                     person per 15 minutes. Kept in the
--                                     database because Vercel runs many short-
--                                     lived copies of the server, which would
--                                     each forget a counter kept in memory.
--   * five small functions, the only way in or out (see each one below).
--
-- Both tables live in the private schema, which the data API never exposes,
-- and no API role has any right on them. Row-level security is on with no
-- policies as a second lock. So nobody, not even the server's secret key,
-- can read a fingerprint with a query: only through the functions here.
--
-- Why the codes are checked by our server and not here: the fingerprint is
-- scrypt (src/lib/recovery/codes.ts explains why), which Postgres does not
-- have. The server fetches the person's unused fingerprints with the
-- server-only function below, compares in constant time, then marks the
-- matching code used here (one-time, safe against two tries at once).
--
-- What a recovery code does (src/lib/recovery/actions.ts): it does NOT turn
-- a sign-in into two-factor strength (aal2). Only Supabase Auth can issue
-- that, after a real authenticator check, and we never forge one. Instead the
-- server removes the person's lost authenticator with Supabase's admin API,
-- so the person continues at normal strength (aal1) and is sent straight to
-- set up a new authenticator. Staff see nothing until they have done so: the
-- database still hides every row from staff below aal2.
--
-- Deleting a user deletes their codes and tries (on delete cascade), as the
-- plan's data rules ask ("deleted with their profile, settings, recovery
-- codes ...").
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

-- One recovery code. A person has at most one set of 10 at a time: making a
-- new set deletes the old one. code_hash looks like
--   scrypt$<N>$<r>$<p>$<salt, base64url>$<fingerprint, base64url>
-- and the check below lets nothing else in (so a plain code can never be
-- stored here by mistake).
create table private.recovery_codes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  code_hash  text not null unique
             check (code_hash ~ '^scrypt\$[0-9]{4,8}\$[0-9]{1,2}\$[0-9]{1,2}\$[A-Za-z0-9_-]{16,64}\$[A-Za-z0-9_-]{32,128}$'),
  created_at timestamptz not null default now(),
  used_at    timestamptz
);
create index recovery_codes_user_idx on private.recovery_codes (user_id);

-- One try at a recovery code (right or wrong). Rows older than a day are
-- cleared on every try, so the table stays small.
create table private.recovery_code_attempts (
  id      bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  at      timestamptz not null default now()
);
create index recovery_code_attempts_user_idx on private.recovery_code_attempts (user_id, at);

-- No API role may touch either table; only the functions below (which run
-- as the owner) read and write them.
revoke all on private.recovery_codes, private.recovery_code_attempts
  from public, anon, authenticated, service_role;
alter table private.recovery_codes         enable row level security;
alter table private.recovery_code_attempts enable row level security;

-- ---------------------------------------------------------------------
-- 2. Writing an audit entry for a named person
--    private.write_audit names the signed-in caller as the actor. Two of the
--    functions below are called by our server (secret key, no signed-in
--    person), on behalf of a person the server has already identified from
--    their verified sign-in token. This writes the entry with that person
--    as the actor. Never a code or a fingerprint in it.
-- ---------------------------------------------------------------------
create function private.recovery_audit(p_user uuid, p_action text, p_summary text, p_details jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_addr record;
begin
  select * into v_addr from private.client_address();
  insert into public.audit_log
    (actor_id, actor_email, actor_role, org_id, action, target_table, target_id,
     summary, ip, ip_source, user_agent, details)
  values
    (p_user,
     (select u.email from auth.users u where u.id = p_user),
     coalesce((select s.role::text from public.staff_members s where s.user_id = p_user), 'user'),
     null, p_action, 'recovery_codes', p_user::text,
     left(p_summary, 500), v_addr.ip, v_addr.source,
     left(private.request_header('user-agent'), 400),
     coalesce(p_details, '{}'::jsonb));
end;
$$;
revoke all on function private.recovery_audit(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Functions for the signed-in person (their own codes only)
-- ---------------------------------------------------------------------

-- Stores a new set of 10 codes for the signed-in person, replacing any old
-- set (old codes stop working at once). The server makes the codes, shows
-- them once, and passes only their fingerprints here.
-- Allowed only right after a real authenticator check: this session must be
-- at two-factor strength (aal2) AND have entered an authenticator code in the
-- last 5 minutes. That is the "fresh code" the plan asks for before a
-- factor change. Refused while a superadmin is viewing as a client.
create function public.recovery_codes_issue(p_hashes text[])
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_had boolean;
begin
  if v_uid is null
     or not (select private.is_aal2())
     or coalesce((select private.two_factor_age_seconds()), 999999) > 300
     or (select private.viewing_org()) is not null then
    raise exception 'A fresh two-factor code is needed to make recovery codes'
      using errcode = 'insufficient_privilege';
  end if;
  if coalesce(array_length(p_hashes, 1), 0) <> 10
     or (select count(distinct h) from unnest(p_hashes) as h) <> 10 then
    raise exception 'Exactly 10 different recovery codes are needed' using errcode = 'check_violation';
  end if;

  delete from private.recovery_codes where user_id = v_uid;
  v_had := found;
  insert into private.recovery_codes (user_id, code_hash)
  select v_uid, h from unnest(p_hashes) as h;

  perform private.write_audit(
    case when v_had then 'recovery_codes.regenerated' else 'recovery_codes.issued' end,
    null, 'recovery_codes', v_uid::text,
    case when v_had then 'Made a new set of two-factor recovery codes; the old set stopped working'
         else 'Made a set of two-factor recovery codes' end,
    jsonb_build_object('count', 10));
end;
$$;

-- How many of the signed-in person's codes are left, out of how many, and
-- when the set was made. Never a code or a fingerprint. Always one row
-- (0, 0, null when the person has no codes).
create function public.recovery_codes_status()
returns table (total int, remaining int, created_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select count(*)::int,
         (count(*) filter (where c.used_at is null))::int,
         max(c.created_at)
    from private.recovery_codes c
   where c.user_id = (select auth.uid())
$$;

-- ---------------------------------------------------------------------
-- 4. Server-only functions (the secret key), used while someone signs in
--    with a recovery code. The server passes the user id it read from the
--    person's verified sign-in token.
-- ---------------------------------------------------------------------

-- Counts one try and answers: is this person still under 5 tries in the last
-- 15 minutes? (A rolling window: the 6th try within any 15 minutes is
-- refused, and so is every try after it until older ones age out.)
create function public.recovery_code_attempt(p_user uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_count int;
begin
  if p_user is null then
    raise exception 'No user' using errcode = 'invalid_parameter_value';
  end if;
  delete from private.recovery_code_attempts where at < now() - interval '1 day';
  insert into private.recovery_code_attempts (user_id) values (p_user);
  select count(*) into v_count from private.recovery_code_attempts
   where user_id = p_user and at > now() - interval '15 minutes';
  return v_count <= 5;
end;
$$;

-- The person's UNUSED code fingerprints, for the server to compare against.
create function public.recovery_code_unused(p_user uuid)
returns table (id uuid, code_hash text)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.code_hash from private.recovery_codes c
   where c.user_id = p_user and c.used_at is null
$$;

-- Marks one code used, once. Returns how many unused codes the person has
-- left, or -1 when the code was not theirs or was already used (for example
-- two tries at the same moment: only one wins). Writes the audit entry.
create function public.recovery_code_redeem(p_user uuid, p_code uuid)
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  v_left int;
begin
  update private.recovery_codes set used_at = now()
   where id = p_code and user_id = p_user and used_at is null;
  if not found then
    return -1;
  end if;
  select count(*) into v_left from private.recovery_codes
   where user_id = p_user and used_at is null;
  perform private.recovery_audit(p_user, 'recovery_codes.used',
    'Signed in with a two-factor recovery code; the authenticator app is removed so a new one can be set up',
    jsonb_build_object('remaining', v_left));
  return v_left;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Who may call which function
--    (Supabase lets everyone call a new public function unless told not to.)
-- ---------------------------------------------------------------------
revoke all on function public.recovery_codes_issue(text[]), public.recovery_codes_status()
  from public, anon, service_role;
grant execute on function public.recovery_codes_issue(text[]), public.recovery_codes_status()
  to authenticated;

revoke all on function public.recovery_code_attempt(uuid), public.recovery_code_unused(uuid),
  public.recovery_code_redeem(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.recovery_code_attempt(uuid), public.recovery_code_unused(uuid),
  public.recovery_code_redeem(uuid, uuid)
  to service_role;
