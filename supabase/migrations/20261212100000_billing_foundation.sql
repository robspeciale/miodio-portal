-- =====================================================================
-- Stage 2 foundation: the offer catalog, billing details on each company,
-- and the billing switches in settings.
--
-- Why this file comes first: billing (invoices, payments, care plans),
-- quotes and contracts, and the AI features all read the offer catalog.
-- Every later stage 2 file builds on the three things below.
--
--   1. public.offers           the catalog: one row per thing MioDio sells
--   2. organizations columns   Stripe customer id and billing address
--   3. settings rows           sales tax switch (OFF) and billing defaults
--
-- Numbering: stage 2 files start at 20261212100000, well after the last
-- stage 1 file (20261208002300), so files added on the stage 0/1 branch in
-- the meantime cannot collide with these.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The offer catalog
-- ---------------------------------------------------------------------

-- What kind of thing an offer is.
--   service    one-off work (a Clarity Session, a GrokBot Command Center
--              setup, an AI Fiber, custom software)
--   care_plan  a monthly care plan (a Stripe subscription)
--   expense    money passed through, such as on-site travel; it never
--              earns a referral reward
create type public.offer_type as enum ('service', 'care_plan', 'expense');

-- How an offer is priced.
--   listed  it has a fixed price in this table
--   quoted  the team prices it for each client (AI Fibers, custom software);
--           it carries no price, and no AI feature may state one
create type public.offer_pricing as enum ('listed', 'quoted');

create table public.offers (
  id                 uuid primary key default gen_random_uuid(),
  -- A short fixed name used in code and in saved plans, e.g. "gcc_starter".
  -- Saved Live plans already refer to offers by this key.
  key                text not null unique check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  name               text not null check (length(name) between 1 and 120),
  description        text check (length(description) <= 2000),
  offer_type         public.offer_type not null default 'service',
  pricing            public.offer_pricing not null,
  -- Prices are whole cents (USD) so money never meets rounding errors.
  -- list_price_cents: the normal price. founding_price_cents: the early
  -- "founding" price, used instead while it is set.
  list_price_cents     integer check (list_price_cents >= 0),
  founding_price_cents integer check (founding_price_cents >= 0),
  -- Share of the price billed up front as a deposit, in whole percent:
  -- 50 for packages and AI Fibers, 40 for custom software, 100 for things
  -- paid in full (a Clarity Session). Care plans bill monthly instead.
  deposit_percent    integer not null default 100 check (deposit_percent between 1 and 100),
  -- For care plans: billed every month.
  billing_interval   text check (billing_interval in ('month')),
  -- Can it be bought online without a call? (Clarity Session and both
  -- GrokBot Command Center plans; open question 9.)
  buy_online         boolean not null default false,
  -- Stripe ids, filled in by the server when the offer is synced to Stripe.
  stripe_product_id  text check (length(stripe_product_id) <= 200),
  stripe_price_id    text check (length(stripe_price_id) <= 200),
  -- Optional Stripe tax code (e.g. "txcd_10000000"). Empty means the default
  -- tax code set in Stripe. Only matters once sales tax is switched on.
  tax_code           text check (tax_code ~ '^txcd_[0-9]{8}$'),
  active             boolean not null default true,
  sort_order         integer not null default 100,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  -- A listed offer must have a price; a quoted one must have none.
  constraint offers_price_matches_pricing check (
    (pricing = 'listed' and list_price_cents is not null)
    or (pricing = 'quoted' and list_price_cents is null and founding_price_cents is null)
  ),
  -- A care plan bills monthly; nothing else has an interval.
  constraint offers_interval_matches_type check (
    (offer_type = 'care_plan') = (billing_interval is not null)
  ),
  -- Only listed offers can be bought online (there is no price otherwise).
  constraint offers_buy_online_listed check (not buy_online or pricing = 'listed')
);

-- The price a buyer pays today: the founding price while it is set,
-- otherwise the list price. Null for quoted offers.
create function public.offer_current_price_cents(o public.offers) returns integer
language sql immutable set search_path = ''
as $$ select coalesce(o.founding_price_cents, o.list_price_cents) $$;

-- Keep updated_at current on every change.
create function private.touch_updated_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger offers_touch before update on public.offers
  for each row execute function private.touch_updated_at();

-- Every catalog change goes in the audit log (who changed which price).
create trigger audit after insert or update or delete on public.offers
  for each row execute function private.audit_row_change();

-- Starting catalog. Prices are the ones in the approved plan (Dec 2026).
-- Care plan prices were never set, so the care plan row starts INACTIVE
-- with a $0 placeholder; a superadmin enters the real price in the portal
-- before turning it on.
insert into public.offers
  (key, name, description, offer_type, pricing, list_price_cents, founding_price_cents,
   deposit_percent, billing_interval, buy_online, active, sort_order)
