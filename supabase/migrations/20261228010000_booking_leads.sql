-- Everyone who books a free plan review is a lead right away, and joins that
-- lead when the team invites them (Rob, 2026-12-27).
--
-- Before: a visitor's call belonged to no company until they accepted a portal
-- invitation that was emailed at once. Now nobody gets that email. The booking
-- itself makes a lead company with no people in it yet, with a deal, and the
-- team sends the invitation when they want to.
--
-- What this file sets up:
--   1. bookings.made_lead               this booking made its lead company
--   2. private.waiting_lead             the lead that waits for an email address
--      private.lead_of_booking          finds or makes the lead of a new call
--   3. public.calendar_record_call      saves a call booked on /book
--      public.intake_plan_review_save   the same as before, for the chat
--   4. public.capture_finish_lead_signup (private.finish_lead_signup) the same as before, but a person
--      whose lead is already waiting joins it (no second company)
--      public.accept_invitation         the same as before, and links the rest
--   5. public.my_plan                   "Your plan" for the client's home page
--
-- Apply this BEFORE the code that comes with it. The older code keeps working.
-- Tests: tests/db/booking-leads.test.ts.

-- ---------------------------------------------------------------------
-- 1. Which booking made the company
--    A waiting lead belongs to the address of THAT booking alone. A later
--    booking under another address does not open the company to it.
-- ---------------------------------------------------------------------
alter table public.bookings add column made_lead boolean not null default false;

-- ---------------------------------------------------------------------
-- 2. The waiting lead
-- ---------------------------------------------------------------------

-- One at a time per email address, so two bookings (or a booking and a
-- sign-up) in the same second cannot make two companies.
create function private.lead_email_lock(p_email text) returns void
language sql security definer set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('lead_email:' || lower(p_email), 0)) $$;

-- The lead made by a booking under this address that nobody has joined yet.
create function private.waiting_lead(p_email text) returns uuid
language sql stable security definer set search_path = ''
as $$
  select o.id
    from public.bookings b
    join public.organizations o on o.id = b.org_id and o.status = 'lead'
   where b.made_lead and lower(b.attendee_email) = lower(p_email)
     and not exists (select 1 from public.org_members m where m.org_id = o.id)
   order by b.created_at desc
   limit 1
$$;

