-- The portal greets people by name ("Welcome, Pat"). Until now the name was
-- only saved for a brand-new sign-up. Someone who already had a call or a chat
-- waiting for them was linked to that and skipped the step, so the portal
-- greeted them by their email address instead.
--
-- Now the name is saved first, in every case. signup_create_lead runs after
-- each sign-in with Google or an emailed link (src/app/auth/callback), so
-- accounts made before this change get their name at the next such sign-in.

-- Saves a client's name, if the portal does not have one yet. It takes the
-- name on the account (from Google, or typed on the sign-up page), else the
-- name they gave when they booked a call. A name already saved is never changed.
create function private.save_signup_name(p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
  v_meta  jsonb;
  v_name  text;
begin
  select lower(u.email), coalesce(u.raw_user_meta_data, '{}'::jsonb) into v_email, v_meta
    from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
  -- Nothing for unknown or unconfirmed addresses, team members (their name is
  -- on the team list), and anyone who has a profile already.
  if v_email is null
     or exists (select 1 from public.staff_members s where s.user_id = p_user)
     or exists (select 1 from public.profiles p where p.user_id = p_user) then
    return;
  end if;

  v_name := coalesce(
    nullif(btrim(v_meta ->> 'full_name'), ''),
    nullif(btrim(v_meta ->> 'name'), ''),
    (select nullif(btrim(b.attendee_name), '') from public.bookings b
      where lower(b.attendee_email) = v_email
      order by b.created_at desc limit 1));
  if v_name is not null then
    insert into public.profiles (user_id, display_name) values (p_user, left(v_name, 120))
    on conflict (user_id) do nothing;
  end if;
end;
$$;
revoke all on function private.save_signup_name(uuid) from public, anon, authenticated, service_role;

-- The same function as in 20261208002200_self_signup.sql, with one change:
-- the name is saved at the start, not only for a brand-new lead.
create or replace function public.signup_create_lead(p_user uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email     text;
  v_confirmed timestamptz;
  v_meta      jsonb;
  v_person    text;
  v_name      text;
  v_org       uuid;
  v_stage     uuid;
  v_deal      uuid;
begin
  -- The person's name comes first, whichever way their account is made below.
  perform private.save_signup_name(p_user);

  -- Something waiting from the website (chat plan, booking)? That path names
  -- the company and links everything. It returns null when nothing waits.
  v_org := public.capture_finish_lead_signup(p_user);
  if v_org is not null then return v_org; end if;

  -- One run at a time per person, so a double click cannot make two companies.
  perform pg_advisory_xact_lock(hashtextextended('signup_create_lead:' || p_user::text, 0));

  select lower(u.email), u.email_confirmed_at, coalesce(u.raw_user_meta_data, '{}'::jsonb)
    into v_email, v_confirmed, v_meta
    from auth.users u where u.id = p_user;
  -- Nothing for: unknown or unconfirmed addresses, team members, and anyone
  -- who already belongs (or once belonged) to a company.
  if v_email is null or v_confirmed is null
     or exists (select 1 from public.staff_members s where s.user_id = p_user)
     or exists (select 1 from public.org_members m where m.user_id = p_user) then
    return null;
  end if;

  -- The person's name: typed on the sign-up page ("full_name"), or from
  -- Google ("full_name" or "name").
  v_person := left(nullif(btrim(coalesce(v_meta ->> 'full_name', v_meta ->> 'name', '')), ''), 120);
  -- The company: as typed, else the person's name, else the email address.
  -- The team renames it after the Clarity Session.
  v_name := left(coalesce(nullif(btrim(coalesce(v_meta ->> 'company', '')), ''), v_person, v_email), 200);

  insert into public.organizations (name, status) values (v_name, 'lead') returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, p_user, 'owner');

  select id into v_stage from public.pipeline_stages where key = 'new_lead';
  if v_stage is null then   -- an admin renamed the columns: use the first open one
    select id into v_stage from public.pipeline_stages where outcome = 'open' order by position limit 1;
  end if;
  insert into public.deals (org_id, stage_id, kind, title, source)
  values (v_org, v_stage, 'lead', v_name, 'signup')
  returning id into v_deal;
  insert into public.crm_activities (deal_id, org_id, kind, body)
  values (v_deal, v_org, 'note', 'Free lead account created: the visitor signed up on the portal.');

  perform private.write_audit('signup.lead_account', v_org, 'organizations', v_org::text,
    'Free lead account created after the visitor signed up', '{}'::jsonb);
  return v_org;
end;
$$;