values
  ('clarity_remote', 'Clarity Session (remote)',
   'A working session that maps your business and recommends what to build. Paid in full when booked.',
   'service', 'listed', 150000, null, 100, null, true, true, 10),
  ('clarity_onsite', 'Clarity Session (on site)',
   'The Clarity Session in person. Travel outside local Florida is billed as a separate expense line.',
   'service', 'listed', 150000, null, 100, null, false, true, 20),
  ('onsite_travel', 'On-site travel',
   'Travel for an on-site session. An expense: it never earns a referral reward.',
   'expense', 'listed', 100000, null, 100, null, false, true, 25),
  ('gcc_starter', 'GrokBot Command Center Starter',
   'Your own AI agent bots, set up with instructions, skills and routines. Half up front, half at hand-off.',
   'service', 'listed', 250000, 250000, 50, null, true, true, 30),
  ('gcc_full', 'GrokBot Command Center Full',
   'The full GrokBot Command Center. Half up front, half at hand-off.',
   'service', 'listed', 500000, 500000, 50, null, true, true, 40),
  ('ai_fibers', 'AI Fibers',
   'AI automations built and run for you. Priced by the team after a Clarity Session.',
   'service', 'quoted', null, null, 50, null, false, true, 50),
  ('custom_software', 'Custom software',
   'Software built for your business. Priced by the team after a Clarity Session.',
   'service', 'quoted', null, null, 40, null, false, true, 60),
  ('care_plan', 'Care plan',
   'Monthly care for what we built: monitoring, fixes and small changes. PRICE NOT SET YET.',
   'care_plan', 'listed', 0, null, 100, 'month', false, false, 70);

-- Access:
--   * everyone (even signed-out visitors, for the website) reads ACTIVE rows
--   * the team reads all rows
--   * only offers.manage (superadmins) adds or changes rows
--   * rows are never deleted (turn active off instead), so old invoices and
--     quotes always point at a real offer
alter table public.offers enable row level security;
grant select on public.offers to anon, authenticated, service_role;
grant insert, update on public.offers to authenticated, service_role;

create policy "offers: read active" on public.offers for select to anon, authenticated
  using (active);
create policy "offers: team reads all" on public.offers for select to authenticated
  using ((select private.is_staff()));
create policy "offers: manage" on public.offers for insert to authenticated
  with check ((select private.has_permission('offers.manage', null)));
create policy "offers: change" on public.offers for update to authenticated
  using ((select private.has_permission('offers.manage', null)))
  with check ((select private.has_permission('offers.manage', null)));

-- ---------------------------------------------------------------------
-- 2. Billing details on each company
-- ---------------------------------------------------------------------

-- stripe_customer_id: set by the server the first time the company pays.
-- billing_address: what the buyer gives before the first payment. It is
-- sent to Stripe so sales tax can be worked out later if the switch is
-- turned on. Shape: {"line1","line2","city","state","postal_code","country"}.
alter table public.organizations
  add column stripe_customer_id text unique check (length(stripe_customer_id) <= 200),
  add column billing_address    jsonb check (billing_address is null or jsonb_typeof(billing_address) = 'object');

-- The company address is personal data for a sole trader: keep it out of
-- the audit log's before/after values (the name rule would catch "address"
-- anyway; listed here so the list reads as the full answer).
insert into private.audit_redacted_columns (table_name, column_name) values
  ('organizations', 'billing_address'),
  ('offers', 'description');

-- Clients never change these two by hand: the server sets the Stripe id,
-- and the address is changed through a server action that also updates
-- Stripe. The column lock from 20261208001300 already blocks clients from
-- every organization column except the ones it lists, so nothing to add.

-- ---------------------------------------------------------------------
-- 3. Billing switches
-- ---------------------------------------------------------------------

-- Sales tax is OFF at launch (open question 12). Only billing.settings
-- (superadmins) may change these two rows; settings.manage (admins) may not.
insert into public.settings (key, value, description) values
  ('sales_tax_enabled', 'false'::jsonb,
   'Add sales tax through Stripe Tax. Off at launch; can only be turned on when Stripe Tax is active and a superadmin confirmed the registrations.'),
  ('billing',
   '{"bank_transfer_first_from_cents": 100000, "invoice_due_days": 14, "clarity_credit_days": 30}'::jsonb,
   'Invoices of this amount or more show bank transfer first; days until an invoice is due; days a Clarity Session credit lasts');

-- The existing "settings: change" policy lets settings.manage (admins)
-- change any row. Billing rows need billing.settings instead, so a trigger
-- refuses a change to them from anyone else. The server (no user) may.
create function private.settings_billing_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.key in ('sales_tax_enabled', 'billing')
     and (select auth.uid()) is not null
     and not (select private.has_permission('billing.settings', null)) then
    raise exception 'Only a superadmin can change billing settings' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger settings_billing_guard before update on public.settings
  for each row execute function private.settings_billing_guard();

-- ---------------------------------------------------------------------
-- 4. The two safety locks on every new table (same pattern as before):
--   * staff see and change nothing until the session has passed two-factor;
--   * every insert or update is refused while viewing as a client.
-- ---------------------------------------------------------------------
create policy "offers: staff need two-factor" on public.offers as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "offers: read-only while viewing as (insert)" on public.offers
  as restrictive for insert to authenticated
  with check ((select private.viewing_org()) is null);
create policy "offers: read-only while viewing as (update)" on public.offers
  as restrictive for update to authenticated
  using ((select private.viewing_org()) is null);
-- (Nobody may delete an offer, but the lock is added anyway so the rule
-- "every table has all its locks" stays true without exceptions.)
create policy "offers: read-only while viewing as (delete)" on public.offers
  as restrictive for delete to authenticated
  using ((select private.viewing_org()) is null);
