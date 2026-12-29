-- =====================================================================
-- Account > Security: more than one kind of second step (December 2026)
--
-- Until now an authenticator app was the only second step. People can now
-- also add a security key: a USB key, or the device they are on (Face ID,
-- fingerprint, Windows Hello). Supabase Auth stores those in the same
-- auth.mfa_factors table with factor_type = 'webauthn', and names them
-- 'mfa/webauthn' in a sign-in token's "amr" list.
--
-- What this file does, in plain words:
--   1. The sign-in token's "has_2fa" claim counts security keys too, so
--      someone with only a key is asked for it at every sign-in.
--   2. The "was a second step entered in the last 5 minutes?" check (saved
--      logins, recovery codes) accepts a security key as well as an app code.
--   3. account_security_log(): our server writes an audit entry for each
--      security change a person makes (new email, Google connected, ...).
--      After an email change it also updates the copy of a team member's
--      address kept in staff_members, which calendar invites are sent to.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Sign-in token: any verified second step counts
--    (the same function as in 20261208000300_auth_claims.sql, with one
--    changed line: factor_type in ('totp', 'webauthn'))
-- ---------------------------------------------------------------------
create or replace function public.custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_user uuid := (event ->> 'user_id')::uuid;
  v_role public.staff_role;
  v_has_2fa boolean;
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

  -- Add (or replace) only our own claim; every other claim stays as it was.
  return jsonb_set(
    event,
    '{claims,portal}',
    jsonb_build_object(
      'staff_role', v_role,   -- null when not on the team
      'has_2fa', v_has_2fa
    )
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 2. How many seconds ago this sign-in's newest second step was entered
--    (the same function as in 20261208000800_vault_and_runs.sql, which
--    looked at authenticator codes only)
-- ---------------------------------------------------------------------
create or replace function private.two_factor_age_seconds() returns numeric
language sql stable set search_path = ''
as $$
  select extract(epoch from now()) - max((m ->> 'timestamp')::numeric)
    from jsonb_array_elements(
           case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr'
                else '[]'::jsonb end) as m
   where m ->> 'method' in ('totp', 'mfa/totp', 'mfa/webauthn')
     and (m ->> 'timestamp') ~ '^[0-9]{1,12}$'
$$;

-- ---------------------------------------------------------------------
-- 3. Writing down a security change (server only, with the secret key)
--    The server passes the person it identified from their own verified
--    sign-in. Only the changes listed here are accepted. The entry never
--    holds an address, a key or a code.
--    Answers true when an entry was written. Answers false for a Google
--    connection that is already written down: the page Google sends people
--    back to can be opened again, and that is not a new change.
-- ---------------------------------------------------------------------
create function public.account_security_log(p_user uuid, p_change text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_summary text := case p_change
    when 'email_change_asked'  then 'Asked to change their sign-in email'
    when 'email_changed'       then 'Changed their sign-in email'
    when 'google_connected'    then 'Connected Google sign-in'
    when 'google_disconnected' then 'Disconnected Google sign-in'
    when 'password_changed'    then 'Set a new password'
    when 'app_added'           then 'Added an authenticator app'
    when 'app_removed'         then 'Removed an authenticator app'
    when 'key_added'           then 'Added a two-step security key'
    when 'key_removed'         then 'Removed a two-step security key'
    when 'passkey_added'       then 'Added a passkey'
    when 'passkey_removed'     then 'Removed a passkey'
  end;
  v_email text;
  v_addr  record;
begin
  if v_summary is null then
    raise exception 'Unknown security change' using errcode = 'invalid_parameter_value';
  end if;
  select u.email into v_email from auth.users u where u.id = p_user;
  if not found then
    raise exception 'No such person' using errcode = 'invalid_parameter_value';
  end if;

  if p_change = 'google_connected' then
    -- One at a time per person, so two requests at once cannot both write.
    perform pg_advisory_xact_lock(hashtextextended('google_connected:' || p_user::text, 0));
    if exists (
      select 1 from public.audit_log a
       where a.actor_id = p_user and a.action = 'account.google_connected'
         and a.at >= (select max(i.created_at) from auth.identities i
                       where i.user_id = p_user and i.provider = 'google')
    ) then
      return false;
    end if;
  end if;

  -- The team list keeps its own copy of the address; keep it in step.
  if p_change = 'email_changed' and v_email is not null then
    update public.staff_members set email = v_email
     where user_id = p_user and email is distinct from v_email;
  end if;

  select * into v_addr from private.client_address();
  insert into public.audit_log
    (actor_id, actor_email, actor_role, org_id, action, target_table, target_id,
     summary, ip, ip_source, user_agent, details)
  values
    (p_user, v_email,
     coalesce((select s.role::text from public.staff_members s where s.user_id = p_user), 'user'),
     null, 'account.' || p_change, 'account', p_user::text,
     v_summary, v_addr.ip, v_addr.source,
     left(private.request_header('user-agent'), 400), '{}'::jsonb);
  return true;
end;
$$;
revoke all on function public.account_security_log(uuid, text) from public, anon, authenticated;
grant execute on function public.account_security_log(uuid, text) to service_role;
