-- =====================================================================
-- Stage 3: the PARTNER PROGRAM and CASH PAYOUTS
-- (Build spec "Referrals and rewards" and flow 8, steps 7 to 18; Stripe
-- specifics "Cash payouts"; plan "What partners see", "Affiliates" >
-- Payouts tab, payout settings, program report.)
--
-- Stage 2 (migration 20261212109000_referrals.sql) built client referrals
-- that earn CREDIT. This file adds, in plain words:
--
--   1. Partners. Someone applies (in the portal, or on the marketing site
--      through POST /api/partners/apply); a team member with
--      affiliates.manage approves. Approval makes a `referrers` row of type
--      'partner' with a code. Partners start on CASH (owner's decision).
--      Partners get their own functions (partner_my_program, ...) that show
--      their link, their referrals by FIRST NAME and CITY with what each
--      bought, their rewards and payouts. Never contact details.
--   2. Credit or cash. A partner chooses for themselves; for a client
--      company only its Owner (referrals.payout_choice). Choosing credit
--      turns cash that is payable but not yet in a payout into credit
--      (plus the rule's credit bonus). Nothing already paid changes.
--   3. The W-9 (public.referrer_tax_forms). Needed before any cash payout.
--      The tax ID itself is SEALED by the server with the vault key pair
--      (src/lib/crypto/seal.ts) and stored in private.referrer_tax_ids;
--      the table keeps only its last four digits.
--   4. Payouts (public.payouts, public.payout_runs). On the 1st of each
--      month the daily job (GET /api/jobs/payouts) turns each referrer's
--      payable cash into ONE payout. The rules (minimum, approval, instant
--      fee, first payout, fraud flag, W-9) are worked out in TypeScript
--      (src/lib/payouts/rules.ts, unit-tested) and checked AGAIN here by
--      public.payout_create, so the database never accepts a payout that
--      breaks them. A payout waits for payouts.approve (superadmins) when
--      it is above the approval amount, when it is the referrer's first,
--      or when one of its referrals was held by the fraud checks.
--   5. Payout settings in the existing "referrals" settings row (only
--      rewards.manage changes it): min_payout_cents 5000 ($50),
--      approval_cents 50000 ($500), instant_fee_cents 250 ($2.50).
--   6. Reports: the program report view gains credit and cash columns;
--      payout_tax_year_report flags referrers paid at or above the 1099-NEC
--      threshold ($2,000 for 2026).
--
-- Money is whole cents (USD). Every new table: RLS on, the two safety
-- locks (staff need two-factor; read-only while viewing as a client), the
-- audit trigger, and personal text kept out of the audit log.
-- Tests: tests/db/partners.test.ts (who reads and writes what) and
-- tests/payouts-rules.test.ts, tests/payouts-run.test.ts (the rules).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. New columns on the stage 2 tables
-- ---------------------------------------------------------------------

-- referrers:
--   payout_method     standard (free bank transfer) | instant (minutes; the
--                     referrer pays the instant fee)
--   stripe_recipient_id  the Stripe Global Payouts recipient (an account id);
--                     the portal keeps nothing else of the bank details
--   recipient_status  none | pending (form started) | ready (can be paid)
--   invite_email      a partner approved before they had an account: the
--                     account with this (confirmed) email claims the row
--   credit_org_id     a PARTNER who takes credit: the company that holds it
--                     (their own lead or client company; made if needed)
--   terms_version     the partner terms version they accepted
alter table public.referrers
  add column payout_method       text not null default 'standard' check (payout_method in ('standard', 'instant')),
  add column stripe_recipient_id text unique check (stripe_recipient_id ~ '^[A-Za-z0-9_]{3,200}$'),
  add column recipient_status    text not null default 'none' check (recipient_status in ('none', 'pending', 'ready')),
  add column invite_email        text check (invite_email = lower(invite_email) and length(invite_email) <= 320),
  add column credit_org_id       uuid references public.organizations (id) on delete set null,
  add column terms_version       text check (terms_version ~ '^[a-z0-9.-]{1,40}$'),
  -- A partner is a person: an account, or an approved address waiting for one.
  add constraint referrers_partner_person check (type <> 'partner' or user_id is not null or invite_email is not null);
-- One partner row per person.
create unique index referrers_one_partner_per_user on public.referrers (user_id) where type = 'partner';
create index referrers_invite_email_idx on public.referrers (invite_email) where invite_email is not null;

-- referrals.was_held: this referral was ever held by the fraud checks
-- (shared email domain). It stays true after the team lifts the hold, so
-- the payout that later carries its rewards waits for approval (step 9).
alter table public.referrals add column was_held boolean not null default false;
update public.referrals set was_held = true where status = 'held';
create function private.referrals_mark_held() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'held' then new.was_held := true; end if;
  return new;
end;
$$;
create trigger referrals_mark_held before insert or update on public.referrals
  for each row execute function private.referrals_mark_held();
revoke all on function private.referrals_mark_held() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. New tables
-- ---------------------------------------------------------------------

-- Someone who wants to become a partner.
--   user_id     their account when they applied signed in; empty when they
--               applied on the marketing site
--   status      in_review | approved | declined (affiliates.manage)
--   source      portal | site
--   terms_*     the partner terms they accepted with the application
create table public.partner_applications (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid references auth.users (id) on delete set null,
  email             text not null check (email = lower(email) and length(email) <= 320
                      and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  name              text not null check (length(btrim(name)) between 1 and 120),
  brand_name        text check (length(brand_name) <= 100),
  website           text check (length(website) <= 300),
  promotion         text check (length(promotion) <= 1000),
  source            text not null check (source in ('portal', 'site')),
  terms_version     text not null check (terms_version ~ '^[a-z0-9.-]{1,40}$'),
  terms_accepted_at timestamptz not null default now(),
  status            text not null default 'in_review' check (status in ('in_review', 'approved', 'declined')),
  decline_reason    text check (length(decline_reason) <= 300),
  reviewed_by       uuid references auth.users (id) on delete set null,
  reviewed_at       timestamptz,
  referrer_id       uuid references public.referrers (id) on delete set null,
  created_at        timestamptz not null default now(),
  check (status <> 'declined' or decline_reason is not null)
);
-- One open application per address.
create unique index partner_applications_one_open on public.partner_applications (email) where status = 'in_review';
create index partner_applications_user_idx on public.partner_applications (user_id);

-- One monthly payout run (the 1st of a month).
--   built_at            the job finished building its payouts
--   statements_sent_at  the monthly statements were claimed for sending
create table public.payout_runs (
  run_month          date primary key check (extract(day from run_month) = 1),
  started_at         timestamptz not null default now(),
  built_at           timestamptz,
  payouts            integer not null default 0 check (payouts >= 0),
  total_cents        bigint not null default 0 check (total_cents >= 0),
  statements_sent_at timestamptz
);

-- One cash payout to one referrer (Build spec "payouts").
--   amount_cents   the referrer's payable cash rewards, minus any reward
--                  that was reversed after it had been paid (step 12)
--   fee_cents      the instant transfer fee (0 for a standard transfer)
--   net_cents      what reaches the bank: amount - fee
--   status         waiting_approval | approved | sent | paid | failed | held
--                  | cancelled (fell under the minimum before it was sent)
--   approval_reasons  why it waits: over_limit, first_payout, fraud_flag
--   stripe_payout_id  the Stripe OutboundPayment id once sent
--   failure_reason    Stripe's short reason code, never a message
create table public.payouts (
  id               uuid primary key default gen_random_uuid(),
  referrer_id      uuid not null references public.referrers (id) on delete cascade,
  run_month        date not null references public.payout_runs (run_month),
  amount_cents     integer not null check (amount_cents > 0),
  fee_cents        integer not null default 0 check (fee_cents >= 0),
  net_cents        integer not null check (net_cents > 0),
  method           text not null check (method in ('standard', 'instant')),
  status           text not null check (status in ('waiting_approval', 'approved', 'sent', 'paid', 'failed', 'held', 'cancelled')),
  approval_reasons text[] not null default '{}'
                     check (approval_reasons <@ array['over_limit', 'first_payout', 'fraud_flag']::text[]),
  approved_by      uuid references auth.users (id) on delete set null,
  approved_at      timestamptz,
  held_by          uuid references auth.users (id) on delete set null,
  held_at          timestamptz,
  hold_reason      text check (length(hold_reason) <= 300),
  stripe_payout_id text unique check (stripe_payout_id ~ '^[A-Za-z0-9_]{3,200}$'),
  failure_reason   text check (failure_reason ~ '^[a-z0-9_]{1,60}$'),
  sent_at          timestamptz,
  paid_at          timestamptz,
  failed_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (net_cents = amount_cents - fee_cents)
);
-- One live payout per referrer and month (a failed or cancelled one does
-- not block the next try).
create unique index payouts_one_per_month on public.payouts (referrer_id, run_month)
  where status not in ('failed', 'cancelled');
create index payouts_referrer_idx on public.payouts (referrer_id, created_at desc);
create index payouts_status_idx on public.payouts (status);

-- Which payout carried each cash reward, and which payout took back a
-- reward that was reversed after it had been paid.
alter table public.reward_earnings
  add column payout_id          uuid references public.payouts (id) on delete set null,
  add column clawback_payout_id uuid references public.payouts (id) on delete set null;
create index reward_earnings_payout_idx on public.reward_earnings (payout_id) where payout_id is not null;
create index reward_earnings_cash_due_idx on public.reward_earnings (referrer_id)
  where status = 'payable' and form = 'cash' and payout_id is null;

-- The W-9 a referrer signs before a first cash payout. Never edited: a new
-- form replaces the old one (status 'superseded'). The tax ID is in
-- private.referrer_tax_ids, sealed; here only its last four digits.
create table public.referrer_tax_forms (
  id                   uuid primary key default gen_random_uuid(),
  referrer_id          uuid not null references public.referrers (id) on delete cascade,
  legal_name           text not null check (length(btrim(legal_name)) between 1 and 200),
  business_name        text check (length(business_name) <= 200),
  tax_classification   text not null check (tax_classification in (
                         'individual', 'c_corp', 's_corp', 'partnership', 'trust_estate', 'llc_c', 'llc_s', 'llc_p', 'other')),
  classification_other text check (length(classification_other) <= 100),
  address_line1        text not null check (length(btrim(address_line1)) between 1 and 200),
  address_line2        text check (length(address_line2) <= 200),
  city                 text not null check (length(btrim(city)) between 1 and 100),
  state                text not null check (state ~ '^[A-Z]{2}$'),
  postal_code          text not null check (postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'),
  tin_type             text not null check (tin_type in ('ssn', 'ein')),
  tin_last4            text not null check (tin_last4 ~ '^[0-9]{4}$'),
  form_version         text not null check (form_version ~ '^[A-Za-z0-9 .()-]{1,40}$'),
  -- The signature record: who signed, the name they typed, when, from where.
  -- Names and emails are kept as text (they outlive an account).
  signed_name          text not null check (length(btrim(signed_name)) between 1 and 200),
  signed_by            uuid references auth.users (id) on delete set null,
  signed_email         text check (length(signed_email) <= 320),
  signed_ip            inet,
  signed_ip_source     text check (signed_ip_source in ('portal_signed', 'edge', 'reported')),
  signed_at            timestamptz not null default now(),
  status               text not null default 'active' check (status in ('active', 'superseded')),
  created_at           timestamptz not null default now(),
  check (tax_classification <> 'other' or classification_other is not null)
);
create unique index referrer_tax_forms_one_active on public.referrer_tax_forms (referrer_id) where status = 'active';

-- The sealed tax ID of one W-9 (same parts and sizes as private.vault_secrets).
-- No API role ever reads this table; the accountant export opens it on the
-- server (src/lib/payouts/tax-forms.ts) with VAULT_SECRET_KEY.
create table private.referrer_tax_ids (
  form_id        uuid primary key references public.referrer_tax_forms (id) on delete cascade,
  key_id         uuid not null references private.vault_keys (id) on delete restrict,
  format         smallint not null check (format = 1),
  kem_ciphertext bytea not null check (octet_length(kem_ciphertext) = 1120),
  wrapped_key    bytea not null check (octet_length(wrapped_key) = 48),
  wrap_iv        bytea not null check (octet_length(wrap_iv) = 12),
  iv             bytea not null check (octet_length(iv) = 12),
  ciphertext     bytea not null check (octet_length(ciphertext) between 17 and 4096),
  created_at     timestamptz not null default now()
);
revoke all on private.referrer_tax_ids from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Rules that keep the records honest
-- ---------------------------------------------------------------------

-- A W-9 is never edited: only active -> superseded. Removed only by the
-- retention job (app.retention_delete on).
create function private.referrer_tax_forms_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.retention_delete', true) = 'on' then return old; end if;
    raise exception 'Tax forms are never deleted' using errcode = 'insufficient_privilege';
  end if;
  if old.status = 'active' and new.status = 'superseded'
     and (to_jsonb(old) - 'status') = (to_jsonb(new) - 'status') then
    return new;
  end if;
  raise exception 'A signed tax form is never changed: sign a new one' using errcode = 'insufficient_privilege';
end;
$$;
create trigger referrer_tax_forms_guard before update or delete on public.referrer_tax_forms
  for each row execute function private.referrer_tax_forms_guard();

-- Payouts are tax records: never deleted (except by the retention job).
create function private.payouts_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.retention_delete', true) = 'on' then return old; end if;
    raise exception 'Payouts are never deleted' using errcode = 'insufficient_privilege';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger payouts_guard before update or delete on public.payouts
  for each row execute function private.payouts_guard();
revoke all on function private.referrer_tax_forms_guard(), private.payouts_guard()
  from public, anon, authenticated, service_role;

create trigger audit after insert or update or delete on public.partner_applications
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.payout_runs
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.payouts
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.referrer_tax_forms
  for each row execute function private.audit_row_change();

-- Personal details and free text stay out of the audit log's values.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('referrers', 'invite_email'),
  ('partner_applications', 'email'),
  ('partner_applications', 'name'),
  ('partner_applications', 'brand_name'),
  ('partner_applications', 'website'),
  ('partner_applications', 'promotion'),
  ('partner_applications', 'decline_reason'),
  ('payouts', 'hold_reason'),
  ('referrer_tax_forms', 'legal_name'),
  ('referrer_tax_forms', 'business_name'),
  ('referrer_tax_forms', 'classification_other'),
  ('referrer_tax_forms', 'address_line1'),
  ('referrer_tax_forms', 'address_line2'),
  ('referrer_tax_forms', 'city'),
  ('referrer_tax_forms', 'state'),
  ('referrer_tax_forms', 'postal_code'),
  ('referrer_tax_forms', 'tin_last4'),
  ('referrer_tax_forms', 'signed_name'),
  ('referrer_tax_forms', 'signed_email'),
  ('referrer_tax_forms', 'signed_ip');

-- ---------------------------------------------------------------------
-- 4. Payout settings (owner's decisions, December 2026), in the referral
--    settings row that only rewards.manage (superadmins) may change.
--      min_payout_cents   5000   a smaller balance rolls over to next month
--      approval_cents     50000  a payout ABOVE this waits for approval
--      instant_fee_cents  250    taken off an instant transfer
-- ---------------------------------------------------------------------
update public.settings
   set value = value || '{"min_payout_cents": 5000, "approval_cents": 50000, "instant_fee_cents": 250}'::jsonb,
       description = 'Referral program: days a referral link is remembered, days a registered lead stays reserved, days a reward is held before it pays, and the cash payout rules (minimum, approval amount, instant fee)'
 where key = 'referrals';

-- ---------------------------------------------------------------------
-- 5. Who is who (helpers; the stage 2 ones now know partners too)
-- ---------------------------------------------------------------------

-- The referrers the signed-in person acts for: their client company's row
-- (referrals.share) and, new, their own partner row.
create or replace function private.my_referrer_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select r.id from public.referrers r
   where r.type = 'client'
     and r.org_id in (select private.my_org_ids())
     and private.has_permission('referrals.share', r.org_id)
  union
  select r.id from public.referrers r
   where r.type = 'partner' and r.user_id = (select auth.uid())
$$;

-- The referrers whose MONEY choices the signed-in person makes: a partner
-- for themselves; a client company's Owner (referrals.payout_choice).
create function private.my_managed_referrer_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select r.id from public.referrers r
   where r.type = 'client'
     and r.org_id in (select private.my_org_ids())
     and private.has_permission('referrals.payout_choice', r.org_id)
  union
  select r.id from public.referrers r
   where r.type = 'partner' and r.user_id = (select auth.uid())
$$;

-- The signed-in person's own partner row, if they are a partner.
create function private.my_partner_id() returns uuid
language sql stable security definer set search_path = ''
as $$ select r.id from public.referrers r where r.type = 'partner' and r.user_id = (select auth.uid()) $$;

-- Self-referral now also covers a partner's own address.
create or replace function private.referral_is_self(p_referrer uuid, p_email text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.referrers f
      join public.org_members m on m.org_id = f.org_id
      join auth.users u on u.id = m.user_id
     where f.id = p_referrer and lower(u.email) = lower(p_email))
  or exists (
    select 1 from public.referrers f
      left join auth.users u on u.id = f.user_id
     where f.id = p_referrer and f.type = 'partner'
       and lower(p_email) in (lower(u.email), f.invite_email))
$$;

-- The shared-domain hold now also covers a partner's own address.
create or replace function private.referral_same_domain(p_referrer uuid, p_email text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select not private.referral_common_domain(split_part(lower(p_email), '@', 2))
     and (exists (
       select 1 from public.referrers f
         join public.org_members m on m.org_id = f.org_id and m.status = 'active'
         join auth.users u on u.id = m.user_id
        where f.id = p_referrer
          and split_part(lower(u.email), '@', 2) = split_part(lower(p_email), '@', 2))
     or exists (
       select 1 from public.referrers f
         left join auth.users u on u.id = f.user_id
        where f.id = p_referrer and f.type = 'partner'
          and split_part(lower(coalesce(u.email, f.invite_email)), '@', 2) = split_part(lower(p_email), '@', 2)))
$$;

-- Does this referrer have a signed W-9 on file?
create function private.referrer_has_w9(p_referrer uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.referrer_tax_forms t where t.referrer_id = p_referrer and t.status = 'active') $$;

-- One payout setting, in cents.
create function private.payout_setting(p_name text) returns integer
language sql stable security definer set search_path = ''
as $$
  select private.referral_setting(p_name,
    case p_name when 'min_payout_cents' then 5000 when 'approval_cents' then 50000 when 'instant_fee_cents' then 250 end)
$$;

-- Adds a credit reward for a referrer (with the rule's credit bonus) and
-- answers the credits row and its amount. Used when a reward is released
-- as credit and when a referrer switches payable cash to credit.
create function private.referral_add_credit(p_org uuid, p_amount integer, p_bonus_percent integer,
  out credit_id uuid, out credit_cents integer)
language plpgsql security definer set search_path = ''
as $$
begin
  credit_cents := p_amount + round(p_amount * coalesce(p_bonus_percent, 0) / 100.0)::integer;
  insert into public.credits (org_id, kind, amount_cents) values (p_org, 'referral', credit_cents)
  returning id into credit_id;
end;
$$;

-- The company that holds a referrer's CREDIT: a client company's own row;
-- a partner's credit_org_id. Null: a partner with no company yet.
create function private.referrer_credit_org(p_referrer uuid) returns uuid
language sql stable security definer set search_path = ''
as $$ select coalesce(f.credit_org_id, f.org_id) from public.referrers f where f.id = p_referrer $$;

revoke all on function private.my_managed_referrer_ids(), private.my_partner_id(),
  private.referrer_has_w9(uuid), private.payout_setting(text), private.referral_add_credit(uuid, integer, integer),
  private.referrer_credit_org(uuid)
  from public, anon, authenticated, service_role;
-- The read rules below call these while checking a signed-in person's query.
grant execute on function private.my_managed_referrer_ids(), private.my_partner_id() to authenticated;

-- ---------------------------------------------------------------------
-- 6. Rights and read rules
-- ---------------------------------------------------------------------
revoke all on public.partner_applications, public.payout_runs, public.payouts, public.referrer_tax_forms
  from public, anon, authenticated, service_role;
grant select on public.partner_applications, public.payout_runs, public.payouts, public.referrer_tax_forms
  to authenticated, service_role;

alter table public.partner_applications enable row level security;
alter table public.payout_runs          enable row level security;
alter table public.payouts              enable row level security;
alter table public.referrer_tax_forms   enable row level security;

-- An applicant reads their own application; affiliates.manage reads all.
create policy "partner applications: read" on public.partner_applications for select to authenticated
  using (user_id = (select auth.uid()) or (select private.has_permission('affiliates.manage', null)));
-- The run list: the team that works the program.
create policy "payout runs: read" on public.payout_runs for select to authenticated
  using ((select private.works_on_referrals()));
-- A referrer reads its own payouts (a client company's people who share
-- the link, or the partner); the team reads all.
create policy "payouts: read" on public.payouts for select to authenticated
  using (referrer_id in (select private.my_referrer_ids()) or (select private.works_on_referrals()));
-- The W-9: the person who manages the referrer's money (partner, client
-- Owner), masked (no tax ID here at all), and billing.settings.
create policy "referrer tax forms: read" on public.referrer_tax_forms for select to authenticated
  using (referrer_id in (select private.my_managed_referrer_ids())
         or (select private.has_permission('billing.settings', null)));

-- Rules: a partner reads the live PARTNER default (clients the client one).
drop policy "reward rules: read" on public.reward_rules;
create policy "reward rules: read" on public.reward_rules for select to authenticated
  using ((select private.works_on_referrals())
         or referrer_id in (select private.my_referrer_ids())
         or (scope = 'client_default' and retired_at is null
             and exists (select 1 from public.referrers f where f.id in (select private.my_referrer_ids()) and f.type = 'client'))
         or (scope = 'partner_default' and retired_at is null and (select private.my_partner_id()) is not null));

-- The two safety locks on every new table.
do $$
declare t text;
begin
  foreach t in array array['partner_applications', 'payout_runs', 'payouts', 'referrer_tax_forms']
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
-- 7. Applying and approving
-- ---------------------------------------------------------------------

-- Saves one application (shared by the two doors below). Refuses a person
-- who is already a partner or already has one waiting.
create function private.partner_application_insert(
  p_user uuid, p_email text, p_name text, p_brand text, p_website text, p_promotion text,
  p_terms_version text, p_source text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id    uuid;
begin
  if exists (select 1 from public.referrers f
              where f.type = 'partner' and f.status <> 'removed'
                and (f.user_id = p_user or f.invite_email = v_email)) then
    raise exception 'Already a partner' using errcode = 'unique_violation';
  end if;
  insert into public.partner_applications (user_id, email, name, brand_name, website, promotion, source, terms_version)
  values (p_user, v_email, btrim(p_name), nullif(btrim(coalesce(p_brand, '')), ''),
          nullif(btrim(coalesce(p_website, '')), ''), nullif(btrim(coalesce(p_promotion, '')), ''),
          p_source, p_terms_version)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function private.partner_application_insert(uuid, text, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;

-- A signed-in person applies (the portal's /partner page). Their own
-- confirmed email is used. The team cannot apply.
create function public.partner_apply(p_name text, p_brand text, p_website text, p_promotion text, p_terms_version text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
begin
  perform private.referral_not_viewing();
  if (select private.is_staff()) then
    raise exception 'The team cannot apply' using errcode = 'insufficient_privilege';
  end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = (select auth.uid()) and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'Confirm your email first' using errcode = 'insufficient_privilege';
  end if;
  return private.partner_application_insert((select auth.uid()), v_email, p_name, p_brand, p_website, p_promotion,
                                            p_terms_version, 'portal');
end;
$$;

-- The marketing site's form (POST /api/partners/apply): server only.
create function public.partner_apply_public(p_email text, p_name text, p_brand text, p_website text, p_promotion text,
                                            p_terms_version text)
returns uuid
language sql security definer set search_path = ''
as $$ select private.partner_application_insert(null, p_email, p_name, p_brand, p_website, p_promotion, p_terms_version, 'site') $$;

-- Makes a referral code from a brand name ("Acme Co." -> "acme-co"), or a
-- random one when that is too short or taken.
create function private.referral_new_code(p_referrer uuid, p_brand text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_code text := left(btrim(regexp_replace(lower(coalesce(p_brand, '')), '[^a-z0-9]+', '-', 'g'), '-'), 32);
begin
  if length(v_code) >= 3 and not exists (select 1 from public.referral_codes where lower(code) = v_code) then
    insert into public.referral_codes (referrer_id, code) values (p_referrer, v_code);
    return v_code;
  end if;
  loop
    v_code := substr(md5(gen_random_uuid()::text), 1, 8);
    begin
      insert into public.referral_codes (referrer_id, code) values (p_referrer, v_code);
      return v_code;
    exception when unique_violation then
      -- another code took this one: draw again
    end;
  end loop;
end;
$$;
revoke all on function private.referral_new_code(uuid, text) from public, anon, authenticated, service_role;

-- Approves or declines an application (affiliates.manage).
--   approve: a partner referrer (on cash, the owner's default) with a code
--            from their brand name. It belongs to the applicant's account,
--            or, when they have none yet, waits for the first sign-in with
--            that confirmed email (partner_link_account).
--   decline: needs a reason; the applicant sees it.
-- Answers {"result", "referrer_id", "code"}.
create function public.partner_review_application(p_app uuid, p_decision text, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_app  public.partner_applications;
  v_user uuid;
  v_ref  uuid;
  v_code text;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select * into v_app from public.partner_applications where id = p_app for update;
  if not found or v_app.status <> 'in_review' then
    raise exception 'This application is not waiting for review' using errcode = 'no_data_found';
  end if;
  if p_decision = 'decline' then
    if length(btrim(coalesce(p_reason, ''))) = 0 then
      raise exception 'A reason is needed to decline' using errcode = 'invalid_parameter_value';
    end if;
    update public.partner_applications
       set status = 'declined', decline_reason = left(btrim(p_reason), 300), reviewed_by = (select auth.uid()), reviewed_at = now()
     where id = p_app;
    return jsonb_build_object('result', 'declined');
  elsif p_decision <> 'approve' then
    raise exception 'Unknown decision' using errcode = 'invalid_parameter_value';
  end if;

  -- The applicant's account: the one they applied with, else an account
  -- whose confirmed email matches. Team members never become partners.
  v_user := coalesce(v_app.user_id,
    (select u.id from auth.users u where lower(u.email) = v_app.email and u.email_confirmed_at is not null limit 1));
  if v_user is not null and exists (select 1 from public.staff_members s where s.user_id = v_user) then
    raise exception 'A team member cannot be a partner' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.referrers f where f.type = 'partner'
              and (f.user_id = v_user or f.invite_email = v_app.email)) then
    raise exception 'Already a partner' using errcode = 'unique_violation';
  end if;

  insert into public.referrers (type, user_id, invite_email, status, brand_name, reward_form, terms_accepted_at, terms_version)
  values ('partner', v_user, case when v_user is null then v_app.email end, 'active',
          left(coalesce(v_app.brand_name, v_app.name), 100), 'cash', v_app.terms_accepted_at, v_app.terms_version)
  returning id into v_ref;
  v_code := private.referral_new_code(v_ref, coalesce(v_app.brand_name, v_app.name));
  update public.partner_applications
     set status = 'approved', reviewed_by = (select auth.uid()), reviewed_at = now(), referrer_id = v_ref
   where id = p_app;
  return jsonb_build_object('result', 'approved', 'referrer_id', v_ref, 'code', v_code);
end;
$$;

-- Pauses, removes or reactivates a referrer (affiliates.manage). A paused
-- or removed referrer earns nothing new and its cash waits (no payout).
create function public.partner_set_status(p_referrer uuid, p_status text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_status not in ('active', 'paused', 'removed') then
    raise exception 'Unknown status' using errcode = 'invalid_parameter_value';
  end if;
  update public.referrers set status = p_status where id = p_referrer;
  if not found then
    raise exception 'No such referrer' using errcode = 'no_data_found';
  end if;
end;
$$;

-- The first sign-in of a partner approved by email: links the waiting
-- partner row to this account (only with a CONFIRMED email). Answers the
-- referrer id, or null when nothing was waiting.
create function public.partner_link_account() returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
  v_ref   uuid;
begin
  if (select private.viewing_org()) is not null or (select private.is_staff()) then return null; end if;
  if (select private.my_partner_id()) is not null then return (select private.my_partner_id()); end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = (select auth.uid()) and u.email_confirmed_at is not null;
  if v_email is null then return null; end if;
  update public.referrers set user_id = (select auth.uid()), invite_email = null
   where id = (select f.id from public.referrers f
                where f.type = 'partner' and f.user_id is null and f.invite_email = v_email limit 1)
  returning id into v_ref;
  return v_ref;
end;
$$;

-- ---------------------------------------------------------------------
-- 8. The partner's own area (/partner)
-- ---------------------------------------------------------------------

-- The partner's program: {referrer_id, status, brand_name, code, clicks,
-- reward_form, payout_method, recipient_status, w9_on_file, tin_last4,
-- terms_version}. Null when the person is not a partner.
create function public.partner_my_program() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref public.referrers;
begin
  select * into v_ref from public.referrers where id = (select private.my_partner_id());
  if not found then return null; end if;
  return jsonb_build_object(
    'referrer_id', v_ref.id, 'status', v_ref.status, 'brand_name', v_ref.brand_name,
    'code', (select c.code from public.referral_codes c where c.referrer_id = v_ref.id and c.is_primary),
    'clicks', (select count(*) from public.referral_clicks k where k.referrer_id = v_ref.id),
    'reward_form', v_ref.reward_form, 'payout_method', v_ref.payout_method,
    'recipient_status', v_ref.recipient_status, 'terms_version', v_ref.terms_version,
    'w9_on_file', private.referrer_has_w9(v_ref.id),
    'tin_last4', (select t.tin_last4 from public.referrer_tax_forms t where t.referrer_id = v_ref.id and t.status = 'active'));
end;
$$;

-- Renames the partner's code (same rules as a client's: the old one keeps
-- working; a code ever used by anyone cannot be taken). 'ok' | 'taken'.
create function public.partner_rename_code(p_code text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
  v_old uuid;
begin
  perform private.referral_not_viewing();
  if v_ref is null or not exists (select 1 from public.referrers where id = v_ref and status = 'active') then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_code is null or p_code !~ '^[A-Za-z0-9_-]{3,32}$' then
    raise exception 'A code is 3 to 32 letters, digits, - or _' using errcode = 'invalid_parameter_value';
  end if;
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

-- Registers a lead by hand (flow 8, step 3), like a client's.
create function public.partner_register_lead(p_name text, p_company text, p_email text, p_note text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref   uuid := (select private.my_partner_id());
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id    uuid;
begin
  perform private.referral_not_viewing();
  if v_ref is null or not exists (select 1 from public.referrers where id = v_ref and status = 'active') then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if private.referral_is_self(v_ref, v_email) then
    raise exception 'You cannot refer yourself' using errcode = 'check_violation';
  end if;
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

-- What a partner may know about the people they referred (plan "Privacy"):
-- first name, city, a plain status, what they bought (offer names) and the
-- rewards. Never contact details, the company name or anything else.
create function public.partner_my_referrals()
returns table (id uuid, first_name text, city text, status text, joined_at timestamptz, reserved_until timestamptz,
               bought text[], earned_cents bigint, pending_cents bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select r.id, r.first_name, left(nullif(btrim(o.billing_address ->> 'city'), ''), 80),
           case when r.status = 'ended' then 'ended'
                when r.status = 'reserved' then 'registered'
                when r.status = 'held' then 'review'
                when o.status in ('client', 'past') then 'client'
                else 'joined' end,
           r.created_at, case when r.status = 'reserved' then r.reserved_until end,
           coalesce((select array_agg(distinct f.name order by f.name)
                       from public.invoices i
                       join public.invoice_items ii on ii.invoice_id = i.id and not ii.is_expense
                       join public.offers f on f.id = ii.offer_id
                      where i.org_id = r.org_id and i.status = 'paid' and i.paid_at >= r.created_at), '{}'::text[]),
           coalesce((select sum(e.amount_cents) from public.reward_earnings e where e.referral_id = r.id and e.status = 'paid'), 0)::bigint,
           coalesce((select sum(e.amount_cents) from public.reward_earnings e where e.referral_id = r.id and e.status in ('pending', 'payable')), 0)::bigint
      from public.referrals r
      join public.organizations o on o.id = r.org_id
     where r.referrer_id = v_ref
     order by r.created_at desc;
end;
$$;

-- The partner's rewards, newest first (first name and what was bought).
create function public.partner_my_rewards()
returns table (id uuid, first_name text, offer_name text, amount_cents integer, credit_cents integer,
               status text, form text, payable_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select e.id, r.first_name, o.name, e.amount_cents, e.credit_cents, e.status, e.form, e.payable_at, e.created_at
      from public.reward_earnings e
      join public.referrals r on r.id = e.referral_id
      left join public.offers o on o.id = e.offer_id
     where e.referrer_id = v_ref
     order by e.created_at desc
     limit 200;
end;
$$;

-- ---------------------------------------------------------------------
-- 9. Credit or cash, and the W-9 (partner for themselves; client Owner)
-- ---------------------------------------------------------------------

-- Sets how the referrer takes rewards (p_form: credit | cash) and, for
-- cash, how it is sent (p_method: standard | instant). Switching to credit
-- turns payable cash that is not yet in a payout into credit now (plus the
-- rule's credit bonus); what was already credited or paid never changes.
-- A partner who takes credit and has no company gets a lead company to
-- hold it (flow 8, step 7). Answers {"converted": n}.
create function public.referral_set_payout_choice(p_referrer uuid, p_form text, p_method text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref   public.referrers;
  v_org   uuid;
  v_count integer := 0;
  v_name  text;
  e       record;
  c       record;
begin
  perform private.referral_not_viewing();
  if p_referrer is null or p_referrer not in (select private.my_managed_referrer_ids()) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_form not in ('credit', 'cash') or coalesce(p_method, 'standard') not in ('standard', 'instant') then
    raise exception 'Unknown choice' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_ref from public.referrers where id = p_referrer for update;

  if p_form = 'credit' then
    v_org := private.referrer_credit_org(p_referrer);
    if v_org is null then
      -- A partner's credit needs a company: one they own already, else a
      -- new lead company named after them.
      select m.org_id into v_org from public.org_members m
       where m.user_id = v_ref.user_id and m.role = 'owner' and m.status = 'active'
       order by m.created_at limit 1;
      if v_org is null then
        v_name := coalesce(v_ref.brand_name, (select u.email from auth.users u where u.id = v_ref.user_id), 'Partner');
        insert into public.organizations (name, status) values (left(v_name, 200), 'lead') returning id into v_org;
        insert into public.org_members (org_id, user_id, role) values (v_org, v_ref.user_id, 'owner');
      end if;
      update public.referrers set credit_org_id = v_org where id = p_referrer;
    end if;
    for e in
      select x.id, x.amount_cents, rr.credit_bonus_percent
        from public.reward_earnings x join public.reward_rules rr on rr.id = x.rule_id
       where x.referrer_id = p_referrer and x.status = 'payable' and x.form = 'cash' and x.payout_id is null
       for update of x
    loop
      select * into c from private.referral_add_credit(v_org, e.amount_cents, e.credit_bonus_percent);
      update public.reward_earnings
         set status = 'paid', form = 'credit', credit_id = c.credit_id, credit_cents = c.credit_cents, paid_at = now()
       where id = e.id;
      v_count := v_count + 1;
    end loop;
  end if;

  update public.referrers set reward_form = p_form, payout_method = coalesce(p_method, payout_method) where id = p_referrer;
  return jsonb_build_object('converted', v_count);
end;
$$;

-- Saves a signed W-9 (flow 8, step 11). The server has already sealed the
-- tax ID with the vault's public key (src/lib/payouts/tax-forms.ts); this
-- stores the sealed bytes privately and only the last four digits in the
-- form. The old form, if any, is superseded. Needs to be the partner, or
-- the client company's Owner. The signature record takes the person, the
-- time and the signed client address (private.client_address).
--   p_form  {legal_name, business_name, tax_classification, classification_other,
--            address_line1, address_line2, city, state, postal_code, tin_type,
--            signed_name, form_version}
--   p_key   fingerprint of the vault key the server sealed with
--   p_sealed {v, kemCiphertext, wrappedKey, wrapIv, iv, ciphertext}
create function public.referrer_tax_form_save(p_referrer uuid, p_form jsonb, p_tin_last4 text, p_key text, p_sealed jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_key_id uuid;
  v_id     uuid;
  v_addr   record;
begin
  perform private.referral_not_viewing();
  if p_referrer is null or p_referrer not in (select private.my_managed_referrer_ids()) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select k.id into v_key_id from private.vault_keys k where k.fingerprint = p_key and k.retired_at is null;
  if v_key_id is null then
    raise exception 'Unknown or retired vault key' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_sealed) <> 'object' or (p_sealed ->> 'v') is distinct from '1' or jsonb_typeof(p_form) <> 'object' then
    raise exception 'Not a sealed tax form' using errcode = 'check_violation';
  end if;
  select * into v_addr from private.client_address();

  update public.referrer_tax_forms set status = 'superseded' where referrer_id = p_referrer and status = 'active';
  -- Blank optional fields are stored as empty (null).
  insert into public.referrer_tax_forms (referrer_id, legal_name, business_name, tax_classification, classification_other,
    address_line1, address_line2, city, state, postal_code, tin_type, tin_last4, form_version,
    signed_name, signed_by, signed_email, signed_ip, signed_ip_source)
  values (p_referrer, btrim(p_form ->> 'legal_name'), nullif(btrim(coalesce(p_form ->> 'business_name', '')), ''),
          p_form ->> 'tax_classification', nullif(btrim(coalesce(p_form ->> 'classification_other', '')), ''),
          btrim(p_form ->> 'address_line1'), nullif(btrim(coalesce(p_form ->> 'address_line2', '')), ''),
          btrim(p_form ->> 'city'), upper(btrim(p_form ->> 'state')), btrim(p_form ->> 'postal_code'),
          p_form ->> 'tin_type', p_tin_last4, p_form ->> 'form_version',
          btrim(p_form ->> 'signed_name'), (select auth.uid()), (select auth.jwt() ->> 'email'),
          v_addr.ip, v_addr.source)
  returning id into v_id;
  -- Wrong sizes or bad base64 (decoded to null) are refused by the table's checks.
  insert into private.referrer_tax_ids (form_id, key_id, format, kem_ciphertext, wrapped_key, wrap_iv, iv, ciphertext)
  values (v_id, v_key_id, 1,
          private.from_base64(p_sealed ->> 'kemCiphertext'), private.from_base64(p_sealed ->> 'wrappedKey'),
          private.from_base64(p_sealed ->> 'wrapIv'), private.from_base64(p_sealed ->> 'iv'),
          private.from_base64(p_sealed ->> 'ciphertext'));
  -- Nothing of the tax ID reaches the audit log: its columns are redacted.
  return v_id;
end;
$$;

-- The payout amounts a referrer is told about (minimum payout, instant
-- fee, approval amount). The settings table itself is team-only.
create function public.payout_public_settings() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('min_payout_cents', private.payout_setting('min_payout_cents'),
                            'approval_cents', private.payout_setting('approval_cents'),
                            'instant_fee_cents', private.payout_setting('instant_fee_cents'))
$$;

-- May the signed-in person make the money choices for this referrer?
-- (The screens ask before showing the forms; the functions check again.)
create function public.referral_can_manage(p_referrer uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select p_referrer in (select private.my_managed_referrer_ids()) $$;

-- ---------------------------------------------------------------------
-- 10. The team's Payouts tab (payouts.approve = superadmins)
-- ---------------------------------------------------------------------

-- Approves a payout that waits (or one that was held). The server then
-- sends it (src/lib/payouts/actions.ts), or the next daily job does.
create function public.payout_approve(p_payout uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('payouts.approve', null) then
    raise exception 'Only a superadmin can approve payouts' using errcode = 'insufficient_privilege';
  end if;
  update public.payouts set status = 'approved', approved_by = (select auth.uid()), approved_at = now()
   where id = p_payout and status in ('waiting_approval', 'held');
  if not found then
    raise exception 'This payout is not waiting for approval' using errcode = 'no_data_found';
  end if;
end;
$$;

-- Holds a payout (with a reason). Its rewards stay with it until a
-- superadmin approves it later.
create function public.payout_hold(p_payout uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('payouts.approve', null) then
    raise exception 'Only a superadmin can hold payouts' using errcode = 'insufficient_privilege';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is needed to hold' using errcode = 'invalid_parameter_value';
  end if;
  update public.payouts set status = 'held', held_by = (select auth.uid()), held_at = now(), hold_reason = left(btrim(p_reason), 300)
   where id = p_payout and status in ('waiting_approval', 'approved');
  if not found then
    raise exception 'This payout cannot be held now' using errcode = 'no_data_found';
  end if;
end;
$$;

-- The clients and payments behind one payout (the approval screen). The
-- team that works the program only.
create function public.payout_lines(p_payout uuid)
returns table (earning_id uuid, company text, invoice_number text, offer_name text, paid_at timestamptz,
               amount_cents integer, clawback boolean, was_held boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.works_on_referrals() then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select e.id, o.name, i.number, f.name, i.paid_at, e.amount_cents, e.clawback_payout_id = p_payout, r.was_held
      from public.reward_earnings e
      join public.organizations o on o.id = e.org_id
      join public.invoices i on i.id = e.invoice_id
      join public.referrals r on r.id = e.referral_id
      left join public.offers f on f.id = e.offer_id
     where e.payout_id = p_payout or e.clawback_payout_id = p_payout
     order by i.paid_at;
end;
$$;

-- The 1099 report for one year: what each referrer was paid in CASH
-- (payouts paid that year, before the instant fee) and whether it reaches
-- the 1099-NEC threshold ($2,000 from 2026; $600 before). The accountant
-- files the forms. billing.settings or payouts.approve (superadmins).
create function public.payout_tax_year_report(p_year integer)
returns table (referrer_id uuid, name text, type text, paid_cents bigint, fee_cents bigint, payouts bigint,
               w9_on_file boolean, tin_last4 text, threshold_cents integer, reaches_threshold boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_threshold integer := case when p_year >= 2026 then 200000 else 60000 end;
begin
  if not (private.has_permission('billing.settings', null) or private.has_permission('payouts.approve', null)) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select f.id, coalesce(f.brand_name, o.name), f.type, sum(p.amount_cents)::bigint, sum(p.fee_cents)::bigint, count(*),
           private.referrer_has_w9(f.id),
           (select t.tin_last4 from public.referrer_tax_forms t where t.referrer_id = f.id and t.status = 'active'),
           v_threshold, sum(p.amount_cents) >= v_threshold
      from public.payouts p
      join public.referrers f on f.id = p.referrer_id
      left join public.organizations o on o.id = f.org_id
     where p.status = 'paid' and extract(year from p.paid_at at time zone 'UTC') = p_year
     group by f.id, o.name
     order by sum(p.amount_cents) desc;
end;
$$;

-- The accountant's export (flow 8, step 11): the year's totals with each
-- referrer's active W-9 and its SEALED tax ID, which the server opens with
-- VAULT_SECRET_KEY to write the file. billing.settings (superadmins) only,
-- and every export is written to the audit log.
create function public.payout_tax_export(p_year integer)
returns table (referrer_id uuid, paid_cents bigint, form jsonb, key text, sealed jsonb)
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('billing.settings', null) then
    raise exception 'Only a superadmin can export tax forms' using errcode = 'insufficient_privilege';
  end if;
  perform private.write_audit('payouts.tax_export', null, 'referrer_tax_forms', p_year::text,
    'Exported the ' || p_year || ' payout totals and W-9 forms for the accountant', jsonb_build_object('year', p_year));
  return query
    with paid as (
      select p.referrer_id, sum(p.amount_cents)::bigint as cents from public.payouts p
       where p.status = 'paid' and extract(year from p.paid_at at time zone 'UTC') = p_year
       group by p.referrer_id)
    select paid.referrer_id, paid.cents, to_jsonb(t) - 'signed_ip', k.fingerprint,
           case when s.form_id is not null then jsonb_build_object('v', s.format,
             'kemCiphertext', encode(s.kem_ciphertext, 'base64'), 'wrappedKey', encode(s.wrapped_key, 'base64'),
             'wrapIv', encode(s.wrap_iv, 'base64'), 'iv', encode(s.iv, 'base64'), 'ciphertext', encode(s.ciphertext, 'base64')) end
      from paid
      left join public.referrer_tax_forms t on t.referrer_id = paid.referrer_id and t.status = 'active'
      left join private.referrer_tax_ids s on s.form_id = t.id
      left join private.vault_keys k on k.id = s.key_id
     order by paid.cents desc;
end;
$$;

-- ---------------------------------------------------------------------
-- 11. Server functions for the monthly run and Stripe (secret key only)
-- ---------------------------------------------------------------------

-- The daily reward job, now with partners: a CREDIT reward goes to the
-- company that holds the referrer's credit (a client company, or a
-- partner's credit_org_id); a CASH reward becomes payable for the monthly
-- payout. (Same as stage 2 otherwise.)
create or replace function public.referral_release_rewards() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e          record;
  c          record;
  v_credited integer := 0;
  v_payable  integer := 0;
  v_ended    integer := 0;
begin
  for e in
    select x.id, x.amount_cents, coalesce(f.credit_org_id, f.org_id) as credit_org, f.reward_form, rr.credit_bonus_percent
      from public.reward_earnings x
      join public.referrals r on r.id = x.referral_id and r.status <> 'held'
      join public.referrers f on f.id = x.referrer_id
      join public.reward_rules rr on rr.id = x.rule_id
     where x.status = 'pending' and x.payable_at <= now()
     order by x.payable_at
     for update of x skip locked
  loop
    if e.reward_form = 'credit' and e.credit_org is not null then
      select * into c from private.referral_add_credit(e.credit_org, e.amount_cents, e.credit_bonus_percent);
      update public.reward_earnings
         set status = 'paid', form = 'credit', credit_id = c.credit_id, credit_cents = c.credit_cents, paid_at = now()
       where id = e.id;
      v_credited := v_credited + 1;
    else
      -- Cash (or, rarely, credit with no company yet: it waits as payable
      -- until the referrer picks again).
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

-- Starts a month's run. Answers 'build' when the run still has to be built
-- (new, or an earlier try stopped half way), 'done' when it was built.
create function public.payout_run_start(p_month date) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_built timestamptz;
begin
  insert into public.payout_runs (run_month) values (p_month) on conflict (run_month) do nothing;
  select built_at into v_built from public.payout_runs where run_month = p_month for update;
  return case when v_built is null then 'build' else 'done' end;
end;
$$;

-- Everything the payout rules need, per referrer with cash to pay out:
-- the payable cash rewards not in a payout yet (and whether their referral
-- was ever held), the paid rewards reversed since (to take back), and the
-- referrer's facts (status, method, recipient, W-9, an earlier payout).
create function public.payout_candidates()
returns table (referrer_id uuid, status text, method text, recipient_ready boolean, has_w9 boolean,
               has_prior_payout boolean, earnings jsonb, clawbacks jsonb)
language sql stable security definer set search_path = ''
as $$
  with due as (
    select e.referrer_id,
           jsonb_agg(jsonb_build_object('id', e.id, 'amount_cents', e.amount_cents, 'flagged', r.was_held) order by e.created_at) as earnings
      from public.reward_earnings e join public.referrals r on r.id = e.referral_id
     where e.status = 'payable' and e.form = 'cash' and e.payout_id is null
     group by e.referrer_id),
  back as (
    select e.referrer_id, jsonb_agg(jsonb_build_object('id', e.id, 'amount_cents', e.amount_cents)) as clawbacks
      from public.reward_earnings e join public.payouts p on p.id = e.payout_id and p.status = 'paid'
     where e.status = 'reversed' and e.form = 'cash' and e.clawback_payout_id is null
     group by e.referrer_id)
  select f.id, f.status, f.payout_method, f.recipient_status = 'ready' and f.stripe_recipient_id is not null,
         private.referrer_has_w9(f.id),
         exists (select 1 from public.payouts p where p.referrer_id = f.id and p.status in ('sent', 'paid')),
         due.earnings, coalesce(back.clawbacks, '[]'::jsonb)
    from due join public.referrers f on f.id = due.referrer_id
    left join back on back.referrer_id = f.id
$$;

-- Creates one payout from the rules' answer, checking every rule again:
-- the rewards are this referrer's payable cash and in no payout, the
-- clawbacks are this referrer's reversed paid cash, the amount adds up and
-- reaches the minimum, the referrer is active with a W-9 and a ready
-- recipient, the fee is the instant fee (or 0), and the approval reasons
-- are at least the ones the database can see. Safe to run twice: a
-- referrer's live payout for the month is answered instead.
create function public.payout_create(
  p_referrer uuid, p_month date, p_earnings uuid[], p_clawbacks uuid[], p_amount integer, p_fee integer,
  p_method text, p_reasons text[]
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref     public.referrers;
  v_id      uuid;
  v_sum     bigint;
  v_back    bigint;
  v_n       integer;
  v_reasons text[] := coalesce(p_reasons, '{}');
begin
  select id into v_id from public.payouts
   where referrer_id = p_referrer and run_month = p_month and status not in ('failed', 'cancelled');
  if v_id is not null then return v_id; end if;

  select * into v_ref from public.referrers where id = p_referrer for update;
  if not found or v_ref.status <> 'active' or v_ref.reward_form <> 'cash' then
    raise exception 'This referrer cannot be paid now' using errcode = 'check_violation';
  end if;
  if not private.referrer_has_w9(p_referrer) then
    raise exception 'No W-9 on file' using errcode = 'check_violation';
  end if;
  if v_ref.recipient_status <> 'ready' or v_ref.stripe_recipient_id is null then
    raise exception 'No bank account ready' using errcode = 'check_violation';
  end if;
  if p_method is distinct from v_ref.payout_method
     or p_fee <> (case when p_method = 'instant' then private.payout_setting('instant_fee_cents') else 0 end) then
    raise exception 'Wrong method or fee' using errcode = 'check_violation';
  end if;

  select count(*), coalesce(sum(amount_cents), 0) into v_n, v_sum from public.reward_earnings
   where id = any (p_earnings) and referrer_id = p_referrer and status = 'payable' and form = 'cash' and payout_id is null;
  if v_n <> coalesce(cardinality(p_earnings), 0) or v_n = 0 then
    raise exception 'Rewards changed: build again' using errcode = 'check_violation';
  end if;
  select count(*), coalesce(sum(e.amount_cents), 0) into v_n, v_back from public.reward_earnings e
    join public.payouts p on p.id = e.payout_id and p.status = 'paid'
   where e.id = any (coalesce(p_clawbacks, '{}')) and e.referrer_id = p_referrer and e.status = 'reversed'
     and e.form = 'cash' and e.clawback_payout_id is null;
  if v_n <> coalesce(cardinality(p_clawbacks), 0) then
    raise exception 'Reversals changed: build again' using errcode = 'check_violation';
  end if;
  if p_amount <> v_sum - v_back or p_amount < private.payout_setting('min_payout_cents') or p_amount - p_fee <= 0 then
    raise exception 'The amount does not add up' using errcode = 'check_violation';
  end if;

  -- The approval rules (step 9), seen from here too.
  if p_amount > private.payout_setting('approval_cents') and not 'over_limit' = any (v_reasons) then
    v_reasons := v_reasons || 'over_limit'::text;
  end if;
  if not exists (select 1 from public.payouts where referrer_id = p_referrer and status in ('sent', 'paid'))
     and not 'first_payout' = any (v_reasons) then
    v_reasons := v_reasons || 'first_payout'::text;
  end if;
  if exists (select 1 from public.reward_earnings e join public.referrals r on r.id = e.referral_id
              where e.id = any (p_earnings) and r.was_held) and not 'fraud_flag' = any (v_reasons) then
    v_reasons := v_reasons || 'fraud_flag'::text;
  end if;

  insert into public.payouts (referrer_id, run_month, amount_cents, fee_cents, net_cents, method, status, approval_reasons)
  values (p_referrer, p_month, p_amount, p_fee, p_amount - p_fee, p_method,
          case when cardinality(v_reasons) > 0 then 'waiting_approval' else 'approved' end, v_reasons)
  returning id into v_id;
  update public.reward_earnings set payout_id = v_id where id = any (p_earnings);
  update public.reward_earnings set clawback_payout_id = v_id where id = any (coalesce(p_clawbacks, '{}'));
  return v_id;
end;
$$;

-- Marks a month's run built, with its numbers.
create function public.payout_run_finish(p_month date) returns void
language sql security definer set search_path = ''
as $$
  update public.payout_runs r
     set built_at = now(),
         payouts = (select count(*) from public.payouts p where p.run_month = r.run_month and p.status <> 'cancelled'),
         total_cents = (select coalesce(sum(p.amount_cents), 0) from public.payouts p where p.run_month = r.run_month and p.status <> 'cancelled')
   where r.run_month = p_month
$$;

-- Claims the month's statements once (true the first time only), so two
-- runs never both email them.
create function public.payout_run_claim_statements(p_month date) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.payout_runs set statements_sent_at = now() where run_month = p_month and statements_sent_at is null;
  return found;
end;
$$;

-- Payouts approved and not sent yet.
create function public.payouts_to_send() returns table (id uuid)
language sql stable security definer set search_path = ''
as $$ select p.id from public.payouts p where p.status = 'approved' and p.stripe_payout_id is null order by p.created_at $$;

-- Gets one approved payout ready to send, right before the Stripe call:
-- rewards reversed since the run was built are taken out, and the amount
-- worked out again. Under the minimum now: the payout is cancelled and its
-- rewards are free for next month. Answers
--   {"send": true, "net_cents", "amount_cents", "fee_cents", "method", "recipient", "referrer_id"}
--   or {"send": false, "reason": "not_approved" | "cancelled" | "no_recipient" | "not_active"}.
-- A paused or removed partner's payout stays approved and waits ("not_active"):
-- it is sent once they are active again.
create function public.payout_prepare_send(p_payout uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay   public.payouts;
  v_ref   public.referrers;
  v_sum   bigint;
  v_back  bigint;
begin
  select * into v_pay from public.payouts where id = p_payout for update;
  if not found or v_pay.status <> 'approved' or v_pay.stripe_payout_id is not null then
    return jsonb_build_object('send', false, 'reason', 'not_approved');
  end if;
  select * into v_ref from public.referrers where id = v_pay.referrer_id;
  -- A reward reversed before the money left was never paid: free it.
  update public.reward_earnings set payout_id = null where payout_id = p_payout and status = 'reversed';
  select coalesce(sum(amount_cents), 0) into v_sum from public.reward_earnings where payout_id = p_payout and status = 'payable';
  select coalesce(sum(amount_cents), 0) into v_back from public.reward_earnings where clawback_payout_id = p_payout;
  if v_sum - v_back < private.payout_setting('min_payout_cents') or v_sum - v_back - v_pay.fee_cents <= 0 then
    update public.payouts set status = 'cancelled' where id = p_payout;
    update public.reward_earnings set payout_id = null where payout_id = p_payout;
    update public.reward_earnings set clawback_payout_id = null where clawback_payout_id = p_payout;
    return jsonb_build_object('send', false, 'reason', 'cancelled');
  end if;
  if v_ref.stripe_recipient_id is null or v_ref.recipient_status <> 'ready' then
    return jsonb_build_object('send', false, 'reason', 'no_recipient');
  end if;
  -- Paused or removed since the run was built: the money waits.
  if v_ref.status <> 'active' then
    return jsonb_build_object('send', false, 'reason', 'not_active');
  end if;
  if v_sum - v_back <> v_pay.amount_cents then
    update public.payouts set amount_cents = v_sum - v_back, net_cents = v_sum - v_back - fee_cents where id = p_payout;
  end if;
  return jsonb_build_object('send', true, 'referrer_id', v_pay.referrer_id, 'amount_cents', v_sum - v_back,
    'fee_cents', v_pay.fee_cents, 'net_cents', v_sum - v_back - v_pay.fee_cents, 'method', v_pay.method,
    'recipient', v_ref.stripe_recipient_id);
end;
$$;

-- Records that Stripe accepted the payout.
create function public.payout_mark_sent(p_payout uuid, p_stripe_id text) returns void
language sql security definer set search_path = ''
as $$
  update public.payouts set status = 'sent', stripe_payout_id = p_stripe_id, sent_at = now()
   where id = p_payout and status = 'approved'
$$;

-- What Stripe reported later (the payouts webhook):
--   paid      the money arrived: the rewards are paid
--   failed / returned  the money did not arrive (or came back): the
--             payout failed, its rewards are payable again, and the team is
--             alerted by the server
-- Safe to run twice. Answers {"payout_id", "referrer_id", "status", "changed"}.
create function public.payout_mark_result(p_stripe_id text, p_result text, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay public.payouts;
begin
  if p_result not in ('paid', 'failed', 'returned') then
    raise exception 'Unknown result' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_pay from public.payouts where stripe_payout_id = p_stripe_id for update;
  if not found then return null; end if;
  if p_result = 'paid' then
    if v_pay.status <> 'sent' then
      return jsonb_build_object('payout_id', v_pay.id, 'referrer_id', v_pay.referrer_id, 'status', v_pay.status, 'changed', false);
    end if;
    update public.payouts set status = 'paid', paid_at = now() where id = v_pay.id;
    update public.reward_earnings set status = 'paid', paid_at = now() where payout_id = v_pay.id and status = 'payable';
    return jsonb_build_object('payout_id', v_pay.id, 'referrer_id', v_pay.referrer_id, 'status', 'paid', 'changed', true);
  end if;
  if v_pay.status not in ('sent', 'paid') then
    return jsonb_build_object('payout_id', v_pay.id, 'referrer_id', v_pay.referrer_id, 'status', v_pay.status, 'changed', false);
  end if;
  update public.payouts
     set status = 'failed', failed_at = now(),
         failure_reason = case when p_reason ~ '^[a-z0-9_]{1,60}$' then p_reason else p_result end
   where id = v_pay.id;
  update public.reward_earnings set status = 'payable', paid_at = null, payout_id = null
   where payout_id = v_pay.id and status in ('payable', 'paid');
  update public.reward_earnings set payout_id = null where payout_id = v_pay.id;
  update public.reward_earnings set clawback_payout_id = null where clawback_payout_id = v_pay.id;
  return jsonb_build_object('payout_id', v_pay.id, 'referrer_id', v_pay.referrer_id, 'status', 'failed', 'changed', true);
end;
$$;

-- Saves the Stripe recipient made for a referrer (when cash is chosen),
-- and later its state from Stripe's webhook ('pending' | 'ready').
create function public.referrer_set_recipient(p_referrer uuid, p_recipient text, p_status text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_status not in ('pending', 'ready') then
    raise exception 'Unknown status' using errcode = 'invalid_parameter_value';
  end if;
  update public.referrers set stripe_recipient_id = p_recipient, recipient_status = p_status
   where id = p_referrer and (stripe_recipient_id is null or stripe_recipient_id = p_recipient);
  if not found then
    raise exception 'No such referrer, or another recipient is saved' using errcode = 'no_data_found';
  end if;
end;
$$;

-- The same, by the recipient id (Stripe's webhook knows only that).
create function public.referrer_recipient_status(p_recipient text, p_status text) returns uuid
language sql security definer set search_path = ''
as $$
  update public.referrers set recipient_status = p_status
   where stripe_recipient_id = p_recipient and p_status in ('pending', 'ready')
  returning id
$$;

-- Who hears about a referrer's own events (a payout sent, a statement, a
-- partner's referral joining or reward earned): the partner, or the client
-- company's people who share the link (referrals.share).
create function public.referrer_alert_people(p_referrer uuid) returns table (user_id uuid, org_id uuid, link text)
language sql stable security definer set search_path = ''
as $$
  select f.user_id, null::uuid, '/partner' from public.referrers f
   where f.id = p_referrer and f.type = 'partner' and f.user_id is not null
  union
  select m.user_id, f.org_id, '/refer' from public.referrers f
    join public.org_members m on m.org_id = f.org_id and m.status = 'active'
   where f.id = p_referrer and f.type = 'client'
     and private.user_has_permission(m.user_id, 'referrals.share', f.org_id)
$$;

-- Team members who hold one key (payouts.approve, affiliates.manage): who
-- hears that a payout waits, failed, or a partner applied.
create function public.partner_alert_team(p_perm text) returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$
  select s.user_id from public.staff_members s
   where s.active and p_perm in ('payouts.approve', 'affiliates.manage')
     and private.user_has_permission(s.user_id, p_perm, null)
$$;

-- The monthly statement's numbers for one referrer and the month that
-- just ended [p_from, p_to): rewards earned and paid in it, what is still
-- pending or payable, and this month's payout (if any).
create function public.referrer_statement(p_referrer uuid, p_from timestamptz, p_to timestamptz, p_month date) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'earned_cents', coalesce((select sum(amount_cents) from public.reward_earnings
                               where referrer_id = p_referrer and created_at >= p_from and created_at < p_to and status <> 'reversed'), 0),
    'credited_cents', coalesce((select sum(credit_cents) from public.reward_earnings
                               where referrer_id = p_referrer and form = 'credit' and paid_at >= p_from and paid_at < p_to), 0),
    'cash_paid_cents', coalesce((select sum(net_cents) from public.payouts
                               where referrer_id = p_referrer and status = 'paid' and paid_at >= p_from and paid_at < p_to), 0),
    'pending_cents', coalesce((select sum(amount_cents) from public.reward_earnings
                               where referrer_id = p_referrer and status = 'pending'), 0),
    'payable_cents', coalesce((select sum(amount_cents) from public.reward_earnings
                               where referrer_id = p_referrer and status = 'payable' and payout_id is null), 0),
    'payout_cents', (select net_cents from public.payouts
                      where referrer_id = p_referrer and run_month = p_month and status not in ('failed', 'cancelled')),
    'payout_status', (select status from public.payouts
                      where referrer_id = p_referrer and run_month = p_month and status not in ('failed', 'cancelled')),
    'reward_form', (select reward_form from public.referrers where id = p_referrer),
    'w9_on_file', private.referrer_has_w9(p_referrer))
$$;

-- The referrers who get a statement: active or paused, with any reward.
create function public.statement_referrers() returns table (referrer_id uuid)
language sql stable security definer set search_path = ''
as $$
  select f.id from public.referrers f
   where f.status <> 'removed' and exists (select 1 from public.reward_earnings e where e.referrer_id = f.id)
$$;

-- ---------------------------------------------------------------------
-- 12. The program report (flow 8, step 18), now with credit and cash
-- ---------------------------------------------------------------------
-- New columns at the end: credit_paid_cents (rewards taken as credit,
-- before any bonus) and cash_paid_cents (rewards paid out in cash).
create or replace view public.referral_program_report with (security_invoker = true) as
  select f.id as referrer_id,
         coalesce((select sum(i.amount_paid_cents - i.tax_cents)
                     from public.referrals r join public.invoices i on i.org_id = r.org_id
                    where r.referrer_id = f.id and i.status = 'paid' and i.paid_at >= r.created_at), 0)::bigint as revenue_cents,
         coalesce((select sum(e.amount_cents) from public.reward_earnings e
                    where e.referrer_id = f.id and e.status <> 'reversed'), 0)::bigint as earned_cents,
         coalesce((select sum(e.amount_cents) from public.reward_earnings e
                    where e.referrer_id = f.id and e.status = 'paid'), 0)::bigint as paid_cents,
         coalesce((select sum(e.amount_cents) from public.reward_earnings e
                    where e.referrer_id = f.id and e.status = 'paid' and e.form = 'credit'), 0)::bigint as credit_paid_cents,
         coalesce((select sum(e.amount_cents) from public.reward_earnings e
                    where e.referrer_id = f.id and e.status = 'paid' and e.form = 'cash'), 0)::bigint as cash_paid_cents
    from public.referrers f;

-- ---------------------------------------------------------------------
-- 13. Who may call which function
-- ---------------------------------------------------------------------
revoke all on function
  public.partner_apply(text, text, text, text, text),
  public.partner_apply_public(text, text, text, text, text, text),
  public.partner_review_application(uuid, text, text), public.partner_set_status(uuid, text),
  public.partner_link_account(), public.partner_my_program(), public.partner_rename_code(text),
  public.partner_register_lead(text, text, text, text), public.partner_my_referrals(), public.partner_my_rewards(),
  public.referral_set_payout_choice(uuid, text, text),
  public.referrer_tax_form_save(uuid, jsonb, text, text, jsonb), public.referral_can_manage(uuid),
  public.payout_public_settings(),
  public.payout_approve(uuid), public.payout_hold(uuid, text), public.payout_lines(uuid),
  public.payout_tax_year_report(integer), public.payout_tax_export(integer),
  public.payout_run_start(date), public.payout_candidates(),
  public.payout_create(uuid, date, uuid[], uuid[], integer, integer, text, text[]),
  public.payout_run_finish(date), public.payout_run_claim_statements(date), public.payouts_to_send(),
  public.payout_prepare_send(uuid), public.payout_mark_sent(uuid, text), public.payout_mark_result(text, text, text),
  public.referrer_set_recipient(uuid, text, text), public.referrer_recipient_status(text, text),
  public.referrer_alert_people(uuid), public.partner_alert_team(text),
  public.referrer_statement(uuid, timestamptz, timestamptz, date), public.statement_referrers()
  from public, anon, authenticated, service_role;
-- Signed-in people: each function checks its own rights.
grant execute on function
  public.partner_apply(text, text, text, text, text),
  public.partner_review_application(uuid, text, text), public.partner_set_status(uuid, text),
  public.partner_link_account(), public.partner_my_program(), public.partner_rename_code(text),
  public.partner_register_lead(text, text, text, text), public.partner_my_referrals(), public.partner_my_rewards(),
  public.referral_set_payout_choice(uuid, text, text),
  public.referrer_tax_form_save(uuid, jsonb, text, text, jsonb), public.referral_can_manage(uuid),
  public.payout_public_settings(),
  public.payout_approve(uuid), public.payout_hold(uuid, text), public.payout_lines(uuid),
  public.payout_tax_year_report(integer), public.payout_tax_export(integer)
  to authenticated;
-- The server only.
grant execute on function
  public.partner_apply_public(text, text, text, text, text, text),
  public.payout_run_start(date), public.payout_candidates(),
  public.payout_create(uuid, date, uuid[], uuid[], integer, integer, text, text[]),
  public.payout_run_finish(date), public.payout_run_claim_statements(date), public.payouts_to_send(),
  public.payout_prepare_send(uuid), public.payout_mark_sent(uuid, text), public.payout_mark_result(text, text, text),
  public.referrer_set_recipient(uuid, text, text), public.referrer_recipient_status(text, text),
  public.referrer_alert_people(uuid), public.partner_alert_team(text),
  public.referrer_statement(uuid, timestamptz, timestamptz, date), public.statement_referrers()
  to service_role;