-- The lead of a call that belongs to no company yet: the waiting one, else a
-- new one. Null when the call has a company, or is a team member's own test.
-- The caller holds lead_email_lock since before it looked for a company.
create function private.lead_of_booking(p_booking uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_lead    uuid;
  v_new     boolean;
begin
  select * into v_booking from public.bookings where id = p_booking for update;
  if v_booking.org_id is not null or v_booking.booking_type <> 'plan_review' or v_booking.attendee_email is null
     or exists (select 1 from public.staff_members s where s.active and lower(s.email) = lower(v_booking.attendee_email)) then
    return null;
  end if;
  v_lead := private.waiting_lead(v_booking.attendee_email);
  v_new := v_lead is null;
  if v_new then
    insert into public.organizations (name, status)
    values (left(coalesce(nullif(btrim(v_booking.attendee_name), ''), v_booking.attendee_email), 200), 'lead')
    returning id into v_lead;
    perform private.write_audit('booking.lead', v_lead, 'organizations', v_lead::text,
      'A lead was created from a booked plan review', '{}'::jsonb);
  else
    -- They are still interested: the clean-up counts from now.
    update public.organizations set last_activity_at = now() where id = v_lead;
  end if;
  update public.bookings set org_id = v_lead, made_lead = v_new where id = p_booking;
  perform private.plan_review_on_deal(v_lead, v_booking.starts_at, v_booking.host_id);
  return v_lead;
end;
$$;
revoke all on function private.lead_email_lock(text), private.waiting_lead(text), private.lead_of_booking(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Saving a call
-- ---------------------------------------------------------------------

-- A plan review booked on the booking page (/book), or on Cal.com without a
-- chat. Returns {"booking_id", "org_id"}.
create function public.calendar_record_call(
  p_uid text, p_event_type_id text, p_starts timestamptz, p_ends timestamptz,
  p_name text, p_email text, p_host_email text, p_host_name text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_saved jsonb;
  v_lead  uuid;
begin
  -- Before looking for their company: a sign-up in the same second is either
  -- finished (and found) or waits for this booking.
  perform private.lead_email_lock(p_email);
  v_saved := public.capture_record_booking('BOOKING_CREATED', p_uid, null, 'plan_review', p_event_type_id,
    p_starts, p_ends, p_name, p_email, p_host_email, p_host_name);
  v_lead := private.lead_of_booking((v_saved ->> 'booking_id')::uuid);
  return jsonb_build_object('booking_id', v_saved ->> 'booking_id',
                            'org_id', coalesce(v_lead::text, v_saved ->> 'org_id'));
end;
$$;
revoke all on function public.calendar_record_call(text, text, timestamptz, timestamptz, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.calendar_record_call(text, text, timestamptz, timestamptz, text, text, text, text)
  to service_role;

-- A call booked in the chat (see 20261223190000, section 5). New: the lead.
create or replace function public.intake_plan_review_save(
  p_session uuid, p_user uuid, p_uid text, p_event_type_id text, p_starts timestamptz, p_ends timestamptz,
  p_name text, p_email text, p_host_email text, p_host_name text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_session public.intake_sessions;
  v_saved   jsonb;
  v_booking public.bookings;
  v_lead    uuid;
begin
  perform private.lead_email_lock(p_email);   -- first, see calendar_record_call
  select * into v_session from public.intake_sessions where id = p_session for update;
  if not found or p_user is null or v_session.user_id is distinct from p_user then
    raise exception 'Not this visitor''s chat' using errcode = 'insufficient_privilege';
  end if;
  v_saved := public.capture_record_booking('BOOKING_CREATED', p_uid, null, 'plan_review', p_event_type_id,
    p_starts, p_ends, p_name, p_email, p_host_email, p_host_name);
  select * into v_booking from public.bookings where id = (v_saved ->> 'booking_id')::uuid for update;

  if v_booking.org_id is null and v_session.org_id is not null then
    -- The chat's company is known although this email address is new to us.
    update public.bookings set org_id = v_session.org_id, intake_session_id = p_session where id = v_booking.id;
    perform private.plan_review_on_deal(v_session.org_id, p_starts, v_booking.host_id);
  else
    update public.bookings set intake_session_id = p_session where id = v_booking.id;
  end if;
  if v_session.org_id is null then
    -- Their address stays on the chat, so confirming it later links whatever is not linked yet.
    if v_booking.org_id is null then
      update public.intake_sessions
         set email = lower(p_email), last_activity_at = now(),
             status = case when status = 'in_progress' then 'finished' else status end
       where id = p_session;
    end if;
    v_lead := private.lead_of_booking(v_booking.id);
    -- The chat goes to the lead only when this very booking made it, or an
    -- earlier chat of the same visitor is there. Anyone can type someone
    -- else's address, and must not get into that person's company with it.
    if v_lead is not null and (
         exists (select 1 from public.bookings b where b.id = v_booking.id and b.made_lead)
         or exists (select 1 from public.intake_sessions s where s.org_id = v_lead and s.user_id = p_user)) then
      update public.intake_sessions set org_id = v_lead where id = p_session;
      update public.live_plans set org_id = v_lead, updated_at = now() where intake_session_id = p_session and org_id is null;
      update public.deals set intake_session_id = p_session
       where id = private.capture_deal_for(v_lead) and intake_session_id is null;
    end if;
  end if;
  return jsonb_build_object(
    'booking_id', v_booking.id,
    'org_id', coalesce(v_booking.org_id, v_session.org_id, v_lead),
    'needs_account', (v_saved ->> 'needs_account')::boolean and v_session.org_id is null and v_lead is null);
end;
$$;

-- ---------------------------------------------------------------------
-- 4. The person arrives
-- ---------------------------------------------------------------------

-- They proved they own their address (see 20261208001200, section 5).
-- p_role: Owner when they sign up on their own, else the invitation's role.
create function private.finish_lead_signup(p_user uuid, p_role public.client_role) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email   text;
  v_org     uuid;
  v_stage   uuid;
  v_deal    uuid;
  v_session uuid;
  v_owner   uuid;
  v_name    text;
  v_booked  boolean;
  v_waiting boolean;
  b         record;
begin
  -- One run at a time per person, so a double click cannot make two companies.
  perform pg_advisory_xact_lock(hashtextextended('capture_finish_lead_signup:' || p_user::text, 0));

  select lower(u.email) into v_email from auth.users u where u.id = p_user;
  if v_email is null
     or exists (select 1 from public.staff_members s where s.user_id = p_user)
     or exists (select 1 from public.org_members m where m.user_id = p_user) then
    return null;
  end if;

  -- Booking a plan review already made a lead for this address? Then this
  -- person joins it, instead of getting a second company.
  perform private.lead_email_lock(v_email);
  v_org := private.waiting_lead(v_email);
  v_waiting := v_org is not null;

  -- Is anything waiting for this address?
  select s.id into v_session from public.intake_sessions s
   where lower(s.email) = v_email and s.org_id is null
   order by s.created_at desc limit 1;
  if not v_waiting and v_session is null and not exists (
       select 1 from public.bookings bk where lower(bk.attendee_email) = v_email and bk.org_id is null) then
    return null;
  end if;

  -- The company name: the name given in a booking, else the email address.
  -- The team renames it after the Clarity Session.
  select left(coalesce(
           (select bk.attendee_name from public.bookings bk
             where lower(bk.attendee_email) = v_email and bk.org_id is null
             order by bk.created_at desc limit 1),
           v_email), 200)
    into v_name;

  if not v_waiting then
    insert into public.organizations (name, status) values (v_name, 'lead') returning id into v_org;
  end if;
  insert into public.org_members (org_id, user_id, role) values (v_org, p_user, p_role);

  -- Link everything that was waiting for this address.
  update public.intake_sessions
     set org_id = v_org, user_id = coalesce(user_id, p_user), email_confirmed_at = now()
   where lower(email) = v_email and org_id is null;
  -- The chat that made this lead is linked already: its address is now proven.
  update public.intake_sessions set email_confirmed_at = now()
   where org_id = v_org and lower(email) = v_email and email_confirmed_at is null;
  update public.live_plans p
     set org_id = v_org, user_id = coalesce(p.user_id, p_user), updated_at = now()
   where p.org_id is null
     and p.intake_session_id in (select s.id from public.intake_sessions s where s.org_id = v_org);
  update public.bookings
     set org_id = v_org
   where lower(attendee_email) = v_email and org_id is null;
  update public.calculator_results
     set org_id = v_org, user_id = coalesce(user_id, p_user)
   where lower(email) = v_email and org_id is null;

  -- A lead that was already there has its deal: only the note is new.
  if v_waiting then
    v_deal := private.capture_deal_for(v_org);
  end if;

  -- The deal: owned by the host of the newest live booking, if Cal.com named a team member.
  select bk.host_id into v_owner from public.bookings bk
   where bk.org_id = v_org and bk.status in ('held', 'confirmed') and bk.host_id is not null
   order by bk.created_at desc limit 1;
  v_booked := exists (select 1 from public.bookings bk
                       where bk.org_id = v_org and bk.status in ('held', 'confirmed'));
  select id into v_stage from public.pipeline_stages
   where key = case when v_booked then 'session_booked' else 'new_lead' end;
  if v_stage is null then   -- an admin renamed the columns: use the first open one
    select id into v_stage from public.pipeline_stages where outcome = 'open' order by position limit 1;
  end if;

  if v_deal is null then
    insert into public.deals (org_id, stage_id, kind, title, source, owner_id, intake_session_id)
    values (v_org, v_stage, 'lead', v_name,
            case when v_session is not null then 'site_chat' else 'manual' end,
            v_owner, v_session)
    returning id into v_deal;
  end if;

  insert into public.crm_activities (deal_id, org_id, kind, body)
  values (v_deal, v_org, 'note',
          case when v_waiting then 'They confirmed their email address and can sign in to the portal.'
               else 'Free lead account created: the visitor confirmed their email address.' end);
  -- The stage 1 alert for each held Clarity Session.
  for b in select bk.starts_at from public.bookings bk
            where bk.org_id = v_org and bk.status = 'held'
              and bk.booking_type in ('clarity_remote', 'clarity_onsite')
            order by bk.starts_at loop
    insert into public.crm_activities (deal_id, org_id, kind, body)
    values (v_deal, v_org, 'note', private.capture_held_note(b.starts_at));
  end loop;

  perform private.write_audit('capture.lead_account', v_org, 'organizations', v_org::text,
    case when v_waiting then 'The person of a waiting lead confirmed their email and joined it'
         else 'Free lead account created after the email was confirmed' end, '{}'::jsonb);
  return v_org;
end;
$$;
revoke all on function private.finish_lead_signup(uuid, public.client_role) from public, anon, authenticated, service_role;

create or replace function public.capture_finish_lead_signup(p_user uuid) returns uuid
language sql security definer set search_path = ''
as $$ select private.finish_lead_signup(p_user, 'owner') $$;

-- They accept the team's invitation (see 20261208000900, section 1).
create or replace function public.accept_invitation(p_token_hash text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_email text;
  v_inv   public.invitations%rowtype;
begin
  select lower(u.email) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;

  select * into v_inv from public.invitations where token_hash = p_token_hash for update;
  -- One message for "unknown", "used", "withdrawn" and "expired": the
  -- invite page explains which, from the server side.
  if v_uid is null or (select private.viewing_org()) is not null or not found
     or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now() then
    raise exception 'This invitation is no longer valid' using errcode = 'insufficient_privilege';
  end if;
  if v_email is null or v_email <> v_inv.email then
    raise exception 'This invitation is for a different email address' using errcode = 'insufficient_privilege';
  end if;

  if v_inv.org_id is not null then
    -- The lead that was waiting for exactly this person: also link their other
    -- chats and calls, and note it on the deal.
    if v_inv.org_id = private.waiting_lead(v_email) then
      perform private.finish_lead_signup(v_uid, v_inv.client_role);
    end if;
    -- Join the company. Someone who was removed comes back; an existing
    -- Owner is never lowered to Member by an invite.
    insert into public.org_members as m (org_id, user_id, role)
    values (v_inv.org_id, v_uid, v_inv.client_role)
    on conflict (org_id, user_id) do update
      set status = 'active',
          role = case when m.status = 'active' and m.role = 'owner'
                      then 'owner'::public.client_role else excluded.role end;
  else
    -- Join the team (the token's "staff role" claim updates at the next refresh).
    insert into public.staff_members (user_id, role, email, full_name)
    values (v_uid, v_inv.staff_role, v_email, v_inv.full_name)
    on conflict (user_id) do update set role = excluded.role, active = true;
  end if;

  -- Their display name, if the inviter gave one and they have none yet.
  if v_inv.full_name is not null then
    insert into public.profiles (user_id, display_name) values (v_uid, v_inv.full_name)
    on conflict (user_id) do nothing;
  end if;

  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = v_inv.id;
  return v_inv.id;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. "Your plan", for the client's home page
--    The newest plan card from a chat that belongs to the company, or that
--    booked one of its calls. Only the card: clients cannot read the chat
--    itself. For people of the company (and a superadmin viewing as them).
--    Returns {"items": [...], "at": when it was shown}, or null.
-- ---------------------------------------------------------------------
create function public.my_plan(p_org uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('items', e.line -> 'plan' -> 'items', 'at', e.line ->> 'at')
    from public.intake_sessions s
    cross join lateral jsonb_array_elements(s.transcript) with ordinality e(line, n)
   where p_org in (select private.my_org_ids())
     and (s.org_id = p_org
          or exists (select 1 from public.bookings b where b.intake_session_id = s.id and b.org_id = p_org))
     and jsonb_typeof(e.line -> 'plan' -> 'items') = 'array'
   order by s.last_activity_at desc, e.n desc
   limit 1
$$;
revoke all on function public.my_plan(uuid) from public, anon, service_role;
grant execute on function public.my_plan(uuid) to authenticated;
