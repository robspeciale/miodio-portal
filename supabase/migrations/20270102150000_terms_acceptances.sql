-- =====================================================================
-- Who accepted the Terms of Service, when, and exactly what they ticked
-- (launch answers, A3)
--
-- What this file sets up, in plain words:
--   * private.terms_acceptances   one row per tick of the Terms checkbox:
--                                 the exact words next to the box, the
--                                 version of the Terms and of the Privacy
--                                 Policy, the email, the internet address
--                                 and the time.
--   * public.terms_accept         saves a tick (our server only)
--   * public.terms_link_signup    ties a sign-up's tick to the account, once
--                                 the person proved the email is theirs
--   * the sign-in token           now also says which version of the Terms
--                                 the person accepted last, so the portal
--                                 knows whom to ask without a database call
--
-- The table is in the private schema: the data API never shows it, and no
-- API role has any right on it. The two functions are the only way in, and
-- only our server's secret key may call them.
-- =====================================================================

create table private.terms_acceptances (
  id              uuid primary key default gen_random_uuid(),
  -- Empty while a sign-up waits for the click in the confirmation email, and
  -- again after the account is deleted (the record itself stays as proof).
  user_id         uuid references auth.users (id) on delete set null,
  email           text not null check (length(email) between 3 and 320),
  -- sign_up: the box on the create-account form.
  -- sign_in: the "accept our Terms" page after signing in (also every new
  --          Google account, which skips that form).
  source          text not null check (source in ('sign_up', 'sign_in')),
  terms_version   text not null check (length(terms_version) between 1 and 100),
  privacy_version text not null check (length(privacy_version) between 1 and 100),
  -- The exact words the person saw next to the box.
  checkbox_text   text not null check (length(checkbox_text) between 1 and 2000),
  ip              inet,
  user_agent      text check (length(user_agent) <= 400),
  accepted_at     timestamptz not null default now(),
  -- When the email was proved to be theirs (by the emailed link, Google, ...).
  verified_at     timestamptz
);
create index terms_acceptances_user_idx on private.terms_acceptances (user_id, accepted_at desc);

revoke all on private.terms_acceptances from public, anon, authenticated, service_role;
alter table private.terms_acceptances enable row level security;

-- Every row also leaves an entry in the 7-year log, without the personal parts.
create trigger audit after insert or update or delete on private.terms_acceptances
  for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('terms_acceptances', 'email'),
  ('terms_acceptances', 'ip'),
  ('terms_acceptances', 'user_agent');

-- ---------------------------------------------------------------------
-- 1. Save a tick. Returns the record's id.
--    p_user is empty for a sign-up: there is no account yet, only the email
--    that was typed. For a signed-in person the email comes from their
--    account, never from the caller.
-- ---------------------------------------------------------------------
create function public.terms_accept(
  p_user uuid, p_email text, p_terms_version text, p_privacy_version text,
  p_checkbox_text text, p_ip text, p_user_agent text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
  v_id uuid;
begin
  if p_user is not null then
    select lower(u.email) into v_email from auth.users u where u.id = p_user;
  end if;

  -- Sign-ups that were never finished: the emailed link stopped working long
  -- ago, so nobody can finish them. Cleared here, so they do not pile up.
  delete from private.terms_acceptances
   where user_id is null and verified_at is null and accepted_at < now() - interval '7 days';

  insert into private.terms_acceptances
    (user_id, email, source, terms_version, privacy_version, checkbox_text, ip, user_agent, verified_at)
  values
    (p_user, v_email, case when p_user is null then 'sign_up' else 'sign_in' end,
     p_terms_version, p_privacy_version, p_checkbox_text, p_ip::inet, left(p_user_agent, 400),
     case when p_user is not null then now() end)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Tie a sign-up's tick to the new account. True when it was tied.
--    p_record comes from the account's own settings, which a person can
--    edit, so it only counts when the record is still free AND was made for
--    this same, now confirmed, email address.
-- ---------------------------------------------------------------------
create function public.terms_link_signup(p_user uuid, p_record uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update private.terms_acceptances a
     set user_id = p_user, verified_at = now()
    from auth.users u
   where a.id = p_record
     and a.user_id is null
     and a.verified_at is null
     and u.id = p_user
     and u.email_confirmed_at is not null
     and lower(u.email) = a.email;
  return found;
end;
$$;

revoke all on function public.terms_accept(uuid, text, text, text, text, text, text),
  public.terms_link_signup(uuid, uuid) from public, anon, authenticated;
grant execute on function public.terms_accept(uuid, text, text, text, text, text, text),
  public.terms_link_signup(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------
-- 3. The sign-in token. Supabase Auth runs the hook as supabase_auth_admin,
--    which may read just these three columns.
-- ---------------------------------------------------------------------
grant usage on schema private to supabase_auth_admin;
grant select (user_id, terms_version, accepted_at) on private.terms_acceptances to supabase_auth_admin;
create policy "terms_acceptances: auth server reads for token claims" on private.terms_acceptances
  as permissive for select to supabase_auth_admin using (true);

-- The same hook as in 20261229010000_account_security.sql, plus "terms".
create or replace function public.custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_user uuid := (event ->> 'user_id')::uuid;
  v_role public.staff_role;
  v_has_2fa boolean;
  v_terms text;
begin
  -- The person the token is for. Inactive team members count as non-staff.
  select s.role into v_role
    from public.staff_members s
   where s.user_id = v_user
     and s.active;

  -- A verified authenticator app or security key? (Unfinished setups do not count.)
  select exists (
    select 1 from auth.mfa_factors f
     where f.user_id = v_user
       and f.factor_type in ('totp', 'webauthn')
       and f.status = 'verified'
  ) into v_has_2fa;

  -- The version of the Terms this person accepted last.
  select a.terms_version into v_terms
    from private.terms_acceptances a
   where a.user_id = v_user
   order by a.accepted_at desc
   limit 1;

  -- Add (or replace) only our own claim; every other claim stays as it was.
  return jsonb_set(
    event,
    '{claims,portal}',
    jsonb_build_object(
      'staff_role', v_role,   -- null when not on the team
      'has_2fa', v_has_2fa,
      'terms', v_terms        -- null when never accepted
    )
  );
end;
$$;
