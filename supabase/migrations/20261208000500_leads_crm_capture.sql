-- =====================================================================
-- Leads, CRM and email capture (stage 1)
--
-- What this file sets up, in plain words:
--   * intake_sessions    one site chat (answers, transcript, budget range)
--   * live_plans         the saved Live plan and the visitor's own picks
--   * lead_briefs        the brief for the Clarity Session host (team only)
--   * pipeline_stages    the CRM columns, in order, with won/lost markers
--   * deals              one opportunity per lead or upsell
--   * crm_activities     notes, calls, emails and stage changes on a deal
--   * subscribers        newsletter contacts with their consent record
--   * calculator_results saved cost-calculator results
--   * toolkit_items      free templates, automations and tool links
--   * toolkit_clicks     clicks on toolkit links (affiliate income)
--   * bookings           Cal.com bookings, including held Clarity Sessions
--   * settings           team settings such as approval reminder timing
--
-- Every table has row-level security, explicit grants, the two-factor lock
-- for staff and the read-only lock while viewing as a client.
--
-- Who may see a lead's data ("works on this lead"): a team member with
-- crm.manage for that organization (admins, superadmins, the manager
-- assigned to it), and also an unassigned manager who owns one of its deals
-- or hosts one of its open bookings, because that person has to prepare for
-- the session and confirm or decline it. Managers otherwise see only their
-- own leads (the crm.manage note in the plan).
--
-- Money is whole cents plus a currency code (USD only at launch).
-- Times are timestamptz (stored in UTC).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

-- One site chat. Starts anonymous (a Supabase anonymous sign-in, so the
-- visitor already has a user id), gets an organization once the visitor
-- confirms an email. Only the server writes it, after its Turnstile check.
create table public.intake_sessions (
  id                 uuid primary key default gen_random_uuid(),
  -- The visitor. Kept when the anonymous account becomes a real one, because
  -- Supabase keeps the same user id. Set null if the account is deleted: the
  -- chat belongs to the organization's data, not to the account.
  user_id            uuid references auth.users (id) on delete set null,
  -- Null until the visitor confirms an email and a lead organization exists.
  org_id             uuid references public.organizations (id) on delete cascade,
  status             text not null default 'in_progress'
                       check (status in ('in_progress', 'finished', 'left_early')),
  answers            jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  transcript         jsonb not null default '[]'::jsonb check (jsonb_typeof(transcript) = 'array'),
  -- The budget comfort range in whole cents, for example [300000,600000] for
  -- "$3,000 to $6,000". An open top end means "over this amount".
  budget_range       int8range check (budget_range is null or lower(budget_range) >= 0),
  budget_currency    text not null default 'USD' check (budget_currency = 'USD'),
  referral_code      text check (length(referral_code) <= 64),          -- from ?ref= or typed in the chat
  traffic_source     jsonb not null default '{}'::jsonb                  -- e.g. utm_source, utm_campaign, referrer page
                       check (jsonb_typeof(traffic_source) = 'object'),
  email              text check (length(email) <= 320),                  -- given for "Email me my plan"
  email_confirmed_at timestamptz,          -- null = still anonymous: removed after 90 days (retention)
  created_at         timestamptz not null default now(),
  last_activity_at   timestamptz not null default now()
);
create index intake_sessions_user_idx on public.intake_sessions (user_id);
create index intake_sessions_org_idx  on public.intake_sessions (org_id);

