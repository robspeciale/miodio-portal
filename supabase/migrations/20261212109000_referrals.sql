-- =====================================================================
-- Referrals and rewards, stage 2: CLIENT referrals that earn CREDIT
-- (Build spec "Referrals and rewards" and flow 8; plan "Affiliates" and
-- "Refer and earn").
--
-- What this file sets up, in plain words:
--   1. Tables
--        referrers         everyone who can refer: one row per client company
--                          (a partner row type exists for stage 3)
--        referral_codes    each referrer's link codes (unique, renameable)
--        referral_clicks   visits that arrived with a code
--        reward_rules      one set of reward terms (how long a referral earns,
--                          an optional dollar cap, an optional credit bonus);
--                          never edited: a change adds a row, retires the old
--        reward_rates      the rates of one rule: one row per offer with its
--                          own rate, plus one row (offer empty) for "every
--                          other purchase"; flat cents or a percentage
--        referral_claims   a lead a referrer registered by hand
--        referrals         one row per referred lead: who referred it, how,
--                          the rule locked in for it, its reservation
--        reward_earnings   each reward earned, line by line; the amount is
--                          never edited
--   2. A "referrals" settings row (cookie days, reservation days, hold days)
--      that only rewards.manage (superadmins) may change.
--   3. The starting rules (owner's decision, Dec 2026): MioDio Command Center
--      Starter $250 flat, Full $500 flat, 10% on every other purchase, first
--      purchase only; the same numbers for clients and for partners.
--   4. Narrow functions for each action (the browser never writes these
--      tables directly; each function checks its permission key itself):
--        client:  referral_my_program, referral_rename_code,
--                 referral_register_lead, referral_my_referrals,
--                 referral_my_rewards
--        team:    referral_review_claim, referral_renew_reservation,
--                 referral_set_referrer, reward_change, affiliates_overview
--        server:  referral_record_click, referral_attribute_new_lead,
--                 referral_release_rewards, referral_reverse_invoice,
--                 referral_alert_team
--   5. public.referral_program_report: the program report view (revenue from
--      each referrer's clients against the rewards earned and paid).
--
-- Out of scope here (stage 3): partner accounts, cash payouts, Stripe Global
-- Payouts, W-9 forms, the Payouts tab. The tables already allow the values
-- those need (referrers.type 'partner', reward_form 'cash', reward_earnings
-- status 'payable' and 'paid'), so stage 3 adds columns and tables only.
--
-- Money is whole cents (USD). Percentages are basis points (1000 = 10%).
-- Tests: tests/db/referrals.test.ts (who reads and writes what) and
-- tests/referrals-rules.test.ts (the reward math).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

-- Everyone who can refer. Stage 2: one row per CLIENT company, created the
-- first time someone in it opens "Refer and earn" (referral_my_program).
--   type         client | partner (partners arrive in stage 3)
--   status       active | paused | removed (affiliates.manage)
--   reward_form  credit | cash. Clients are credit-only in stage 2; cash
--                (and the Owner's choice, referrals.payout_choice) is stage 3.
create table public.referrers (
  id           uuid primary key default gen_random_uuid(),
  type         text not null default 'client' check (type in ('client', 'partner')),
  org_id       uuid unique references public.organizations (id) on delete cascade,
  -- The partner's own account (stage 3). Kept when the account goes: the
  -- referrer's records outlive it (data retention, 7 years).
  user_id      uuid references auth.users (id) on delete set null,
  status       text not null default 'active' check (status in ('active', 'paused', 'removed')),
  brand_name   text check (length(brand_name) <= 100),
  reward_form  text not null default 'credit' check (reward_form in ('credit', 'cash')),
  terms_accepted_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- A client referrer is always a company.
  check (type <> 'client' or org_id is not null)
);

-- A referrer's codes. The newest "primary" one is shown and shared; an
-- older code keeps working after a rename (links already shared stay good),
-- and nobody else can take it. Codes are compared without case.
create table public.referral_codes (
  id          uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references public.referrers (id) on delete cascade,
  code        text not null check (code ~ '^[A-Za-z0-9_-]{3,32}$'),
  is_primary  boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index referral_codes_code_key on public.referral_codes (lower(code));
create unique index referral_codes_one_primary on public.referral_codes (referrer_id) where is_primary;

-- Visits that arrived with a code (the marketing site calls
-- POST /api/referrals/click; the portal's /r/<code> link records one too).
-- Housekeeping data: no audit trigger (it would be one log row per visit);
-- kept 2 years (data retention, "Housekeeping").
create table public.referral_clicks (
  id          uuid primary key default gen_random_uuid(),
  code_id     uuid not null references public.referral_codes (id) on delete cascade,
  referrer_id uuid not null references public.referrers (id) on delete cascade,
  -- The page path the visitor landed on (no query string, no host).
  page        text check (length(page) <= 300),
  created_at  timestamptz not null default now()
);
create index referral_clicks_referrer_idx on public.referral_clicks (referrer_id, created_at desc);

-- One set of reward terms.
--   scope     client_default | partner_default | referrer (one person's
--             custom rule: referrer_id says whose)
--   duration  first_purchase (default): only the client's first order earns
--             (and the next one when the first was a Clarity Session alone)
--             | months: every payment within `months` of the client's first
--             payment earns
--   cap_cents optional dollar cap for each referred client
--   credit_bonus_percent  optional: credit is worth this much more than cash
--   retired_at  set when a newer rule replaces it; never edited otherwise
create table public.reward_rules (
  id                   uuid primary key default gen_random_uuid(),
  scope                text not null check (scope in ('client_default', 'partner_default', 'referrer')),
  referrer_id          uuid references public.referrers (id) on delete cascade,
  duration             text not null default 'first_purchase' check (duration in ('first_purchase', 'months')),
  months               integer check (months between 1 and 120),
  cap_cents            integer check (cap_cents > 0),
  credit_bonus_percent integer check (credit_bonus_percent between 1 and 100),
  created_by           uuid references auth.users (id) on delete set null,
  created_at           timestamptz not null default now(),
  retired_at           timestamptz,
  check ((scope = 'referrer') = (referrer_id is not null)),
  check ((duration = 'months') = (months is not null))
);
-- One live rule per default and per person.
create unique index reward_rules_one_default on public.reward_rules (scope)
  where retired_at is null and scope <> 'referrer';
create unique index reward_rules_one_custom on public.reward_rules (referrer_id)
  where retired_at is null and scope = 'referrer';

-- The rates of one rule. offer_id empty = "every other purchase" (exactly
-- one such row per rule, checked by reward_change). Expense offers never
-- earn, so they never get a rate.
create table public.reward_rates (
  id          uuid primary key default gen_random_uuid(),
  rule_id     uuid not null references public.reward_rules (id) on delete cascade,
  offer_id    uuid references public.offers (id),
  kind        text not null check (kind in ('flat', 'percent')),
  flat_cents  integer check (flat_cents between 0 and 10000000),
  percent_bps integer check (percent_bps between 0 and 10000),
  check ((kind = 'flat') = (flat_cents is not null) and (kind = 'percent') = (percent_bps is not null))
);
create unique index reward_rates_one_per_offer on public.reward_rates (rule_id, offer_id) nulls not distinct;

-- A lead a referrer registered by hand (flow 8, step 3).
--   status          in_review | approved | declined
--   decline_reason  shown to the referrer
--   same_domain     the email shares a domain with the referrer's own
--                   people: a hint for the reviewer (fraud check, step 16)
--   org_id          the lead company created on approval
create table public.referral_claims (
  id             uuid primary key default gen_random_uuid(),
  referrer_id    uuid not null references public.referrers (id) on delete cascade,
  submitted_by   uuid references auth.users (id) on delete set null,
  name           text not null check (length(btrim(name)) between 1 and 120),
  company        text not null check (length(btrim(company)) between 1 and 200),
  email          text not null check (email = lower(email) and length(email) <= 320
                   and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  note           text check (length(note) <= 1000),
  status         text not null default 'in_review' check (status in ('in_review', 'approved', 'declined')),
  decline_reason text check (length(decline_reason) <= 300),
  same_domain    boolean not null default false,
  reviewed_by    uuid references auth.users (id) on delete set null,
  reviewed_at    timestamptz,
  org_id         uuid references public.organizations (id) on delete set null,
  created_at     timestamptz not null default now(),
  check (status <> 'declined' or decline_reason is not null)
);
create index referral_claims_referrer_idx on public.referral_claims (referrer_id, created_at desc);
create index referral_claims_email_idx on public.referral_claims (email);

-- One row per referred lead. A lead (company) has at most one live referral.
--   attribution  link (a ?ref= link or the portal's /r/ link)
--                | code (typed by the visitor)
--                | registered (a claim the team approved)
--                | team (set by hand by affiliates.manage)
--   status       reserved: a registered lead, protected until reserved_until
--                active:   earning by its rule
--                held:     a fraud check matched (shared email domain); its
--                          rewards wait until the team lifts the hold
--                ended:    replaced, removed, or a reservation that ran out
--   rule_id      the reward rule locked in when it was made (step 2); a
--                reward change moves it only when the superadmin asks
--   first_name   the only detail of the referred person a referrer sees
create table public.referrals (
  id             uuid primary key default gen_random_uuid(),
  referrer_id    uuid not null references public.referrers (id) on delete cascade,
  org_id         uuid not null references public.organizations (id) on delete cascade,
  attribution    text not null check (attribution in ('link', 'code', 'registered', 'team')),
  status         text not null default 'active' check (status in ('reserved', 'active', 'held', 'ended')),
  held_reason    text check (held_reason in ('same_domain')),
  rule_id        uuid not null references public.reward_rules (id),
  reserved_until timestamptz,
  first_name     text check (length(first_name) <= 60),
  claim_id       uuid references public.referral_claims (id) on delete set null,
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  ended_at       timestamptz,
  check ((status = 'reserved') <= (reserved_until is not null)),
  check ((status = 'held') = (held_reason is not null))
);
create unique index referrals_one_live_per_org on public.referrals (org_id) where status <> 'ended';
create index referrals_referrer_idx on public.referrals (referrer_id, created_at desc);

-- Each reward earned: one row per invoice line that earned (flow 8, step 5).
--   base_cents     what the rate was applied to: the line after credit,
--                  before tax
--   amount_cents   the reward. NEVER edited (trigger below).
--   clarity_offset_cents  taken off a flat reward because the Clarity
--                  Session fee was credited to this order
--   upgrade_offset_cents  taken off because a smaller offer of the same
--                  product already earned (a move to a larger offer)
--   status         pending (30-day hold) | payable (cash, stage 3)
--                  | paid (credit added, or cash sent) | reversed
--   form           credit | cash: the referrer's choice when it became payable
--   credit_id      the credits row it became; credit_cents includes the
--                  rule's credit bonus
create table public.reward_earnings (
  id                   uuid primary key default gen_random_uuid(),
  referral_id          uuid not null references public.referrals (id) on delete cascade,
  referrer_id          uuid not null references public.referrers (id) on delete cascade,
  org_id               uuid not null references public.organizations (id) on delete cascade,
  invoice_id           uuid not null references public.invoices (id),
  invoice_item_id      uuid not null unique references public.invoice_items (id),
  offer_id             uuid references public.offers (id),
  rule_id              uuid not null references public.reward_rules (id),
  rate_id              uuid not null references public.reward_rates (id),
  rate_kind            text not null check (rate_kind in ('flat', 'percent')),
  base_cents           integer not null check (base_cents >= 0),
  amount_cents         integer not null check (amount_cents > 0),
  clarity_offset_cents integer not null default 0 check (clarity_offset_cents >= 0),
  upgrade_offset_cents integer not null default 0 check (upgrade_offset_cents >= 0),
  status               text not null default 'pending' check (status in ('pending', 'payable', 'paid', 'reversed')),
  form                 text check (form in ('credit', 'cash')),
  payable_at           timestamptz not null,
  credit_id            uuid references public.credits (id) on delete set null,
  credit_cents         integer check (credit_cents > 0),
  paid_at              timestamptz,
  reversed_at          timestamptz,
  reversal_reason      text check (reversal_reason in ('refund', 'dispute', 'team')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check ((status = 'reversed') = (reversed_at is not null))
);
create index reward_earnings_referrer_idx on public.reward_earnings (referrer_id, created_at desc);
create index reward_earnings_referral_idx on public.reward_earnings (referral_id);
create index reward_earnings_invoice_idx on public.reward_earnings (invoice_id);
create index reward_earnings_due_idx on public.reward_earnings (payable_at) where status = 'pending';

-- ---------------------------------------------------------------------
-- 2. Rules that keep records honest
-- ---------------------------------------------------------------------

-- A reward rule is never edited: the only change allowed is retiring it
-- once (retired_at from empty to a time). Never deleted (configuration is
-- kept; data retention).
create function private.reward_rules_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.retired_at is null and new.retired_at is not null
     and (to_jsonb(old) - 'retired_at') = (to_jsonb(new) - 'retired_at') then
    return new;
  end if;
  raise exception 'Reward rules are never changed: add a new rule instead' using errcode = 'insufficient_privilege';
end;
$$;
create trigger reward_rules_guard before update or delete on public.reward_rules
  for each row execute function private.reward_rules_guard();
create trigger never_edited before update or delete on public.reward_rates
  for each row execute function private.never_edited();

-- A reward's facts never change once written: only its status and what
-- happened to it (payable, credited, reversed). The retention job (stage 3)
-- may remove rows with app.retention_delete switched on.
create function private.reward_earnings_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_fixed text[] := array['referral_id', 'referrer_id', 'org_id', 'invoice_id', 'invoice_item_id', 'offer_id',
                          'rule_id', 'rate_id', 'rate_kind', 'base_cents', 'amount_cents',
                          'clarity_offset_cents', 'upgrade_offset_cents', 'payable_at', 'created_at'];
  k text;
begin
  if tg_op = 'DELETE' then
    if current_setting('app.retention_delete', true) = 'on' then return old; end if;
    raise exception 'Rewards are never deleted' using errcode = 'insufficient_privilege';
  end if;
  foreach k in array v_fixed loop
    if (to_jsonb(old) -> k) is distinct from (to_jsonb(new) -> k) then
      raise exception 'A reward''s amount and facts are never changed' using errcode = 'insufficient_privilege';
    end if;
  end loop;
  -- A reversed reward stays reversed.
  if old.status = 'reversed' and new.status <> 'reversed' then
    raise exception 'A reversed reward stays reversed' using errcode = 'insufficient_privilege';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger reward_earnings_guard before update or delete on public.reward_earnings
  for each row execute function private.reward_earnings_guard();

create trigger referrers_touch before update on public.referrers
  for each row execute function private.touch_updated_at();
create trigger referrals_touch before update on public.referrals
  for each row execute function private.touch_updated_at();

-- Every change to these tables goes in the audit log (clicks are
-- housekeeping and are left out on purpose, see above).
create trigger audit after insert or update or delete on public.referrers
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.referral_codes
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.reward_rules
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.reward_rates
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.referral_claims
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.referrals
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.reward_earnings
  for each row execute function private.audit_row_change();

-- Personal details and free text stay out of the audit log's values.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('referrers', 'brand_name'),
  ('referral_clicks', 'page'),
  ('referral_claims', 'name'),
  ('referral_claims', 'company'),
  ('referral_claims', 'email'),
  ('referral_claims', 'note'),
  ('referral_claims', 'decline_reason'),
  ('referrals', 'first_name');

-- ---------------------------------------------------------------------
-- 3. Settings: only rewards.manage (superadmins) changes them
-- ---------------------------------------------------------------------
--   cookie_days       how long the marketing site remembers a ?ref= code
--                     (the site's cookie; the portal's /r/ cookie too)
--   reservation_days  how long an approved registered lead stays reserved
--   hold_days         days a reward waits for refunds and disputes
-- (Payout settings, the minimum payout, the approval amount and the instant
-- fee, arrive with cash payouts in stage 3.)
insert into public.settings (key, value, description) values
  ('referrals', '{"cookie_days": 90, "reservation_days": 90, "hold_days": 30}'::jsonb,
   'Referral program: days a referral link is remembered, days a registered lead stays reserved, days a reward is held before it pays');

create function private.settings_referrals_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.key = 'referrals'
     and (select auth.uid()) is not null
     and not (select private.has_permission('rewards.manage', null)) then
    raise exception 'Only a superadmin can change the referral settings' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger settings_referrals_guard before update on public.settings
  for each row execute function private.settings_referrals_guard();

-- One referral setting as a whole number, with its starting value as the fallback.
create function private.referral_setting(p_name text, p_default integer) returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce((select (s.value ->> p_name)::integer from public.settings s where s.key = 'referrals'), p_default)
$$;

-- ---------------------------------------------------------------------
-- 4. The starting rules (owner's decision, December 2026)
-- ---------------------------------------------------------------------
do $$
declare
  v_scope text;
  v_rule  uuid;
begin
  foreach v_scope in array array['client_default', 'partner_default'] loop
    insert into public.reward_rules (scope, duration) values (v_scope, 'first_purchase') returning id into v_rule;
    insert into public.reward_rates (rule_id, offer_id, kind, flat_cents, percent_bps)
    select v_rule, o.id, 'flat', v.cents, null
      from (values ('mcc_starter', 25000), ('mcc_full', 50000)) v(key, cents)
      join public.offers o on o.key = v.key;
    -- Everything else: 10% (Clarity Session and care plans included).
    insert into public.reward_rates (rule_id, offer_id, kind, flat_cents, percent_bps)
    values (v_rule, null, 'percent', null, 1000);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. Who is who (helpers for the read rules)
-- ---------------------------------------------------------------------

-- The referrers the signed-in person acts for: their client company's row,
-- when they hold referrals.share there (Owner, Member). Partners (stage 3)
-- will add "type = 'partner' and user_id = auth.uid()".
create function private.my_referrer_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select r.id from public.referrers r
   where r.type = 'client'
     and r.org_id in (select private.my_org_ids())
     and private.has_permission('referrals.share', r.org_id)
$$;

-- Team members who work the program: affiliates.manage (admins,
-- superadmins) or rewards.manage (superadmins). Two-factor is part of
-- has_permission for staff.
create function private.works_on_referrals() returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.has_permission('affiliates.manage', null) or private.has_permission('rewards.manage', null)
$$;

-- The rule a NEW referral of this referrer locks in: their own custom rule
-- if they have one, otherwise the live default for their type.
create function private.referral_current_rule(p_referrer uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select r.id from public.reward_rules r where r.scope = 'referrer' and r.referrer_id = p_referrer and r.retired_at is null),
    (select r.id from public.reward_rules r
      where r.retired_at is null
        and r.scope = (select case when f.type = 'partner' then 'partner_default' else 'client_default' end
                         from public.referrers f where f.id = p_referrer)))
$$;

-- Webmail domains many unrelated people share: a shared domain there says
-- nothing about who someone is, so it does not hold a referral for review.
create function private.referral_common_domain(p_domain text) returns boolean
language sql immutable set search_path = ''
as $$
  select lower(p_domain) = any (array[
    'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com',
    'zoho.com', 'yandex.com', 'fastmail.com', 'hey.com', 'comcast.net', 'att.net', 'verizon.net'])
$$;

-- Does this email share a (non-webmail) domain with one of the referrer
-- company's own people? (Fraud check, flow 8 step 16.)
create function private.referral_same_domain(p_referrer uuid, p_email text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select not private.referral_common_domain(split_part(lower(p_email), '@', 2))
     and exists (
       select 1 from public.referrers f
         join public.org_members m on m.org_id = f.org_id and m.status = 'active'
         join auth.users u on u.id = m.user_id
        where f.id = p_referrer
          and split_part(lower(u.email), '@', 2) = split_part(lower(p_email), '@', 2))
$$;

-- Is this email one of the referrer company's own people? (Self-referral.)
create function private.referral_is_self(p_referrer uuid, p_email text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.referrers f
      join public.org_members m on m.org_id = f.org_id
      join auth.users u on u.id = m.user_id
     where f.id = p_referrer and lower(u.email) = lower(p_email))
$$;

-- Is this email already in the pipeline? (A lead already known cannot be
-- claimed, flow 8 step 3.) Known: a portal account in any company, a site
-- chat or a booking with that address, or another live registered lead.
create function private.referral_in_pipeline(p_email text, p_except_claim uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from auth.users u join public.org_members m on m.user_id = u.id
                  where lower(u.email) = lower(p_email))
      or exists (select 1 from public.intake_sessions s where lower(s.email) = lower(p_email))
      or exists (select 1 from public.bookings b where lower(b.attendee_email) = lower(p_email))
      or exists (select 1 from public.referral_claims c
                   join public.referrals r on r.claim_id = c.id and r.status <> 'ended'
                  where c.email = lower(p_email) and c.id is distinct from p_except_claim)
$$;

-- The first word of a name, for the one detail a referrer sees.
create function private.referral_first_name(p_name text) returns text
language sql immutable set search_path = ''
as $$ select left(nullif(split_part(btrim(coalesce(p_name, '')), ' ', 1), ''), 60) $$;

revoke all on function private.my_referrer_ids(), private.works_on_referrals(),
  private.referral_current_rule(uuid), private.referral_common_domain(text),
  private.referral_same_domain(uuid, text), private.referral_is_self(uuid, text),
  private.referral_in_pipeline(text, uuid), private.referral_first_name(text),
  private.referral_setting(text, integer), private.reward_rules_guard(), private.reward_earnings_guard(),
  private.settings_referrals_guard()
  from public, anon, authenticated, service_role;
-- The read rules below call these two while checking a signed-in person's query.
grant execute on function private.my_referrer_ids(), private.works_on_referrals() to authenticated;

-- ---------------------------------------------------------------------
-- 6. Rights: browsers only READ (the policies narrow it); every write is
--    one of the functions below, or the server's secret key.
-- ---------------------------------------------------------------------
revoke all on public.referrers, public.referral_codes, public.referral_clicks, public.reward_rules,
  public.reward_rates, public.referral_claims, public.referrals, public.reward_earnings
  from public, anon, authenticated, service_role;
grant select on public.referrers, public.referral_codes, public.referral_clicks, public.reward_rules,
  public.reward_rates, public.referral_claims, public.referrals, public.reward_earnings to authenticated;
-- The server (secret key): reads everything; writes rewards (src/lib/referrals/earn.ts).
grant select on public.referrers, public.referral_codes, public.referral_clicks, public.reward_rules,
  public.reward_rates, public.referral_claims, public.referrals to service_role;
grant select, insert, update on public.reward_earnings to service_role;
grant update (status) on public.referrals to service_role;

alter table public.referrers       enable row level security;
alter table public.referral_codes  enable row level security;
alter table public.referral_clicks enable row level security;
alter table public.reward_rules    enable row level security;
alter table public.reward_rates    enable row level security;
alter table public.referral_claims enable row level security;
alter table public.referrals       enable row level security;
alter table public.reward_earnings enable row level security;

-- The referrer (their own row, codes, claims and rewards) and the team.
create policy "referrers: read" on public.referrers for select to authenticated
  using (id in (select private.my_referrer_ids()) or (select private.works_on_referrals()));
create policy "referral codes: read" on public.referral_codes for select to authenticated
  using (referrer_id in (select private.my_referrer_ids()) or (select private.works_on_referrals()));
create policy "referral claims: read" on public.referral_claims for select to authenticated
  using (referrer_id in (select private.my_referrer_ids()) or (select private.works_on_referrals()));
create policy "reward earnings: read" on public.reward_earnings for select to authenticated
  using (referrer_id in (select private.my_referrer_ids()) or (select private.works_on_referrals()));
-- Clicks and referrals: the team only. Referrers see totals and a view
-- without contact details through referral_my_program / referral_my_referrals.
create policy "referral clicks: read" on public.referral_clicks for select to authenticated
  using ((select private.works_on_referrals()));
create policy "referrals: read" on public.referrals for select to authenticated
  using ((select private.works_on_referrals()));
-- Rules and rates: the team, and a referrer for their own rule (their
-- custom one, or the live client default they follow).
create policy "reward rules: read" on public.reward_rules for select to authenticated
  using ((select private.works_on_referrals())
         or referrer_id in (select private.my_referrer_ids())
         or (scope = 'client_default' and retired_at is null
             and exists (select 1 from private.my_referrer_ids())));
create policy "reward rates: read" on public.reward_rates for select to authenticated
  using (exists (select 1 from public.reward_rules r where r.id = rule_id));

-- The two safety locks on every new table (same pattern as before).
do $$
declare t text;
begin
  foreach t in array array['referrers', 'referral_codes', 'referral_clicks', 'reward_rules', 'reward_rates',
                           'referral_claims', 'referrals', 'reward_earnings']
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
-- 7. Client functions ("Refer and earn", referrals.share)
-- ---------------------------------------------------------------------

-- Stops every write while a superadmin is viewing as a client. (These
-- functions run as the owner, so the table locks above do not apply.)
create function private.referral_not_viewing() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null then
    raise exception 'Read-only while viewing as a client' using errcode = 'insufficient_privilege';
  end if;
end;
$$;
revoke all on function private.referral_not_viewing() from public, anon, authenticated, service_role;

-- The company's referral program: makes the company a referrer with a code
-- the first time (a random 8-letter code; it can be renamed), then answers
--   {referrer_id, code, reward_form, clicks, status}
-- Needs referrals.share for that company. While viewing as a client nothing
-- is created (the answer is null if the company has no referrer yet).
create function public.referral_my_program(p_org uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref  public.referrers;
  v_code text;
begin
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select * into v_ref from public.referrers where org_id = p_org;
  if not found then
    if (select private.viewing_org()) is not null then return null; end if;
    insert into public.referrers (type, org_id) values ('client', p_org)
    on conflict (org_id) do nothing;
    select * into v_ref from public.referrers where org_id = p_org;
  end if;
  select c.code into v_code from public.referral_codes c where c.referrer_id = v_ref.id and c.is_primary;
  if v_code is null and (select private.viewing_org()) is null then
    -- A fresh random code; try again on the rare clash with an existing one.
    loop
      v_code := substr(md5(gen_random_uuid()::text), 1, 8);
      begin
        insert into public.referral_codes (referrer_id, code) values (v_ref.id, v_code);
        exit;
      exception when unique_violation then
        -- another code took this one: draw again
      end;
    end loop;
  end if;
  return jsonb_build_object(
    'referrer_id', v_ref.id, 'code', v_code, 'reward_form', v_ref.reward_form, 'status', v_ref.status,
    'clicks', (select count(*) from public.referral_clicks k where k.referrer_id = v_ref.id));
end;
$$;

-- Renames the company's code. The old code keeps working; a code anyone
-- has ever used cannot be taken (answer 'taken'). Answers 'ok' | 'taken'.
create function public.referral_rename_code(p_org uuid, p_code text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid;
  v_old uuid;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_code is null or p_code !~ '^[A-Za-z0-9_-]{3,32}$' then
    raise exception 'A code is 3 to 32 letters, digits, - or _' using errcode = 'invalid_parameter_value';
  end if;
  select id into v_ref from public.referrers where org_id = p_org;
  if v_ref is null then
    raise exception 'No referral program yet' using errcode = 'no_data_found';
  end if;
  -- Already this company's own code (any case): make it the shown one.
  select id into v_old from public.referral_codes where referrer_id = v_ref and lower(code) = lower(p_code);
  if v_old is null and exists (select 1 from public.referral_codes where lower(code) = lower(p_code)) then
    return 'taken';
  end if;
  update public.referral_codes set is_primary = false where referrer_id = v_ref and is_primary;
  if v_old is not null then
    update public.referral_codes set is_primary = true, code = p_code where id = v_old;
  else
    insert into public.referral_codes (referrer_id, code) values (v_ref, p_code);
  end if;
  return 'ok';
exception when unique_violation then
  return 'taken';
end;
$$;

-- Registers a lead by hand (flow 8, step 3): saved "in review" for the
-- team. Self-referrals are refused; an email on the referrer's own domain
-- is flagged for the reviewer. Answers the claim id.
create function public.referral_register_lead(p_org uuid, p_name text, p_company text, p_email text, p_note text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref   uuid;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id    uuid;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select id into v_ref from public.referrers where org_id = p_org and status = 'active';
  if v_ref is null then
    raise exception 'The referral program is not active for this company' using errcode = 'insufficient_privilege';
  end if;
  if private.referral_is_self(v_ref, v_email) then
    raise exception 'You cannot refer yourself or your own company' using errcode = 'check_violation';
  end if;
  -- At most 20 claims a day per company: a typo guard, and a brake on misuse.
  if (select count(*) from public.referral_claims where referrer_id = v_ref and created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many leads registered today' using errcode = 'program_limit_exceeded';
  end if;
  insert into public.referral_claims (referrer_id, submitted_by, name, company, email, note, same_domain)
  values (v_ref, (select auth.uid()), btrim(p_name), btrim(p_company), v_email, nullif(btrim(coalesce(p_note, '')), ''),
          private.referral_same_domain(v_ref, v_email))
  returning id into v_id;
  return v_id;
end;
$$;

-- What a referrer may know about the people they referred: first name, a
-- plain status and the rewards each one earned. No contact details, no
-- company name, nothing else of the client's business.
--   status  registered (reserved) | review (held) | joined (a lead)
--           | client (has paid) | ended
create function public.referral_my_referrals(p_org uuid)
returns table (id uuid, first_name text, status text, joined_at timestamptz, reserved_until timestamptz,
               earned_cents bigint, pending_cents bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select r.id, r.first_name,
           case when r.status = 'ended' then 'ended'
                when r.status = 'reserved' then 'registered'
                when r.status = 'held' then 'review'
                when o.status in ('client', 'past') then 'client'
                else 'joined' end,
           r.created_at, case when r.status = 'reserved' then r.reserved_until end,
           coalesce(sum(e.amount_cents) filter (where e.status = 'paid'), 0)::bigint,
           coalesce(sum(e.amount_cents) filter (where e.status in ('pending', 'payable')), 0)::bigint
      from public.referrals r
      join public.referrers f on f.id = r.referrer_id and f.org_id = p_org
      join public.organizations o on o.id = r.org_id
      left join public.reward_earnings e on e.referral_id = r.id
     group by r.id, o.status
     order by r.created_at desc;
end;
$$;

-- The referrer's rewards, newest first, with the referral's first name and
-- the offer's name (what they bought: the reward depends on it).
create function public.referral_my_rewards(p_org uuid)
returns table (id uuid, first_name text, offer_name text, amount_cents integer, credit_cents integer,
               status text, payable_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select e.id, r.first_name, o.name, e.amount_cents, e.credit_cents, e.status, e.payable_at, e.created_at
      from public.reward_earnings e
      join public.referrers f on f.id = e.referrer_id and f.org_id = p_org
      join public.referrals r on r.id = e.referral_id
      left join public.offers o on o.id = e.offer_id
     order by e.created_at desc
     limit 200;
end;
$$;

-- ---------------------------------------------------------------------
-- 8. Team functions (Affiliates screen)
-- ---------------------------------------------------------------------

-- Approves or declines a registered lead (affiliates.manage).
--   approve: a lead already in the pipeline is declined instead, with the
--            standard reason. Otherwise this creates the lead company (no
--            account yet: the team invites them), a deal in "New lead" with
--            source referral, and the referral, reserved for
--            reservation_days.
--   decline: needs a reason; the referrer sees it.
-- Answers {"result": "approved"|"declined"|"in_pipeline", "org_id"}.
create function public.referral_review_claim(p_claim uuid, p_decision text, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_claim public.referral_claims;
  v_org   uuid;
  v_stage uuid;
  v_deal  uuid;
  v_days  integer := private.referral_setting('reservation_days', 90);
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select * into v_claim from public.referral_claims where id = p_claim for update;
  if not found or v_claim.status <> 'in_review' then
    raise exception 'This lead is not waiting for review' using errcode = 'no_data_found';
  end if;

  if p_decision = 'decline' then
    if length(btrim(coalesce(p_reason, ''))) = 0 then
      raise exception 'A reason is needed to decline' using errcode = 'invalid_parameter_value';
    end if;
    update public.referral_claims
       set status = 'declined', decline_reason = left(btrim(p_reason), 300),
           reviewed_by = (select auth.uid()), reviewed_at = now()
     where id = p_claim;
    return jsonb_build_object('result', 'declined');
  elsif p_decision <> 'approve' then
    raise exception 'Unknown decision' using errcode = 'invalid_parameter_value';
  end if;

  -- A lead already in the pipeline cannot be claimed.
  if private.referral_in_pipeline(v_claim.email, v_claim.id) then
    update public.referral_claims
       set status = 'declined', decline_reason = 'This company is already in touch with MioDio.',
           reviewed_by = (select auth.uid()), reviewed_at = now()
     where id = p_claim;
    return jsonb_build_object('result', 'in_pipeline');
  end if;

  insert into public.organizations (name, status) values (left(v_claim.company, 200), 'lead') returning id into v_org;
  select id into v_stage from public.pipeline_stages where key = 'new_lead';
  if v_stage is null then
    select id into v_stage from public.pipeline_stages where outcome = 'open' order by position limit 1;
  end if;
  insert into public.deals (org_id, stage_id, kind, title, source)
  values (v_org, v_stage, 'lead', left(v_claim.company, 200), 'referral') returning id into v_deal;
  insert into public.crm_activities (deal_id, org_id, kind, body, author_id)
  values (v_deal, v_org, 'note',
          'Registered by a referrer and approved. Contact: ' || v_claim.name || ' <' || v_claim.email || '>'
          || coalesce(E'\nTheir note: ' || v_claim.note, ''),
          (select auth.uid()));
  insert into public.referrals (referrer_id, org_id, attribution, status, rule_id, reserved_until, first_name, claim_id, created_by)
  values (v_claim.referrer_id, v_org, 'registered', 'reserved', private.referral_current_rule(v_claim.referrer_id),
          now() + make_interval(days => v_days), private.referral_first_name(v_claim.name), v_claim.id, (select auth.uid()));
  update public.referral_claims
     set status = 'approved', reviewed_by = (select auth.uid()), reviewed_at = now(), org_id = v_org
   where id = p_claim;
  return jsonb_build_object('result', 'approved', 'org_id', v_org);
end;
$$;

-- Renews a reservation by reservation_days from today (or from its end, if
-- that is later). affiliates.manage. Also reopens one that just ran out,
-- if nobody else has claimed the lead meanwhile.
create function public.referral_renew_reservation(p_referral uuid) returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref  public.referrals;
  v_until timestamptz;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select * into v_ref from public.referrals where id = p_referral for update;
  if not found or v_ref.attribution <> 'registered' or v_ref.status not in ('reserved', 'ended')
     or (v_ref.status = 'ended' and exists (select 1 from public.referrals r where r.org_id = v_ref.org_id and r.status <> 'ended')) then
    raise exception 'This reservation cannot be renewed' using errcode = 'no_data_found';
  end if;
  v_until := greatest(now(), coalesce(v_ref.reserved_until, now()))
             + make_interval(days => private.referral_setting('reservation_days', 90));
  update public.referrals set status = 'reserved', reserved_until = v_until, ended_at = null where id = p_referral;
  return v_until;
end;
$$;

-- Sets or changes who referred a lead or client (affiliates.manage, flow 8
-- step 4). p_referrer null removes the referrer. The old referral ends (its
-- rewards stay); the new one locks in the referrer's current rule. The
-- change is in the audit log (row triggers, plus one summary entry).
create function public.referral_set_referrer(p_org uuid, p_referrer uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_old  public.referrals;
  v_new  uuid;
  v_name text;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'No such company' using errcode = 'no_data_found';
  end if;
  if p_referrer is not null and not exists (select 1 from public.referrers where id = p_referrer and status = 'active') then
    raise exception 'No such active referrer' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.referrers where id = p_referrer and org_id = p_org) then
    raise exception 'A company cannot refer itself' using errcode = 'check_violation';
  end if;
  select * into v_old from public.referrals where org_id = p_org and status <> 'ended' for update;
  if found and v_old.referrer_id = p_referrer then
    return v_old.id;   -- nothing to change
  end if;
  if found then
    update public.referrals set status = 'ended', ended_at = now(), held_reason = null where id = v_old.id;
  end if;
  if p_referrer is not null then
    -- The first name of the company's Owner, as their profile shows it.
    select private.referral_first_name(p.display_name) into v_name
      from public.org_members m join public.profiles p on p.user_id = m.user_id
     where m.org_id = p_org and m.role = 'owner' and m.status = 'active'
     order by m.created_at limit 1;
    insert into public.referrals (referrer_id, org_id, attribution, status, rule_id, first_name, created_by)
    values (p_referrer, p_org, 'team', 'active', private.referral_current_rule(p_referrer),
            coalesce(v_name, v_old.first_name), (select auth.uid()))
    returning id into v_new;
  end if;
  perform private.write_audit('referrals.set_referrer', p_org, 'referrals', coalesce(v_new, v_old.id)::text,
    'Changed who referred this company',
    jsonb_build_object('old_referrer', v_old.referrer_id, 'new_referrer', p_referrer));
  return v_new;
end;
$$;

-- Lifts the review hold on a referral (affiliates.manage): its rewards may
-- then become payable. Or ends it (p_keep false): the referrer loses it,
-- and its pending rewards are reversed.
create function public.referral_resolve_hold(p_referral uuid, p_keep boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.referrals where id = p_referral and status = 'held') then
    raise exception 'This referral is not on hold' using errcode = 'no_data_found';
  end if;
  if p_keep then
    update public.referrals set status = 'active', held_reason = null where id = p_referral;
  else
    update public.referrals set status = 'ended', held_reason = null, ended_at = now() where id = p_referral;
    update public.reward_earnings set status = 'reversed', reversed_at = now(), reversal_reason = 'team'
     where referral_id = p_referral and status in ('pending', 'payable');
  end if;
end;
$$;

-- Checks a rule given as JSON and answers it as a clean value, or raises.
--   {"duration": "first_purchase" | "months", "months": 12, "cap_cents": 100000,
--    "credit_bonus_percent": 10,
--    "rates": [{"offer_id": "<uuid>" | null, "kind": "flat", "flat_cents": 25000}
--              | {"offer_id": ..., "kind": "percent", "percent_bps": 1000}, ...]}
-- Exactly one rate has no offer ("every other purchase"); each offer at most
-- once; never an expense offer (expenses never earn).
create function private.reward_rule_check(p_rule jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_rates jsonb := p_rule -> 'rates';
  r jsonb;
begin
  if jsonb_typeof(p_rule) <> 'object' or jsonb_typeof(v_rates) <> 'array'
     or jsonb_array_length(v_rates) not between 1 and 50
     or coalesce(p_rule ->> 'duration', '') not in ('first_purchase', 'months')
     or ((p_rule ->> 'duration') = 'months') <> (p_rule ? 'months' and jsonb_typeof(p_rule -> 'months') = 'number')
     or (select count(*) from jsonb_array_elements(v_rates) x where jsonb_typeof(x -> 'offer_id') is distinct from 'string') <> 1
     or (select count(distinct x ->> 'offer_id') from jsonb_array_elements(v_rates) x where x ->> 'offer_id' is not null)
        <> (select count(*) from jsonb_array_elements(v_rates) x where x ->> 'offer_id' is not null) then
    raise exception 'Bad reward rule' using errcode = 'invalid_parameter_value';
  end if;
  for r in select * from jsonb_array_elements(v_rates) loop
    if (r ->> 'kind') not in ('flat', 'percent')
       or ((r ->> 'kind') = 'flat' and coalesce((r ->> 'flat_cents')::integer, -1) not between 0 and 10000000)
       or ((r ->> 'kind') = 'percent' and coalesce((r ->> 'percent_bps')::integer, -1) not between 0 and 10000)
       or ((r ->> 'offer_id') is not null and not exists (
             select 1 from public.offers o where o.id = (r ->> 'offer_id')::uuid and o.offer_type <> 'expense')) then
      raise exception 'Bad reward rate' using errcode = 'invalid_parameter_value';
    end if;
  end loop;
  return p_rule;
end;
$$;
revoke all on function private.reward_rule_check(jsonb) from public, anon, authenticated, service_role;

-- Adds one rule with its rates; answers its id.
create function private.reward_rule_insert(p_scope text, p_referrer uuid, p_rule jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.reward_rules (scope, referrer_id, duration, months, cap_cents, credit_bonus_percent, created_by)
  values (p_scope, p_referrer, p_rule ->> 'duration',
          case when p_rule ->> 'duration' = 'months' then (p_rule ->> 'months')::integer end,
          nullif((p_rule ->> 'cap_cents')::integer, 0), nullif((p_rule ->> 'credit_bonus_percent')::integer, 0),
          (select auth.uid()))
  returning id into v_id;
  insert into public.reward_rates (rule_id, offer_id, kind, flat_cents, percent_bps)
  select v_id, (x ->> 'offer_id')::uuid, x ->> 'kind',
         case when x ->> 'kind' = 'flat' then (x ->> 'flat_cents')::integer end,
         case when x ->> 'kind' = 'percent' then (x ->> 'percent_bps')::integer end
    from jsonb_array_elements(p_rule -> 'rates') x;
  return v_id;
end;
$$;
revoke all on function private.reward_rule_insert(text, uuid, jsonb) from public, anon, authenticated, service_role;

-- THE one function that changes rewards (flow 8, steps 13 and 14).
-- rewards.manage (superadmins) only. The preview calls it with
-- p_apply = false: the same counting, nothing saved, so the numbers on
-- screen are the numbers applied.
--   p_target       client_default | partner_default | referrers
--   p_referrers    for 'referrers': the people ticked; null = everyone
--   p_rule         the new terms (see reward_rule_check)
--   p_keep_custom  for 'referrers': people who already have custom rates
--                  keep them (true) or get the new ones (false)
--   p_move_existing  existing referrals move to the new rule (their later
--                  payments only; earned rewards never change)
-- Answers {"people", "custom", "kept", "moved"}:
--   people  how many people the change reaches
--   custom  how many of the chosen (or, for a default, of all) people have
--           custom rates
--   kept    how many custom-rate people were left as they are
--   moved   how many existing referrals move to the new rule
create function public.reward_change(
  p_target text, p_referrers uuid[], p_rule jsonb, p_keep_custom boolean, p_move_existing boolean, p_apply boolean
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_rule     jsonb;
  v_old      uuid;
  v_new      uuid;
  v_people   integer := 0;
  v_custom   integer := 0;
  v_kept     integer := 0;
  v_moved    integer := 0;
  v_type     text;
  v_list     jsonb := '[]'::jsonb;
  f          record;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('rewards.manage', null) then
    raise exception 'Only a superadmin can change rewards' using errcode = 'insufficient_privilege';
  end if;
  v_rule := private.reward_rule_check(p_rule);

  if p_target in ('client_default', 'partner_default') then
    v_type := case when p_target = 'client_default' then 'client' else 'partner' end;
    select id into v_old from public.reward_rules where scope = p_target and retired_at is null;
    -- People who follow this default, and people of that type on custom rates.
    select count(*) filter (where c.id is null), count(*) filter (where c.id is not null)
      into v_people, v_custom
      from public.referrers r
      left join public.reward_rules c on c.scope = 'referrer' and c.referrer_id = r.id and c.retired_at is null
     where r.type = v_type and r.status <> 'removed';
    v_kept := v_custom;
    if p_move_existing then
      select count(*) into v_moved from public.referrals where rule_id = v_old and status <> 'ended';
    end if;
    if p_apply then
      update public.reward_rules set retired_at = now() where id = v_old;
      v_new := private.reward_rule_insert(p_target, null, v_rule);
      if p_move_existing then
        update public.referrals set rule_id = v_new where rule_id = v_old and status <> 'ended';
      end if;
      v_list := jsonb_build_array(jsonb_build_object('scope', p_target, 'old_rule', v_old, 'new_rule', v_new));
    end if;
  elsif p_target = 'referrers' then
    for f in
      select r.id, c.id as custom_id
        from public.referrers r
        left join public.reward_rules c on c.scope = 'referrer' and c.referrer_id = r.id and c.retired_at is null
       where r.status <> 'removed' and (p_referrers is null or r.id = any (p_referrers))
       order by r.created_at
    loop
      if f.custom_id is not null then v_custom := v_custom + 1; end if;
      if f.custom_id is not null and p_keep_custom then
        v_kept := v_kept + 1;
        continue;
      end if;
      v_people := v_people + 1;
      v_old := private.referral_current_rule(f.id);
      if p_move_existing then
        v_moved := v_moved + (select count(*) from public.referrals where referrer_id = f.id and status <> 'ended');
      end if;
      if p_apply then
        if f.custom_id is not null then
          update public.reward_rules set retired_at = now() where id = f.custom_id;
        end if;
        v_new := private.reward_rule_insert('referrer', f.id, v_rule);
        if p_move_existing then
          update public.referrals set rule_id = v_new where referrer_id = f.id and status <> 'ended';
        end if;
        v_list := v_list || jsonb_build_object('referrer', f.id, 'old_rule', v_old, 'new_rule', v_new);
      end if;
    end loop;
  else
    raise exception 'Unknown target' using errcode = 'invalid_parameter_value';
  end if;

  if p_apply then
    -- One entry that lists each person with the old and the new rule.
    perform private.write_audit('rewards.change', null, 'reward_rules', null,
      'Changed referral rewards (' || p_target || ')',
      jsonb_build_object('target', p_target, 'changes', v_list, 'moved_referrals', v_moved,
                         'kept_custom', v_kept, 'rule', v_rule));
  end if;
  return jsonb_build_object('people', v_people, 'custom', v_custom, 'kept', v_kept, 'moved', v_moved);
end;
$$;

-- The Affiliates list: everyone who can refer, with what they brought in.
-- (affiliates.manage or rewards.manage)
create function public.affiliates_overview()
returns table (referrer_id uuid, type text, name text, status text, reward_form text, rule_id uuid,
               custom boolean, referrals bigint, clients bigint, revenue_cents bigint,
               earned_cents bigint, paid_cents bigint, clicks bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.works_on_referrals() then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select f.id, f.type, coalesce(f.brand_name, o.name), f.status, f.reward_form,
           private.referral_current_rule(f.id),
           exists (select 1 from public.reward_rules c where c.scope = 'referrer' and c.referrer_id = f.id and c.retired_at is null),
           (select count(*) from public.referrals r where r.referrer_id = f.id and r.status <> 'ended'),
           (select count(*) from public.referrals r join public.organizations x on x.id = r.org_id
             where r.referrer_id = f.id and r.status <> 'ended' and x.status in ('client', 'past')),
           p.revenue_cents, p.earned_cents, p.paid_cents,
           (select count(*) from public.referral_clicks k where k.referrer_id = f.id)
      from public.referrers f
      left join public.organizations o on o.id = f.org_id
      left join public.referral_program_report p on p.referrer_id = f.id
     order by coalesce(f.brand_name, o.name);
end;
$$;

-- ---------------------------------------------------------------------
-- 9. Server functions (secret key only)
-- ---------------------------------------------------------------------

-- Records one visit that arrived with a code. Answers true when the code
-- belongs to an active referrer (the public route answers the same either way).
create function public.referral_record_click(p_code text, p_page text) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_code uuid;
  v_ref  uuid;
begin
  select c.id, c.referrer_id into v_code, v_ref
    from public.referral_codes c join public.referrers f on f.id = c.referrer_id and f.status = 'active'
   where lower(c.code) = lower(p_code);
  if v_code is null then return false; end if;
  insert into public.referral_clicks (code_id, referrer_id, page) values (v_code, v_ref, left(p_page, 300));
  return true;
end;
$$;

-- Links a NEW lead company to its referrer (flow 8, step 2). Called by the
-- server right after the lead account was created (src/lib/capture/writes.ts,
-- finishLeadSignup). Leads already in the pipeline never get here: only a
-- company created moments ago is passed in.
-- Which referrer, in order:
--   1. a registered lead approved for this email whose reservation is still
--      running (a reservation beats any link or code);
--   2. the code saved with the site chat (typed in the chat, or the ?ref=
--      code the site passed);
--   3. the portal's own cookie code (from a /r/<code> link).
-- Self-referrals are refused (the person belongs to the referrer company);
-- a shared email domain holds the referral for review.
-- Answers {"referral_id", "referrer_org"} or null when nothing applies.
create function public.referral_attribute_new_lead(p_org uuid, p_user uuid, p_cookie_code text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email  text;
  v_ref    uuid;
  v_how    text;
  v_claim  public.referral_claims;
  v_name   text;
  v_held   boolean;
  v_id     uuid;
  v_code   text;
begin
  if exists (select 1 from public.referrals where org_id = p_org) then return null; end if;
  select lower(u.email), private.referral_first_name(coalesce(p.display_name,
           u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'))
    into v_email, v_name
    from auth.users u left join public.profiles p on p.user_id = u.id
   where u.id = p_user;
  if v_email is null then return null; end if;

  -- 1. A running reservation for this address.
  select c.* into v_claim from public.referral_claims c
    join public.referrals r on r.claim_id = c.id and r.status = 'reserved' and r.reserved_until > now()
   where c.email = v_email and c.status = 'approved'
   order by c.reviewed_at desc limit 1;
  if v_claim.id is not null then
    v_ref := v_claim.referrer_id;
    v_how := 'registered';
    -- The placeholder company made at approval hands its referral over.
    update public.referrals set status = 'ended', ended_at = now()
     where claim_id = v_claim.id and status = 'reserved';
  else
    -- 2. The chat's code, else 3. the portal cookie's code.
    select s.referral_code into v_code from public.intake_sessions s
     where s.org_id = p_org and s.referral_code is not null order by s.created_at desc limit 1;
    if v_code is null then v_code := p_cookie_code; end if;
    if v_code is null then return null; end if;
    select c.referrer_id into v_ref
      from public.referral_codes c join public.referrers f on f.id = c.referrer_id and f.status = 'active'
     where lower(c.code) = lower(v_code);
    if v_ref is null then return null; end if;
    v_how := 'link';
  end if;

  -- Self-referral: the person is one of the referrer company's people.
  if private.referral_is_self(v_ref, v_email) then return null; end if;
  v_held := private.referral_same_domain(v_ref, v_email);

  insert into public.referrals (referrer_id, org_id, attribution, status, held_reason, rule_id, first_name, claim_id)
  values (v_ref, p_org, v_how, case when v_held then 'held' else 'active' end,
          case when v_held then 'same_domain' end, private.referral_current_rule(v_ref),
          coalesce(v_name, private.referral_first_name(v_claim.name)), v_claim.id)
  returning id into v_id;
  return jsonb_build_object('referral_id', v_id,
    'referrer_org', (select org_id from public.referrers where id = v_ref), 'held', v_held);
end;
$$;

-- The daily job (GET /api/jobs/referrals):
--   1. rewards whose hold ended become payable; a CREDIT reward is added to
--      public.credits for the referrer's company right away (plus the
--      rule's credit bonus) and marked paid. It comes off their next
--      invoice (src/lib/billing/invoices.ts takes the oldest open credit).
--      Cash (stage 3) stays payable for the monthly payout. A referral held
--      for review keeps its rewards pending.
--   2. reservations that ran out without a purchase end: the lead is open
--      again (unless the team renews it).
-- Answers {"credited", "payable", "ended"}.
create function public.referral_release_rewards() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e          record;
  v_credit   uuid;
  v_amount   integer;
  v_credited integer := 0;
  v_payable  integer := 0;
  v_ended    integer := 0;
begin
  for e in
    select x.id, x.amount_cents, f.org_id as referrer_org, f.reward_form, rr.credit_bonus_percent
      from public.reward_earnings x
      join public.referrals r on r.id = x.referral_id and r.status <> 'held'
      join public.referrers f on f.id = x.referrer_id
      join public.reward_rules rr on rr.id = x.rule_id
     where x.status = 'pending' and x.payable_at <= now()
     order by x.payable_at
     for update of x skip locked
  loop
    if e.reward_form = 'credit' and e.referrer_org is not null then
      v_amount := e.amount_cents + round(e.amount_cents * coalesce(e.credit_bonus_percent, 0) / 100.0)::integer;
      insert into public.credits (org_id, kind, amount_cents) values (e.referrer_org, 'referral', v_amount)
      returning id into v_credit;
      update public.reward_earnings
         set status = 'paid', form = 'credit', credit_id = v_credit, credit_cents = v_amount, paid_at = now()
       where id = e.id;
      v_credited := v_credited + 1;
    else
      update public.reward_earnings set status = 'payable', form = e.reward_form where id = e.id;
      v_payable := v_payable + 1;
    end if;
  end loop;

  with gone as (
    update public.referrals r set status = 'ended', ended_at = now()
     where r.status = 'reserved' and r.reserved_until <= now()
       and not exists (select 1 from public.invoices i where i.org_id = r.org_id and i.status = 'paid')
    returning 1)
  select count(*) into v_ended from gone;

  return jsonb_build_object('credited', v_credited, 'payable', v_payable, 'ended', v_ended);
end;
$$;

-- A refund or a lost dispute took back an invoice's money (flow 8, step 12):
-- its rewards are reversed. A reward already added as credit takes its
-- credit back when none of it was used yet; when some was used, the reward
-- is still marked reversed and the answer says so, for the team to settle
-- by hand (the audit log has an entry). Answers {"reversed", "credit_used"}.
create function public.referral_reverse_invoice(p_invoice uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e         record;
  v_count   integer := 0;
  v_used    integer := 0;
begin
  if p_reason not in ('refund', 'dispute') then
    raise exception 'Unknown reason' using errcode = 'invalid_parameter_value';
  end if;
  for e in select x.id, x.credit_id, x.org_id from public.reward_earnings x
            where x.invoice_id = p_invoice and x.status <> 'reversed' for update loop
    update public.reward_earnings set status = 'reversed', reversed_at = now(), reversal_reason = p_reason where id = e.id;
    v_count := v_count + 1;
    if e.credit_id is not null then
      if exists (select 1 from public.invoices i where i.credit_id = e.credit_id and i.status <> 'void') then
        v_used := v_used + 1;
        perform private.write_audit('referrals.reversal_credit_used', e.org_id, 'reward_earnings', e.id::text,
          'A reversed referral reward was already used as credit: settle by hand', '{}'::jsonb);
      else
        update public.credits set status = 'void' where id = e.credit_id;
      end if;
    end if;
  end loop;
  return jsonb_build_object('reversed', v_count, 'credit_used', v_used);
end;
$$;

-- Who hears that a lead was registered: every active team member holding
-- affiliates.manage.
create function public.referral_alert_team() returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$
  select s.user_id from public.staff_members s
   where s.active and private.user_has_permission(s.user_id, 'affiliates.manage', null)
$$;

-- ---------------------------------------------------------------------
-- 10. The program report (flow 8, step 18)
-- ---------------------------------------------------------------------
-- For each referrer: what their referred clients paid (invoices paid since
-- the referral began, before tax) against the rewards earned (not reversed)
-- and paid. Runs with the reader's own rights (security_invoker), so only
-- the team members who may read invoices and rewards see numbers.
create view public.referral_program_report with (security_invoker = true) as
  select f.id as referrer_id,
         coalesce((select sum(i.amount_paid_cents - i.tax_cents)
                     from public.referrals r join public.invoices i on i.org_id = r.org_id
                    where r.referrer_id = f.id and i.status = 'paid' and i.paid_at >= r.created_at), 0)::bigint as revenue_cents,
         coalesce((select sum(e.amount_cents) from public.reward_earnings e
                    where e.referrer_id = f.id and e.status <> 'reversed'), 0)::bigint as earned_cents,
         coalesce((select sum(e.amount_cents) from public.reward_earnings e
                    where e.referrer_id = f.id and e.status = 'paid'), 0)::bigint as paid_cents
    from public.referrers f;
revoke all on public.referral_program_report from public, anon, authenticated, service_role;
grant select on public.referral_program_report to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11. Who may call which function
-- ---------------------------------------------------------------------
revoke all on function
  public.referral_my_program(uuid), public.referral_rename_code(uuid, text),
  public.referral_register_lead(uuid, text, text, text, text), public.referral_my_referrals(uuid),
  public.referral_my_rewards(uuid), public.referral_review_claim(uuid, text, text),
  public.referral_renew_reservation(uuid), public.referral_set_referrer(uuid, uuid),
  public.referral_resolve_hold(uuid, boolean),
  public.reward_change(text, uuid[], jsonb, boolean, boolean, boolean), public.affiliates_overview(),
  public.referral_record_click(text, text), public.referral_attribute_new_lead(uuid, uuid, text),
  public.referral_release_rewards(), public.referral_reverse_invoice(uuid, text), public.referral_alert_team()
  from public, anon, authenticated, service_role;
-- Signed-in people: each function checks its own permission key.
grant execute on function
  public.referral_my_program(uuid), public.referral_rename_code(uuid, text),
  public.referral_register_lead(uuid, text, text, text, text), public.referral_my_referrals(uuid),
  public.referral_my_rewards(uuid), public.referral_review_claim(uuid, text, text),
  public.referral_renew_reservation(uuid), public.referral_set_referrer(uuid, uuid),
  public.referral_resolve_hold(uuid, boolean),
  public.reward_change(text, uuid[], jsonb, boolean, boolean, boolean), public.affiliates_overview()
  to authenticated;
-- The server only.
grant execute on function
  public.referral_record_click(text, text), public.referral_attribute_new_lead(uuid, uuid, text),
  public.referral_release_rewards(), public.referral_reverse_invoice(uuid, text), public.referral_alert_team()
  to service_role;
