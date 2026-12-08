-- =====================================================================
-- Anyone can create an account
--
-- Rob (December 8, 2026): any visitor may create an account and pick how
-- to sign in (Google, email and password, or an emailed link). Invitations
-- still work, but are no longer the only way in.
--
-- A new account starts as a free LEAD account, exactly like one made from
-- the site chat (capture_finish_lead_signup, migration 20261208001200):
-- a company marked "lead" with the person as its Owner, and a deal in the
-- first CRM column so the team sees them in the leads list.
--
-- What this file adds:
--   1. "signup" as a deal source ("Signed up on the portal").
--   2. public.signup_create_lead(user): called by /auth/callback after the
--      person proved they own their email (link clicked, or Google). It
--      first links anything waiting for that address (site chat, booking)
--      through capture_finish_lead_signup; if nothing was waiting, it makes
--      the lead account from what they typed on the sign-up page.
-- Only the server (service_role) may run it.
-- Tests: tests/db/self-signup.test.ts.
-- =====================================================================

-- 1. The new deal source.
alter table public.deals drop constraint deals_source_check;
alter table public.deals add constraint deals_source_check check (source in (
  'site_chat', 'calculator', 'toolkit', 'newsletter', 'exit_offer', 'referral',
  'new_work_request', 'manual', 'signup'));

-- 2. The lead account for someone who signed up on their own.
create function public.signup_create_lead(p_user uuid) returns uuid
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

  if v_person is not null then
    insert into public.profiles (user_id, display_name) values (p_user, v_person)
    on conflict (user_id) do nothing;
  end if;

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

revoke all on function public.signup_create_lead(uuid) from public, anon, authenticated;
grant execute on function public.signup_create_lead(uuid) to service_role;
