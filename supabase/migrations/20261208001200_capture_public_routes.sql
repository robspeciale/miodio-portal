-- =====================================================================
-- Public capture routes and the Cal.com webhook (stage 1)
--
-- The marketing site (miodiollc.com) posts to a few public routes on the
-- portal: newsletter signup, "email me my results" from the cost
-- calculator, and "email me my plan". Cal.com posts booking webhooks.
-- Nobody is signed in on any of these calls, so the portal's server uses
-- the secret key (role service_role). This file gives that server a few
-- small, narrow database functions instead of broad table rights, so each
-- job happens in one step (all or nothing) and can be tested here:
--
--   public.capture_rate_limit         counts requests per visitor (per IP)
--   public.capture_subscribe          adds a newsletter contact with consent
--   public.capture_attach_plan_email  puts the visitor's email on their chat
--   public.capture_finish_lead_signup after the email is confirmed: creates
--                                     the free lead account (organization
--                                     marked lead, deal in the CRM)
--   public.capture_record_booking     saves a Cal.com booking, links it to
--                                     the lead, and alerts the deal's owner
--
-- Only service_role (the server) may run them. Browsers cannot.
-- The tables they write already have the audit trigger, so every change
-- lands in the audit log; the chat (intake_sessions) has none by design,
-- so its milestones are logged here with private.write_audit.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Rate limits that work on serverless
--    Vercel runs many short-lived copies of the server, so a counter in
--    memory would be forgotten between requests. The count lives here.
--    Kept in the private schema: never reachable through the data API.
-- ---------------------------------------------------------------------
create table private.rate_limit_hits (
  bucket       text not null check (bucket ~ '^[a-z_]{1,40}$'),     -- which route, e.g. "subscribe"
  key_hash     text not null check (key_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the IP (never the IP itself)
  window_start timestamptz not null,                                -- start of the time window
  hits         int not null default 1,
  primary key (bucket, key_hash, window_start)
);
create index rate_limit_hits_window_idx on private.rate_limit_hits (window_start);
alter table private.rate_limit_hits enable row level security;   -- no policies: nobody but the owner
revoke all on private.rate_limit_hits from public, anon, authenticated, service_role;

-- Counts one request and answers: is this visitor still under the limit?
-- A fixed window: at most p_limit requests per p_window_seconds. Old windows
-- (over a day) are cleared on every call, so the table stays small.
create function public.capture_rate_limit(
  p_bucket text, p_key_hash text, p_limit int, p_window_seconds int
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_window timestamptz;
  v_hits   int;
begin
  if p_limit is null or p_limit < 1 or p_window_seconds is null
     or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Bad rate limit settings' using errcode = 'invalid_parameter_value';
  end if;
  -- Every request in the same stretch of p_window_seconds shares one row.
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into private.rate_limit_hits as r (bucket, key_hash, window_start)
  values (p_bucket, p_key_hash, v_window)
  on conflict (bucket, key_hash, window_start) do update set hits = r.hits + 1
  returning r.hits into v_hits;

  delete from private.rate_limit_hits where window_start < now() - interval '1 day';
  return v_hits <= p_limit;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Small shared pieces
-- ---------------------------------------------------------------------

-- The same email rule as the subscribers table: lower case, one @, a dot
-- after it, no spaces, at most 320 characters.
create function private.capture_email_ok(p_email text) returns boolean
language sql immutable set search_path = ''
as $$
  select p_email is not null and p_email = lower(p_email) and length(p_email) <= 320
     and p_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
$$;

-- The note the deal's owner sees for a held Clarity Session (the stage 1
-- "alert"): the team sends the payment link by hand, then confirms or
-- declines the booking from the leads list. Times are written in UTC.
create function private.capture_held_note(p_starts timestamptz) returns text
language sql stable set search_path = ''
as $$
  select 'Clarity Session requested for '
      || to_char(p_starts at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC and held. '
      || 'Send the payment link by hand, then confirm or decline the booking in the leads list.'
$$;

-- The deal a booking note goes on: the newest open deal of the
-- organization, or else its newest deal of any kind. Null if it has none.
create function private.capture_deal_for(p_org uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select d.id
    from public.deals d
    join public.pipeline_stages s on s.id = d.stage_id
   where d.org_id = p_org
   order by (s.outcome = 'open') desc, d.created_at desc
   limit 1
$$;

-- ---------------------------------------------------------------------
-- 3. Newsletter signup
--    Called only after the server checked the consent box was ticked.
--    New address: saved as subscribed with the consent record (wording
--    version, time, IP). Unsubscribed before: subscribed again with the
--    new consent. Already subscribed, bounced or complained: left alone
--    (a bounce or complaint must not be undone by a form).
--    The caller always tells the visitor "done", so the form never reveals
--    whether an address was already on the list.
-- ---------------------------------------------------------------------
create function public.capture_subscribe(
  p_email text, p_source text, p_consent_version text, p_ip inet
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
begin
  if not private.capture_email_ok(p_email) then
    raise exception 'Bad email' using errcode = 'invalid_parameter_value';
  end if;
  if p_consent_version is null or p_consent_version !~ '^[A-Za-z0-9._-]{1,50}$' then
    raise exception 'Bad consent version' using errcode = 'invalid_parameter_value';
  end if;

  select status into v_status from public.subscribers where email = p_email for update;
  if not found then
    -- "on conflict do nothing": two signups at the same moment cannot fail.
    insert into public.subscribers (email, source, status, consent_version, consented_at, consent_ip)
    values (p_email, p_source, 'subscribed', p_consent_version, now(), p_ip)
    on conflict (email) do nothing;
  elsif v_status = 'unsubscribed' then
    update public.subscribers
       set status = 'subscribed', source = p_source, consent_version = p_consent_version,
           consented_at = now(), consent_ip = p_ip, unsubscribed_at = null
     where email = p_email;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. "Email me my plan"
--    Puts the visitor's email on their chat (found by the chat's id or the
--    plan's id, which only the visitor's browser knows) and marks the chat
--    finished. Answers:
--      'pending'        saved; the server now emails the account link
--      'already_linked' the chat already belongs to an account: nothing done
--      'not_found'      no such chat or plan (or the two ids do not match)
-- ---------------------------------------------------------------------
create function public.capture_attach_plan_email(p_session uuid, p_plan uuid, p_email text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_session uuid := p_session;
  v_plan_session uuid;
  v_org uuid;
begin
  if not private.capture_email_ok(p_email) then
    raise exception 'Bad email' using errcode = 'invalid_parameter_value';
  end if;
  if p_plan is not null then
    select intake_session_id into v_plan_session from public.live_plans where id = p_plan;
    if v_plan_session is null or (p_session is not null and p_session <> v_plan_session) then
      return 'not_found';
    end if;
    v_session := v_plan_session;
  end if;
  if v_session is null then
    return 'not_found';
  end if;

  select org_id into v_org from public.intake_sessions where id = v_session for update;
  if not found then
    return 'not_found';
  end if;
  if v_org is not null then
    return 'already_linked';
  end if;

  update public.intake_sessions
     set email = p_email,
         status = case when status = 'in_progress' then 'finished' else status end,
         last_activity_at = now()
   where id = v_session;

  -- intake_sessions has no audit trigger (see 20261208000500), so log the milestone.
  perform private.write_audit('intake_sessions.email_given', null, 'intake_sessions', v_session::text,
    'A visitor asked for their plan by email', '{}'::jsonb);
  return 'pending';
end;
$$;

-- ---------------------------------------------------------------------
-- 5. The free lead account
--    Run by the portal's /auth/callback right after a person proved they
--    own their email address (they clicked the emailed link). If that
--    address has a chat or a booking waiting for an account, this creates:
--      * an organization marked lead, with the person as its Owner,
--      * the links from the chat, Live plan, bookings and saved calculator
--        results to that organization,
--      * a deal in the CRM ("New lead", or "Session booked" when a
--        Clarity Session is held or confirmed), owned by the session's host
--        when Cal.com named one,
--      * notes on the deal, including the held-booking alert.
--    Nothing happens for team members, for people who already belong to an
--    organization, or when nothing is waiting. Safe to run twice.
--    Returns the new organization's id, or null when nothing was done.
-- ---------------------------------------------------------------------
create function public.capture_finish_lead_signup(p_user uuid) returns uuid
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

  -- Is anything waiting for this address?
  select s.id into v_session from public.intake_sessions s
   where lower(s.email) = v_email and s.org_id is null
   order by s.created_at desc limit 1;
  if v_session is null and not exists (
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

  insert into public.organizations (name, status) values (v_name, 'lead') returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, p_user, 'owner');

  -- Link everything that was waiting for this address.
  update public.intake_sessions
     set org_id = v_org, user_id = coalesce(user_id, p_user), email_confirmed_at = now()
   where lower(email) = v_email and org_id is null;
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

  insert into public.deals (org_id, stage_id, kind, title, source, owner_id, intake_session_id)
  values (v_org, v_stage, 'lead', v_name,
          case when v_session is not null then 'site_chat' else 'manual' end,
          v_owner, v_session)
  returning id into v_deal;

  insert into public.crm_activities (deal_id, org_id, kind, body)
  values (v_deal, v_org, 'note',
          'Free lead account created: the visitor confirmed their email address.');
  -- The stage 1 alert for each held Clarity Session.
  for b in select bk.starts_at from public.bookings bk
            where bk.org_id = v_org and bk.status = 'held'
              and bk.booking_type in ('clarity_remote', 'clarity_onsite')
            order by bk.starts_at loop
    insert into public.crm_activities (deal_id, org_id, kind, body)
    values (v_deal, v_org, 'note', private.capture_held_note(b.starts_at));
  end loop;

  perform private.write_audit('capture.lead_account', v_org, 'organizations', v_org::text,
    'Free lead account created after the email was confirmed', '{}'::jsonb);
  return v_org;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Cal.com bookings
--    Called by the webhook route after it checked Cal.com's signature.
--    p_trigger is Cal.com's event name:
--      BOOKING_CREATED, BOOKING_REQUESTED  a new booking (a Clarity Session
--                                          starts "held"; a kickoff is
--                                          "confirmed" at once)
--      BOOKING_RESCHEDULED                 new times (p_previous_uid is the
--                                          booking it replaces)
--      BOOKING_CANCELLED, BOOKING_REJECTED a held booking is "released", a
--                                          confirmed one "cancelled"
--    The attendee's email links the booking to their organization when
--    they already have an account. Each change adds a note on the deal.
--    Each event is processed once: a repeated delivery changes nothing
--    (result 'duplicate').
--    Returns {"result", "booking_id", "org_id", "needs_account"}.
--    needs_account is true for a new Clarity Session from someone with no
--    account: the server then emails them a link to set one up, and
--    capture_finish_lead_signup links the booking once they confirm.
-- ---------------------------------------------------------------------
create function public.capture_record_booking(
  p_trigger text, p_uid text, p_previous_uid text, p_booking_type text, p_event_type_id text,
  p_starts timestamptz, p_ends timestamptz, p_attendee_name text, p_attendee_email text,
  p_host_email text, p_host_name text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_org     uuid;
  v_host    uuid;
  v_deal    uuid;
  v_stage   uuid;
  v_new_lead uuid;
  v_status  text;
  v_email   text := lower(p_attendee_email);
  v_clarity boolean := p_booking_type in ('clarity_remote', 'clarity_onsite');
  v_when    text := to_char(p_starts at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC';
  v_result  text;
begin
  if p_trigger not in ('BOOKING_CREATED', 'BOOKING_REQUESTED', 'BOOKING_RESCHEDULED',
                       'BOOKING_CANCELLED', 'BOOKING_REJECTED') then
    raise exception 'Unknown booking event' using errcode = 'invalid_parameter_value';
  end if;

  -- Cancelled or rejected: find the booking and end it.
  if p_trigger in ('BOOKING_CANCELLED', 'BOOKING_REJECTED') then
    select * into v_booking from public.bookings where cal_booking_uid = p_uid for update;
    if not found then
      return jsonb_build_object('result', 'ignored', 'needs_account', false);
    end if;
    if v_booking.status not in ('held', 'confirmed') then
      return jsonb_build_object('result', 'duplicate', 'booking_id', v_booking.id,
                                'org_id', v_booking.org_id, 'needs_account', false);
    end if;
    v_status := case v_booking.status when 'held' then 'released' else 'cancelled' end;
    update public.bookings set status = v_status where id = v_booking.id;
    v_deal := private.capture_deal_for(v_booking.org_id);
    if v_deal is not null then
      insert into public.crm_activities (deal_id, org_id, kind, body)
      values (v_deal, v_booking.org_id, 'note',
              'Cal.com booking for ' || to_char(v_booking.starts_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI')
              || ' UTC was cancelled (' || v_status || ').');
    end if;
    return jsonb_build_object('result', 'cancelled', 'booking_id', v_booking.id,
                              'org_id', v_booking.org_id, 'needs_account', false);
  end if;

  -- The rest needs real times and an attendee.
  if p_starts is null or p_ends is null or p_ends <= p_starts
     or p_booking_type not in ('clarity_remote', 'clarity_onsite', 'kickoff')
     or not private.capture_email_ok(v_email) then
    raise exception 'Bad booking details' using errcode = 'invalid_parameter_value';
  end if;

  -- The host, when Cal.com's organizer is an active team member.
  select s.user_id into v_host from public.staff_members s
   where s.active and lower(s.email) = lower(p_host_email);

  -- Rescheduled: move the booking it replaces (or, on a repeated delivery,
  -- find it under its new uid). Unknown to us: save it as a new booking.
  if p_trigger = 'BOOKING_RESCHEDULED' then
    select * into v_booking from public.bookings
     where cal_booking_uid in (p_uid, p_previous_uid)
     order by (cal_booking_uid = p_uid) desc limit 1 for update;
    if found then
      if v_booking.cal_booking_uid = p_uid and v_booking.starts_at = p_starts and v_booking.ends_at = p_ends then
        return jsonb_build_object('result', 'duplicate', 'booking_id', v_booking.id,
                                  'org_id', v_booking.org_id, 'needs_account', false);
      end if;
      update public.bookings
         set cal_booking_uid = p_uid, starts_at = p_starts, ends_at = p_ends,
             host_id = coalesce(v_host, host_id), host_name = coalesce(p_host_name, host_name)
       where id = v_booking.id;
      v_deal := private.capture_deal_for(v_booking.org_id);
      if v_deal is not null then
        insert into public.crm_activities (deal_id, org_id, kind, body)
        values (v_deal, v_booking.org_id, 'note', 'Cal.com booking moved to ' || v_when || '.');
      end if;
      return jsonb_build_object('result', 'rescheduled', 'booking_id', v_booking.id,
                                'org_id', v_booking.org_id, 'needs_account', false);
    end if;
  end if;

  -- New booking. A repeated delivery (same uid) changes nothing.
  if exists (select 1 from public.bookings where cal_booking_uid = p_uid) then
    select * into v_booking from public.bookings where cal_booking_uid = p_uid;
    return jsonb_build_object('result', 'duplicate', 'booking_id', v_booking.id,
                              'org_id', v_booking.org_id, 'needs_account', false);
  end if;

  -- The attendee's organization, when they already have an account.
  select m.org_id into v_org
    from auth.users u
    join public.org_members m on m.user_id = u.id and m.status = 'active'
    join public.organizations o on o.id = m.org_id
   where lower(u.email) = v_email
   order by o.last_activity_at desc
   limit 1;

  insert into public.bookings (org_id, booking_type, cal_booking_uid, cal_event_type_id, starts_at, ends_at,
                               attendee_name, attendee_email, host_id, host_name, status)
  values (v_org, p_booking_type, p_uid, p_event_type_id, p_starts, p_ends,
          left(p_attendee_name, 200), v_email, v_host, left(p_host_name, 200),
          case when v_clarity then 'held' else 'confirmed' end)
  returning * into v_booking;
  v_result := 'created';

  if v_org is not null then
    v_deal := private.capture_deal_for(v_org);
    if v_clarity then
      select id into v_stage from public.pipeline_stages where key = 'session_booked';
      select id into v_new_lead from public.pipeline_stages where key = 'new_lead';
      -- A Clarity Session needs an open deal for its alert: make one if the
      -- lead has none open, owned by the session's host.
      if v_deal is null or not exists (select 1 from public.deals d join public.pipeline_stages s
                                        on s.id = d.stage_id where d.id = v_deal and s.outcome = 'open') then
        insert into public.deals (org_id, stage_id, kind, title, source, owner_id)
        values (v_org, coalesce(v_stage, v_new_lead), 'lead',
                (select left(o.name, 200) from public.organizations o where o.id = v_org),
                'manual', v_host)
        returning id into v_deal;
      elsif v_stage is not null then
        -- Still in "New lead": move it to "Session booked" (the stage change
        -- is logged on the deal by its own trigger).
        update public.deals set stage_id = v_stage where id = v_deal and stage_id = v_new_lead;
      end if;
      insert into public.crm_activities (deal_id, org_id, kind, body)
      values (v_deal, v_org, 'note', private.capture_held_note(p_starts));
    elsif v_deal is not null then
      insert into public.crm_activities (deal_id, org_id, kind, body)
      values (v_deal, v_org, 'note', 'Kickoff booked for ' || v_when || '.');
    end if;
  end if;

  return jsonb_build_object('result', v_result, 'booking_id', v_booking.id, 'org_id', v_org,
                            'needs_account', v_org is null and v_clarity);
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Rights: only the server (service_role) may run these. Postgres lets
--    everyone run a new function unless told otherwise, so take that away.
-- ---------------------------------------------------------------------
revoke all on function
  public.capture_rate_limit(text, text, int, int),
  public.capture_subscribe(text, text, text, inet),
  public.capture_attach_plan_email(uuid, uuid, text),
  public.capture_finish_lead_signup(uuid),
  public.capture_record_booking(text, text, text, text, text, timestamptz, timestamptz, text, text, text, text),
  private.capture_email_ok(text),
  private.capture_held_note(timestamptz),
  private.capture_deal_for(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.capture_rate_limit(text, text, int, int),
  public.capture_subscribe(text, text, text, inet),
  public.capture_attach_plan_email(uuid, uuid, text),
  public.capture_finish_lead_signup(uuid),
  public.capture_record_booking(text, text, text, text, text, timestamptz, timestamptz, text, text, text, text)
  to service_role;