-- The saved Live plan: what the chat recommended, with a reason for each,
-- the alternatives, and the offers the visitor picked.
-- recommendations and alternatives are lists of objects such as
--   {"offer": "ai_fibers", "reason": "You want it built for you"}
-- picks is a list of offer keys taken from those two lists.
create table public.live_plans (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid references auth.users (id) on delete set null,   -- the visitor who owns the picks
  org_id            uuid references public.organizations (id) on delete cascade, -- null while anonymous
  intake_session_id uuid unique references public.intake_sessions (id) on delete set null,
  recommendations   jsonb not null default '[]'::jsonb check (jsonb_typeof(recommendations) = 'array'),
  alternatives      jsonb not null default '[]'::jsonb check (jsonb_typeof(alternatives) = 'array'),
  picks             jsonb not null default '[]'::jsonb check (jsonb_typeof(picks) = 'array'),
  picks_updated_at  timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index live_plans_user_idx on public.live_plans (user_id);
create index live_plans_org_idx  on public.live_plans (org_id);

-- The brief for a Clarity Session host. TEAM ONLY: never readable by the
-- lead or by any client user, not even the Owner. There is deliberately no
-- policy that lets a client read it (it holds the AI's read of the customer).
-- A new brief is a new version (a new row), so rows are never edited.
create table public.lead_briefs (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.organizations (id) on delete cascade,
  intake_session_id uuid references public.intake_sessions (id) on delete set null,
  version           int not null check (version >= 1),
  -- Recommended services with reasons, alternatives, pain points in the
  -- visitor's words, tools in use, questions to ask, budget range, contact
  -- details and the AI's read of the customer.
  brief             jsonb not null check (jsonb_typeof(brief) = 'object'),
  model             text not null check (length(model) between 1 and 200),          -- which AI model wrote it
  prompt_version    text not null check (length(prompt_version) between 1 and 100), -- which instructions it used
  created_at        timestamptz not null default now(),
  unique (org_id, version)                  -- also serves as the org_id index
);

-- The CRM columns, in order. outcome marks the won and lost columns.
create table public.pipeline_stages (
  id         uuid primary key default gen_random_uuid(),
  key        text not null unique check (key ~ '^[a-z_]{1,40}$'),  -- stable name for server code
  name       text not null check (length(name) between 1 and 60),
  position   int not null,
  outcome    text not null default 'open' check (outcome in ('open', 'won', 'lost')),
  created_at timestamptz not null default now(),
  -- Checked at the end of the transaction, so columns can swap places.
  constraint pipeline_stages_position_key unique (position) deferrable initially deferred
);

-- One opportunity per lead or upsell. Every lead is an organization marked
-- lead, so a deal always has an organization.
create table public.deals (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.organizations (id) on delete cascade,
  stage_id          uuid not null references public.pipeline_stages (id) on delete restrict,
  kind              text not null default 'lead' check (kind in ('lead', 'upsell')),
  title             text not null check (length(title) between 1 and 200),
  -- Value: a listed price, or an amount a staff member enters for quoted
  -- work. Null means "no price yet" (shown as "To quote").
  value_cents       bigint check (value_cents >= 0),
  value_kind        text check (value_kind in ('listed', 'entered')),
  currency          text not null default 'USD' check (currency = 'USD'),
  source            text not null check (source in ('site_chat', 'calculator', 'toolkit', 'newsletter',
                      'exit_offer', 'referral', 'new_work_request', 'manual')),
  owner_id          uuid references public.staff_members (user_id) on delete set null,
  next_step         text check (length(next_step) <= 300),
  next_step_due_at  timestamptz,
  intake_session_id uuid references public.intake_sessions (id) on delete set null,
  closed_at         timestamptz,
  created_at        timestamptz not null default now(),
  check ((value_cents is null) = (value_kind is null)),   -- a value always says where it came from
  unique (id, org_id)        -- lets crm_activities check its org_id matches its deal
);
create index deals_org_owner_idx on public.deals (org_id, owner_id);
create index deals_owner_idx     on public.deals (owner_id);
create index deals_stage_idx     on public.deals (stage_id);

-- Notes, calls, emails and stage changes on a deal. A log: added, never
-- changed from the browser. Stage changes are written by a trigger below.
create table public.crm_activities (
  id            uuid primary key default gen_random_uuid(),
  deal_id       uuid not null,
  org_id        uuid not null,
  kind          text not null check (kind in ('note', 'call', 'email', 'stage_change')),
  body          text check (length(body) <= 5000),
  from_stage_id uuid references public.pipeline_stages (id) on delete set null,
  to_stage_id   uuid references public.pipeline_stages (id) on delete set null,
  author_id     uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  foreign key (deal_id, org_id) references public.deals (id, org_id) on delete cascade,
  check (kind = 'stage_change' or body is not null)
);
create index crm_activities_deal_idx on public.crm_activities (deal_id, created_at desc);
create index crm_activities_org_idx  on public.crm_activities (org_id);

-- Newsletter contacts and the proof of consent. When someone unsubscribes,
-- the row is later cut down to address, status and date (a do-not-email
-- list), so the consent columns may then be empty.
create table public.subscribers (
  id                uuid primary key default gen_random_uuid(),
  email             text not null unique check (email = lower(email) and length(email) <= 320
                      and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  source            text not null check (source in ('site_chat', 'live_plan', 'calculator', 'toolkit',
                      'site_footer', 'exit_offer', 'portal')),
  status            text not null default 'subscribed'
                      check (status in ('subscribed', 'unsubscribed', 'bounced', 'complained')),
  consent_version   text check (length(consent_version) <= 50),  -- which wording of the consent box
  consented_at      timestamptz,
  consent_ip        inet,
  resend_contact_id text check (length(resend_contact_id) <= 100),
  unsubscribed_at   timestamptz,
  created_at        timestamptz not null default now(),
  -- A subscribed contact always has its consent record.
  check (status <> 'subscribed' or (consent_version is not null and consented_at is not null))
);

-- Saved cost-calculator inputs and result, for "email me my results".
create table public.calculator_results (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid references auth.users (id) on delete set null,          -- null if signed out
  org_id             uuid references public.organizations (id) on delete cascade, -- set once a lead exists
  email              text check (length(email) <= 320),
  inputs             jsonb not null check (jsonb_typeof(inputs) = 'object'),
  hourly_rate_cents  bigint not null default 7500 check (hourly_rate_cents >= 0),  -- $75 default
  annual_cost_cents  bigint not null check (annual_cost_cents >= 0),
  currency           text not null default 'USD' check (currency = 'USD'),
  emailed_at         timestamptz,
  created_at         timestamptz not null default now()
);
create index calculator_results_user_idx on public.calculator_results (user_id);
create index calculator_results_org_idx  on public.calculator_results (org_id);

-- Free templates, automations and tool links.
-- audience: public = everyone, signed out included; lead = anyone whose
-- company is a lead or a client; client = client users only.
create table public.toolkit_items (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique check (slug ~ '^[a-z0-9-]{1,80}$'),
  title         text not null check (length(title) between 1 and 200),
  summary       text check (length(summary) <= 500),
  kind          text not null check (kind in ('template', 'automation', 'tool_link')),
  url           text check (url ~ '^https://'),
  affiliate_url text check (affiliate_url ~ '^https://'),
  audience      text not null default 'public' check (audience in ('public', 'lead', 'client')),
  published     boolean not null default false,
  position      int not null default 0,
  created_at    timestamptz not null default now()
);
create index toolkit_items_audience_idx on public.toolkit_items (audience, position) where published;

-- Clicks on toolkit links, for tracking affiliate income. Kept 2 years.
create table public.toolkit_clicks (
  id              bigint generated always as identity primary key,
  toolkit_item_id uuid not null references public.toolkit_items (id) on delete cascade,
  user_id         uuid references auth.users (id) on delete set null,          -- null if signed out
  org_id          uuid references public.organizations (id) on delete cascade, -- null if signed out
  page            text check (length(page) <= 300),                            -- where the link was clicked
  clicked_at      timestamptz not null default now()
);
create index toolkit_clicks_item_idx on public.toolkit_clicks (toolkit_item_id, clicked_at desc);
create index toolkit_clicks_org_idx  on public.toolkit_clicks (org_id);

-- Cal.com bookings. A Clarity Session starts "held" (Cal.com keeps the time
-- blocked) until it is paid and confirmed, or released.
--   held      placed, waiting for payment or for the team to approve it
--   confirmed the time is final
--   released  the hold ended unpaid, or the team declined it
--   cancelled cancelled after it was confirmed
-- In stage 1 a held booking has no timer (hold_expires_at stays null): the
-- deal's owner confirms or declines it by hand, see decide_held_booking().
create table public.bookings (
  id                         uuid primary key default gen_random_uuid(),
  org_id                     uuid references public.organizations (id) on delete cascade, -- null until the email is confirmed
  intake_session_id          uuid references public.intake_sessions (id) on delete set null,
  booking_type               text not null check (booking_type in ('clarity_remote', 'clarity_onsite', 'kickoff')),
  cal_booking_uid            text not null unique check (length(cal_booking_uid) <= 200),
  cal_event_type_id          text check (length(cal_event_type_id) <= 100),
  starts_at                  timestamptz not null,
  ends_at                    timestamptz not null,
  attendee_name              text not null check (length(attendee_name) between 1 and 200),
  attendee_email             text not null check (length(attendee_email) <= 320),
  host_id                    uuid references public.staff_members (user_id) on delete set null,
  host_name                  text check (length(host_name) <= 200),   -- as Cal.com named the host
  status                     text not null default 'held'
                               check (status in ('held', 'confirmed', 'released', 'cancelled')),
  hold_expires_at            timestamptz,
  stripe_checkout_session_id text unique check (length(stripe_checkout_session_id) <= 200),
  decided_by                 uuid references auth.users (id) on delete set null, -- who confirmed or declined by hand
  decided_at                 timestamptz,
  created_at                 timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index bookings_org_idx     on public.bookings (org_id, starts_at);
create index bookings_host_idx    on public.bookings (host_id, org_id);
create index bookings_intake_idx  on public.bookings (intake_session_id);
create index bookings_held_idx    on public.bookings (hold_expires_at) where status = 'held';

-- Team settings: reminder timing, hold periods, branding, feature switches.
-- One row per setting. New keys are added by migrations; admins change values.
create table public.settings (
  key         text primary key check (key ~ '^[a-z_]{1,60}$'),
  value       jsonb not null,
  description text not null check (length(description) <= 300)
);

-- ---------------------------------------------------------------------
-- 2. Helper functions (private: never callable from a browser directly)
-- ---------------------------------------------------------------------

-- Does the signed-in team member work on this lead or client?
--   * crm.manage for that organization: admins, superadmins and the
--     manager assigned to it (all after two-factor), or
--   * crm.manage at all, and they own one of its deals or host one of its
--     open bookings.
-- Clients and leads never hold crm.manage, so this is always false for them.
-- While viewing as a client it is false too (has_permission sees an Owner).
create function private.works_on_lead(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_org is not null and (
    private.has_permission('crm.manage', p_org)
    or ((select private.has_permission('crm.manage', null)) and (
         exists (select 1 from public.deals d
                  where d.org_id = p_org and d.owner_id = (select auth.uid()))
         or exists (select 1 from public.bookings b
                     where b.org_id = p_org and b.host_id = (select auth.uid())
                       and b.status in ('held', 'confirmed'))))
  )
$$;

-- The status (lead, client, past) of each organization the user belongs to.
-- Used to pick which toolkit items a signed-in user sees.
create function private.my_org_statuses() returns setof public.org_status
language sql stable security definer set search_path = ''
as $$
  select o.status from public.organizations o where o.id in (select private.my_org_ids())
$$;

revoke all on function private.works_on_lead(uuid), private.my_org_statuses() from public;
grant execute on function private.works_on_lead(uuid), private.my_org_statuses() to authenticated;

-- ---------------------------------------------------------------------
-- 3. Triggers
-- ---------------------------------------------------------------------

-- Deals: two safety rules a policy cannot express.
--   1. A deal never moves to another organization. (Otherwise the owner of
--      a deal could point it at any company and gain sight of its bookings.)
--   2. Only an admin (or the server) gives a deal to someone else; anyone
--      else can only make themselves the owner.
create function private.deals_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.org_id is distinct from old.org_id then
    raise exception 'A deal cannot move to another organization' using errcode = 'check_violation';
  end if;
  if new.owner_id is not null
     and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id)
     and (select auth.uid()) is not null               -- the server (no user) may assign anyone
     and new.owner_id <> (select auth.uid())
     and not (select private.is_admin()) then
    raise exception 'Only an admin can give a deal to another team member' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger deals_guard before insert or update on public.deals
  for each row execute function private.deals_guard();

-- Deals: every move to another column is written to the deal's activity log.
create function private.deals_log_stage_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.crm_activities (deal_id, org_id, kind, from_stage_id, to_stage_id, author_id)
  values (new.id, new.org_id, 'stage_change', old.stage_id, new.stage_id, (select auth.uid()));
  return null;
end;
$$;
create trigger log_stage_change after update of stage_id on public.deals
  for each row when (old.stage_id is distinct from new.stage_id)
  execute function private.deals_log_stage_change();

-- Audit log: every change to these tables writes an entry (who, what, when).
-- Not on intake_sessions: the server saves every chat answer there (dozens of
-- writes per chat), and copying the transcript into the 7-year audit log
-- would outlive the 90-day limit for anonymous chats. The server logs the
-- chat's milestones with public.log_audit_event instead.
-- Not on toolkit_clicks: housekeeping counts, kept 2 years.
create trigger audit after insert or update or delete on public.live_plans
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.lead_briefs
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.pipeline_stages
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.deals
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.crm_activities
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.subscribers
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.calculator_results
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.toolkit_items
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.bookings
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.settings
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------
-- 4. Narrow functions for the two changes a browser may make
-- ---------------------------------------------------------------------

-- The visitor saves which offers they picked on their own Live plan.
-- This is the ONLY change a lead (or an anonymous visitor) can make to a
-- plan. Picks must be a list of different offer keys taken from the plan's
-- own recommendations or alternatives.
create function public.save_plan_picks(p_plan uuid, p_picks jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_plan public.live_plans;
begin
  if (select private.viewing_org()) is not null then
    raise exception 'Read-only while viewing as a client' using errcode = 'insufficient_privilege';
  end if;

  -- Only the visitor the plan belongs to. A missing plan gives the same
  -- answer, so nobody can probe for other people's plan ids.
  select * into v_plan from public.live_plans where id = p_plan for update;
  if not found or v_plan.user_id is distinct from (select auth.uid()) then
    raise exception 'Not allowed to change this plan' using errcode = 'insufficient_privilege';
  end if;

  -- Shape: a list of at most 20 text values, no repeats.
  if jsonb_typeof(p_picks) is distinct from 'array' or jsonb_array_length(p_picks) > 20
     or exists (select 1 from jsonb_array_elements(p_picks) e where jsonb_typeof(e) <> 'string')
     or (select count(*) <> count(distinct e) from jsonb_array_elements_text(p_picks) e) then
    raise exception 'Picks must be a list of different offer keys' using errcode = 'invalid_parameter_value';
  end if;

  -- Every pick must be an offer this plan recommended or offered instead.
  if exists (select 1 from jsonb_array_elements_text(p_picks) pick
              where not exists (
                select 1 from jsonb_array_elements(v_plan.recommendations || v_plan.alternatives) r
                 where r ->> 'offer' = pick)) then
    raise exception 'You can only pick offers from your plan' using errcode = 'invalid_parameter_value';
  end if;

  -- The audit trigger on live_plans records this change.
  update public.live_plans
     set picks = p_picks, picks_updated_at = now(), updated_at = now()
   where id = p_plan;
end;
$$;

-- Stage 1: the deal's owner confirms or declines a held booking by hand from
-- the leads list (after sending a Stripe payment link by hand).
-- Needs crm.manage for that lead (see private.works_on_lead); a booking that
-- has no organization yet can be decided by admins and superadmins only.
-- p_decision: 'confirm' (status becomes confirmed) or 'decline' (released).
create function public.decide_held_booking(p_booking uuid, p_decision text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_org    uuid;
  v_status text;
begin
  if (select private.viewing_org()) is not null then
    raise exception 'Read-only while viewing as a client' using errcode = 'insufficient_privilege';
  end if;
  if p_decision is null or p_decision not in ('confirm', 'decline') then
    raise exception 'The decision must be confirm or decline' using errcode = 'invalid_parameter_value';
  end if;

  select org_id, status into v_org, v_status from public.bookings where id = p_booking for update;
  if not found
     or not (private.works_on_lead(v_org)
             or (v_org is null and private.is_admin() and private.has_permission('crm.manage', null))) then
    raise exception 'Not allowed to decide this booking' using errcode = 'insufficient_privilege';
  end if;
  if v_status <> 'held' then
    raise exception 'Only a held booking can be confirmed or declined' using errcode = 'check_violation';
  end if;

  update public.bookings
     set status = case p_decision when 'confirm' then 'confirmed' else 'released' end,
         decided_by = (select auth.uid()),
         decided_at = now()
   where id = p_booking;

  perform private.write_audit(
    'bookings.' || p_decision, v_org, 'bookings', p_booking::text,
    case p_decision when 'confirm' then 'Confirmed a held booking by hand'
                    else 'Declined a held booking by hand' end,
    '{}'::jsonb);
end;
$$;

revoke all on function public.save_plan_picks(uuid, jsonb), public.decide_held_booking(uuid, text)
  from public, anon;
grant execute on function public.save_plan_picks(uuid, jsonb), public.decide_held_booking(uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- 5. Rights: grant only what each table needs. Nothing relies on defaults.
--    "Write: Server" tables give browsers (authenticated) read rights only.
-- ---------------------------------------------------------------------
revoke all on public.intake_sessions, public.live_plans, public.lead_briefs, public.pipeline_stages,
  public.deals, public.crm_activities, public.subscribers, public.calculator_results,
  public.toolkit_items, public.toolkit_clicks, public.bookings, public.settings
  from public, anon, authenticated, service_role;

-- Signed-out visitors: public toolkit items only (the policy narrows it).
grant select on public.toolkit_items to anon;

grant select on public.intake_sessions, public.live_plans, public.lead_briefs,
  public.calculator_results, public.toolkit_clicks, public.bookings to authenticated;
grant select, insert, update, delete on public.pipeline_stages, public.deals,
  public.toolkit_items to authenticated;
grant select, insert on public.crm_activities to authenticated;
grant select, update on public.subscribers, public.settings to authenticated;

-- The server's secret key skips RLS, so it gets only what its jobs need.
grant select, insert, update on public.intake_sessions, public.live_plans, public.deals,
  public.subscribers, public.bookings to service_role;
grant select, insert on public.lead_briefs, public.crm_activities, public.calculator_results,
  public.toolkit_clicks to service_role;
grant select on public.pipeline_stages, public.toolkit_items, public.settings to service_role;

-- ---------------------------------------------------------------------
-- 6. Row-level security policies
-- ---------------------------------------------------------------------
alter table public.intake_sessions    enable row level security;
alter table public.live_plans         enable row level security;
alter table public.lead_briefs        enable row level security;
alter table public.pipeline_stages    enable row level security;
alter table public.deals              enable row level security;
alter table public.crm_activities     enable row level security;
alter table public.subscribers        enable row level security;
alter table public.calculator_results enable row level security;
alter table public.toolkit_items      enable row level security;
alter table public.toolkit_clicks     enable row level security;
alter table public.bookings           enable row level security;
alter table public.settings           enable row level security;

-- intake_sessions: the visitor's own chat (also while anonymous), and the
-- team members who work on that lead. A chat with no organization yet is
-- seen by admins and superadmins only. Writes: server only.
create policy "intake sessions: read" on public.intake_sessions for select to authenticated
  using (
    user_id = (select auth.uid())
    or (org_id is null and (select private.is_admin()))
    or private.works_on_lead(org_id)
  );

-- live_plans: the organization (its users, assigned managers, admins) and
-- the team members who work on that lead. Before the email is confirmed
-- there is no organization, and only the visitor (and admins) see it.
-- Writes: server only; the visitor's picks go through save_plan_picks().
create policy "live plans: read" on public.live_plans for select to authenticated
  using (
    (org_id is null and user_id = (select auth.uid()))
    or org_id in (select private.my_org_ids())
    or (select private.is_admin())
    or private.works_on_lead(org_id)
  );

-- lead_briefs: the team members who work on that lead. Nothing for clients
-- or leads, by design. Writes: server only.
create policy "lead briefs: read" on public.lead_briefs for select to authenticated
  using (private.works_on_lead(org_id));

-- pipeline_stages: the whole team reads; settings.manage changes.
create policy "pipeline stages: read" on public.pipeline_stages for select to authenticated
  using ((select private.is_staff()));
create policy "pipeline stages: add" on public.pipeline_stages for insert to authenticated
  with check ((select private.has_permission('settings.manage', null)));
create policy "pipeline stages: change" on public.pipeline_stages for update to authenticated
  using ((select private.has_permission('settings.manage', null)))
  with check ((select private.has_permission('settings.manage', null)));
create policy "pipeline stages: remove" on public.pipeline_stages for delete to authenticated
  using ((select private.has_permission('settings.manage', null)));

-- deals: crm.manage. Admins and superadmins see every deal; a manager sees
-- the deals of clients assigned to them, plus the deals they own.
create policy "deals: read" on public.deals for select to authenticated
  using (
    private.has_permission('crm.manage', org_id)
    or (owner_id = (select auth.uid()) and (select private.has_permission('crm.manage', null)))
  );
-- New deals: only for an organization the person may work (not by ownership
-- alone, so nobody can attach a deal to a company they cannot see).
create policy "deals: add" on public.deals for insert to authenticated
  with check (private.has_permission('crm.manage', org_id));
create policy "deals: change" on public.deals for update to authenticated
  using (
    private.has_permission('crm.manage', org_id)
    or (owner_id = (select auth.uid()) and (select private.has_permission('crm.manage', null)))
  )
  with check (
    private.has_permission('crm.manage', org_id)
    or (owner_id = (select auth.uid()) and (select private.has_permission('crm.manage', null)))
  );
create policy "deals: remove" on public.deals for delete to authenticated
  using (private.has_permission('crm.manage', org_id));

-- crm_activities: whoever can see the deal (the deals policy above decides).
-- People add notes, calls and emails under their own name; stage changes
-- come only from the trigger.
create policy "crm activities: read" on public.crm_activities for select to authenticated
  using (exists (select 1 from public.deals d where d.id = crm_activities.deal_id));
create policy "crm activities: add" on public.crm_activities for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and kind <> 'stage_change'
    and exists (select 1 from public.deals d where d.id = crm_activities.deal_id)
  );

-- subscribers: content.manage reads and updates (for example to mark an
-- unsubscribe). New signups come from the server only.
create policy "subscribers: read" on public.subscribers for select to authenticated
  using ((select private.has_permission('content.manage', null)));
create policy "subscribers: change" on public.subscribers for update to authenticated
  using ((select private.has_permission('content.manage', null)))
  with check ((select private.has_permission('content.manage', null)));

-- calculator_results: the person who saved it, and the team members who
-- work on that lead (admins for results with no organization).
create policy "calculator results: read" on public.calculator_results for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.is_admin())
    or private.works_on_lead(org_id)
  );

-- toolkit_items: by audience. The team reads everything, drafts included.
create policy "toolkit items: public read" on public.toolkit_items for select to anon
  using (published and audience = 'public');
create policy "toolkit items: read" on public.toolkit_items for select to authenticated
  using (
    (select private.is_staff())
    or published and (
      audience = 'public'
      or (audience = 'lead'
          and exists (select 1 from private.my_org_statuses() s where s in ('lead', 'client')))
      or (audience = 'client'
          and exists (select 1 from private.my_org_statuses() s where s = 'client'))
    )
  );
create policy "toolkit items: add" on public.toolkit_items for insert to authenticated
  with check ((select private.has_permission('content.manage', null)));
create policy "toolkit items: change" on public.toolkit_items for update to authenticated
  using ((select private.has_permission('content.manage', null)))
  with check ((select private.has_permission('content.manage', null)));
create policy "toolkit items: remove" on public.toolkit_items for delete to authenticated
  using ((select private.has_permission('content.manage', null)));

-- toolkit_clicks: staff who can reach that organization; admins see all.
-- Inserts come from the server only.
create policy "toolkit clicks: read" on public.toolkit_clicks for select to authenticated
  using (
    (select private.is_admin())
    or ((select private.is_staff()) and org_id in (select private.my_org_ids()))
  );

-- bookings: the organization (its users, assigned managers, admins), the
-- team members who work on that lead, and the host of the session.
-- Writes: server only, plus decide_held_booking() for crm.manage holders.
create policy "bookings: read" on public.bookings for select to authenticated
  using (
    org_id in (select private.my_org_ids())
    or (select private.is_admin())
    or private.works_on_lead(org_id)
    or (host_id = (select auth.uid()) and (select private.is_staff()))
  );

-- settings: the whole team reads; settings.manage changes values.
create policy "settings: read" on public.settings for select to authenticated
  using ((select private.is_staff()));
create policy "settings: change" on public.settings for update to authenticated
  using ((select private.has_permission('settings.manage', null)))
  with check ((select private.has_permission('settings.manage', null)));

-- The two safety locks on every new table (same pattern as 20261208000200):
--   * staff see and change nothing until the session has passed two-factor;
--   * every insert, update and delete is refused while viewing as a client.
do $$
declare t text;
begin
  foreach t in array array['intake_sessions', 'live_plans', 'lead_briefs', 'pipeline_stages',
    'deals', 'crm_activities', 'subscribers', 'calculator_results', 'toolkit_items',
    'toolkit_clicks', 'bookings', 'settings']
  loop
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
    execute format('create policy "%1$s: read-only while viewing as (insert)" on public.%1$I
      as restrictive for insert to authenticated
      with check ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (update)" on public.%1$I
      as restrictive for update to authenticated
      using ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (delete)" on public.%1$I
      as restrictive for delete to authenticated
      using ((select private.viewing_org()) is null)', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7. Starting data
-- ---------------------------------------------------------------------

-- The default CRM columns. Admins can rename, reorder or add columns later.
insert into public.pipeline_stages (key, name, position, outcome) values
  ('new_lead',       'New lead',       1, 'open'),
  ('session_booked', 'Session booked', 2, 'open'),
  ('session_done',   'Session done',   3, 'open'),
  ('quote_sent',     'Quote sent',     4, 'open'),
  ('won',            'Won',            5, 'won'),
  ('lost',           'Lost',           6, 'lost');

-- Approval reminders (flow 3): email after 1 day, text after 3 days, and a
-- task for the manager after 5 days with no decision.
insert into public.settings (key, value, description) values
  ('approval_reminders',
   '{"email_after_days": 1, "text_after_days": 3, "manager_task_after_days": 5}'::jsonb,
   'Days without a decision before an approval reminder email, a reminder text, and a task for the manager');
