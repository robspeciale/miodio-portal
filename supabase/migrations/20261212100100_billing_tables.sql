-- =====================================================================
-- Stage 2 billing: the money tables (Build spec, "Data model > Money").
--
-- Stripe is the source of truth for money. These tables are MIRRORS that
-- the server keeps current from Stripe's webhooks
-- (src/app/api/webhooks/stripe/route.ts and src/lib/billing/*). Browsers
-- only ever READ them; every write comes from the server's secret key
-- (service_role) after its own permission check.
--
--   1. public.credits          money owed back to a client (Clarity Session
--                              credit, later referral rewards taken as credit)
--   2. public.invoices         one row per Stripe invoice
--   3. public.invoice_items    the lines of an invoice (offer, amount, tax,
--                              credit applied to that line)
--   4. public.payments         every payment attempt, refund and dispute.
--                              NEVER edited.
--   5. public.subscriptions    care plans (Stripe subscriptions)
--   6. public.payment_methods  display copy of saved cards and bank
--                              accounts (type, brand, last four digits)
--   7. private.stripe_events   every Stripe webhook received, so each one
--                              is processed once
--   8. bookings: two new columns for buying a Clarity Session online, and
--      two triggers that keep the money rows in step with the booking
--
-- Who reads what (the Build spec's Money table):
--   invoices, invoice_items, payments, subscriptions, credits:
--       billing.view (Owner, Member, assigned manager, admin, superadmin).
--       A lead company also reads them through offers.buy, because a lead
--       pays its Clarity Session and its first deposit before it becomes a
--       client (flow 2). Leads deliberately do NOT get billing.view itself.
--   payment_methods: the company's Owner (billing.manage_methods) and the
--       team members who reach that company.
--   Nobody but the server writes any of them.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Who may read billing rows of one company (or of a Clarity Session
--    paid before the buyer had an account, when org_id is still empty:
--    then only admins and superadmins, who hold billing.view everywhere).
-- ---------------------------------------------------------------------
create function private.can_read_billing(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    -- Not linked to a company yet: admins and superadmins only (a manager
    -- holds billing.view everywhere too, but reaches only assigned companies).
    when p_org is null then private.is_admin()
    else private.has_permission('billing.view', p_org)
      or private.has_permission('offers.buy', p_org)
  end
$$;
revoke all on function private.can_read_billing(uuid) from public, anon, service_role;
grant execute on function private.can_read_billing(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 1. Credits
-- ---------------------------------------------------------------------
-- Money owed back to a client. It comes off the next invoice it fits
-- (src/lib/billing/invoices.ts). How much is left is worked out from the
-- invoices that used it (amount_cents minus the credit_applied_cents of
-- every invoice with this credit_id that is not void), so nothing has to be
-- counted down by hand and a voided invoice gives its credit back by itself.
--   kind     clarity_session  the Clarity Session fee (travel excluded); it
--                             ends 30 days after the session (setting
--                             billing.clarity_credit_days) and moves with a
--                             reschedule (trigger in section 8)
--            referral         a referral reward taken as credit (stage 2 referrals)
--            goodwill         given by the team
--   status   open | void (void: withdrawn by the team; an ended credit is
--            simply past its ends_at)
create table public.credits (
  id            uuid primary key default gen_random_uuid(),
  -- Null only for a Clarity Session paid before the buyer confirmed their
  -- email: the booking has no company yet. Filled in by the trigger in
  -- section 8 the moment the booking is linked to its company.
  org_id        uuid references public.organizations (id) on delete cascade,
  booking_id    uuid references public.bookings (id) on delete set null,
  kind          text not null check (kind in ('clarity_session', 'referral', 'goodwill')),
  amount_cents  integer not null check (amount_cents > 0),
  currency      text not null default 'usd' check (currency = 'usd'),
  ends_at       timestamptz,
  status        text not null default 'open' check (status in ('open', 'void')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (org_id is not null or booking_id is not null)
);
create index credits_org_idx on public.credits (org_id, created_at desc);
-- One Clarity Session credit per booking: a webhook delivered twice cannot
-- create a second one.
create unique index credits_one_per_booking on public.credits (booking_id) where kind = 'clarity_session';

-- ---------------------------------------------------------------------
-- 2. Invoices
-- ---------------------------------------------------------------------
-- One row per Stripe invoice, copied from Stripe on every invoice event.
-- Amounts are whole cents (USD):
--   subtotal_cents        the lines before credit and tax
--   credit_applied_cents  the credit taken off (credit_id says which)
--   tax_cents             sales tax; always 0 while sales_tax_enabled is off
--   total_cents           what the invoice asks for: subtotal - credit + tax
--   amount_paid_cents / amount_due_cents   as Stripe reports them
-- payment_processing: a bank transfer (ACH) is on its way; it takes a few
-- business days to clear, and the client sees "on its way" until then.
create table public.invoices (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid references public.organizations (id) on delete cascade,
  booking_id            uuid references public.bookings (id) on delete set null,
  -- The quote this invoice bills (deposit or milestone). No foreign key on
  -- purpose: the quotes table arrives in a migration built alongside this
  -- one, and an invoice must never be blocked by it.
  quote_id              uuid,
  credit_id             uuid references public.credits (id) on delete set null,
  stripe_invoice_id     text not null unique check (stripe_invoice_id ~ '^in_[A-Za-z0-9_]{1,200}$'),
  stripe_customer_id    text check (length(stripe_customer_id) <= 200),
  number                text check (length(number) <= 100),
  kind                  text not null default 'one_off'
                          check (kind in ('clarity_session', 'deposit', 'milestone', 'care_plan', 'one_off')),
  status                text not null check (status in ('draft', 'open', 'paid', 'uncollectible', 'void')),
  currency              text not null default 'usd' check (currency = 'usd'),
  subtotal_cents        integer not null default 0 check (subtotal_cents >= 0),
  credit_applied_cents  integer not null default 0 check (credit_applied_cents >= 0),
  tax_cents             integer not null default 0 check (tax_cents >= 0),
  total_cents           integer not null default 0 check (total_cents >= 0),
  amount_paid_cents     integer not null default 0 check (amount_paid_cents >= 0),
  amount_due_cents      integer not null default 0 check (amount_due_cents >= 0),
  payment_processing    boolean not null default false,
  description           text check (length(description) <= 500),
  due_date              date,
  -- Stripe's own pages for this invoice. Anyone holding these links can
  -- see the invoice, so they are hidden from the audit log.
  hosted_invoice_url    text check (length(hosted_invoice_url) <= 1000),
  invoice_pdf_url       text check (length(invoice_pdf_url) <= 1000),
  created_by            uuid references auth.users (id) on delete set null,
  finalized_at          timestamptz,
  paid_at               timestamptz,
  voided_at             timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (org_id is not null or booking_id is not null),
  check (credit_applied_cents = 0 or credit_id is not null)
);
create index invoices_org_idx     on public.invoices (org_id, created_at desc);
create index invoices_booking_idx on public.invoices (booking_id);
create index invoices_quote_idx   on public.invoices (quote_id);
create index invoices_credit_idx  on public.invoices (credit_id) where credit_id is not null;

-- ---------------------------------------------------------------------
-- 3. Invoice lines
-- ---------------------------------------------------------------------
-- One row per line of an invoice. Referral rewards are worked out line by
-- line, before tax and leaving out expense lines (is_expense), so each line
-- keeps its own amount, its tax and the credit applied to it.
create table public.invoice_items (
  id                    uuid primary key default gen_random_uuid(),
  invoice_id            uuid not null references public.invoices (id) on delete cascade,
  org_id                uuid references public.organizations (id) on delete cascade,
  offer_id              uuid references public.offers (id),
  stripe_line_id        text not null unique check (length(stripe_line_id) <= 200),
  description           text check (length(description) <= 500),
  quantity              integer not null default 1 check (quantity > 0),
  amount_cents          integer not null check (amount_cents >= 0),
  tax_cents             integer not null default 0 check (tax_cents >= 0),
  credit_applied_cents  integer not null default 0 check (credit_applied_cents >= 0),
  is_expense            boolean not null default false,
  position              integer not null default 0,
  created_at            timestamptz not null default now(),
  check (credit_applied_cents <= amount_cents)
);
create index invoice_items_invoice_idx on public.invoice_items (invoice_id, position);
create index invoice_items_org_idx     on public.invoice_items (org_id);
create index invoice_items_offer_idx   on public.invoice_items (offer_id);

-- ---------------------------------------------------------------------
-- 4. Payments: every attempt, refund and dispute. NEVER edited.
-- ---------------------------------------------------------------------
--   kind    payment  a payment attempt through Stripe
--           offline  a payment the team recorded by hand (a check, a wire)
--           refund   money sent back (only ever started by a person with
--                    refunds.issue; never automatic)
--           dispute  the client's bank disputed a payment
--   status  processing | succeeded | failed   (payments, offline, refunds)
--           pending                           (a refund not settled yet)
--           open | won | lost                 (disputes)
-- A change in Stripe is a NEW row (one per Stripe event, stripe_event_id is
-- unique), so the table reads as the full history.
create table public.payments (
  id                        uuid primary key default gen_random_uuid(),
  org_id                    uuid references public.organizations (id) on delete cascade,
  invoice_id                uuid references public.invoices (id),
  kind                      text not null check (kind in ('payment', 'offline', 'refund', 'dispute')),
  status                    text not null
                              check (status in ('processing', 'succeeded', 'failed', 'pending', 'open', 'won', 'lost')),
  method                    text not null check (method in ('card', 'us_bank_account', 'offline', 'other')),
  amount_cents              integer not null check (amount_cents >= 0),
  fee_cents                 integer check (fee_cents >= 0),
  currency                  text not null default 'usd' check (currency = 'usd'),
  failure_reason            text check (length(failure_reason) <= 500),
  -- The team's own words on an offline payment or a refund (a check
  -- number, a reason). Hidden from the audit log by the name rule.
  note                      text check (length(note) <= 500),
  stripe_payment_intent_id  text check (length(stripe_payment_intent_id) <= 200),
  stripe_charge_id          text check (length(stripe_charge_id) <= 200),
  stripe_refund_id          text check (length(stripe_refund_id) <= 200),
  stripe_dispute_id         text check (length(stripe_dispute_id) <= 200),
  stripe_event_id           text unique check (length(stripe_event_id) <= 200),
  recorded_by               uuid references auth.users (id) on delete set null,
  created_at                timestamptz not null default now(),
  check (org_id is not null or invoice_id is not null)
);
create index payments_org_idx     on public.payments (org_id, created_at desc);
create index payments_invoice_idx on public.payments (invoice_id, created_at desc);
create index payments_pi_idx      on public.payments (stripe_payment_intent_id);

-- Never edited: the shared trigger (20261208000400) refuses every change and
-- removal, except removal by the retention job. One narrow exception, made
-- here and only here: linking a payment to its company once a Clarity
-- Session buyer confirms their email (org_id from empty to a company, and
-- nothing else), which only the database owner can do, inside the trigger
-- in section 8 that switches "app.billing_link" on for its own work.
create function private.payments_never_edited() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and current_setting('app.billing_link', true) = 'on'
     and old.org_id is null and new.org_id is not null
     and (to_jsonb(old) - 'org_id') = (to_jsonb(new) - 'org_id') then
    return new;
  end if;
  if tg_op = 'DELETE' and current_setting('app.retention_delete', true) = 'on' then
    return old;
  end if;
  raise exception '% rows can never be changed or deleted', tg_table_name
    using errcode = 'insufficient_privilege';
end;
$$;
create trigger never_edited_update before update or delete on public.payments
  for each row execute function private.payments_never_edited();
create trigger never_edited_truncate before truncate on public.payments
  for each statement execute function private.never_edited();

-- ---------------------------------------------------------------------
-- 5. Care plans (Stripe subscriptions)
-- ---------------------------------------------------------------------
--   status               as Stripe reports it
--   current_period_end   the next renewal
--   trial_end            end of the free month (a plan bundled with a build)
--   cancel_at_period_end the Owner cancelled; it ends at the next renewal
--   payment_failed_at    a renewal payment failed: the portal shows a banner
--                        to the company until a payment succeeds
--   retries_exhausted_at Stripe's last automatic retry failed too; the
--                        manager got a task. Nothing is switched off.
--   automatic_tax        sales tax is added to this plan's invoices
create table public.subscriptions (
  id                      uuid primary key default gen_random_uuid(),
  org_id                  uuid not null references public.organizations (id) on delete cascade,
  offer_id                uuid references public.offers (id),
  stripe_subscription_id  text not null unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9_]{1,200}$'),
  stripe_price_id         text check (length(stripe_price_id) <= 200),
  status                  text not null check (status in ('incomplete', 'incomplete_expired', 'trialing', 'active',
                                                          'past_due', 'canceled', 'unpaid', 'paused')),
  current_period_end      timestamptz,
  trial_end               timestamptz,
  cancel_at_period_end    boolean not null default false,
  payment_failed_at       timestamptz,
  retries_exhausted_at    timestamptz,
  automatic_tax           boolean not null default false,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index subscriptions_org_idx on public.subscriptions (org_id);

-- ---------------------------------------------------------------------
-- 6. Saved payment methods: display copy only. Card and bank details are
--    typed into Stripe's own fields; MioDio never sees or stores them.
-- ---------------------------------------------------------------------
create table public.payment_methods (
  id                        uuid primary key default gen_random_uuid(),
  org_id                    uuid not null references public.organizations (id) on delete cascade,
  stripe_payment_method_id  text not null unique check (stripe_payment_method_id ~ '^pm_[A-Za-z0-9_]{1,200}$'),
  type                      text not null check (type in ('card', 'us_bank_account')),
  brand                     text check (length(brand) <= 40),        -- "visa", or the bank's name for ACH
  last4                     text check (last4 ~ '^[0-9]{4}$'),
  exp_month                 integer check (exp_month between 1 and 12),
  exp_year                  integer check (exp_year between 2000 and 2200),
  created_at                timestamptz not null default now()
);
create index payment_methods_org_idx on public.payment_methods (org_id);

-- Keep updated_at current (helper from 20261212100000).
create trigger credits_touch before update on public.credits
  for each row execute function private.touch_updated_at();
create trigger invoices_touch before update on public.invoices
  for each row execute function private.touch_updated_at();
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function private.touch_updated_at();

-- Every change to these tables goes in the audit log.
create trigger audit after insert or update or delete on public.credits
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.invoices
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.invoice_items
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.payments
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.subscriptions
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.payment_methods
  for each row execute function private.audit_row_change();

-- Free text and capability links stay out of the audit log's values
-- (the column names still show what changed).
insert into private.audit_redacted_columns (table_name, column_name) values
  ('invoices', 'description'),
  ('invoices', 'hosted_invoice_url'),
  ('invoices', 'invoice_pdf_url'),
  ('invoice_items', 'description'),
  ('payments', 'failure_reason'),
  ('payment_methods', 'last4');

-- ---------------------------------------------------------------------
-- 7. Stripe webhook events: each one is processed once
-- ---------------------------------------------------------------------
create table private.stripe_events (
  id            text primary key check (id ~ '^evt_[A-Za-z0-9_]{1,200}$'),
  type          text not null check (length(type) <= 100),
  received_at   timestamptz not null default now(),
  claimed_at    timestamptz not null default now(),
  attempts      integer not null default 1,
  processed_at  timestamptz,
  last_error    text check (length(last_error) <= 100)   -- a short code only, never Stripe's message
);
revoke all on private.stripe_events from public, anon, authenticated, service_role;

-- The webhook route calls this first, after checking Stripe's signature.
-- Answers:
--   'process'    new event (or one whose earlier try failed): handle it now
--   'duplicate'  already handled: answer 200 and do nothing
--   'busy'       another delivery of the same event is being handled right
--                now: answer an error so Stripe tries again a bit later
create function public.billing_claim_stripe_event(p_id text, p_type text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_row private.stripe_events;
begin
  insert into private.stripe_events (id, type) values (p_id, left(p_type, 100))
  on conflict (id) do nothing;
  if found then
    return 'process';
  end if;
  select * into v_row from private.stripe_events where id = p_id for update;
  if v_row.processed_at is not null then
    return 'duplicate';
  end if;
  if v_row.claimed_at > now() - interval '2 minutes' then
    return 'busy';
  end if;
  update private.stripe_events set claimed_at = now(), attempts = attempts + 1 where id = p_id;
  return 'process';
end;
$$;

-- The webhook route calls this when it is done: with no error code the
-- event is marked processed; with one, it stays open for Stripe's retry.
create function public.billing_finish_stripe_event(p_id text, p_error text default null) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_error is null then
    update private.stripe_events set processed_at = now(), last_error = null where id = p_id;
  else
    -- Let the next delivery in at once instead of waiting out the 'busy' window.
    update private.stripe_events
       set last_error = left(p_error, 100), claimed_at = now() - interval '1 hour'
     where id = p_id;
  end if;
end;
$$;

revoke all on function public.billing_claim_stripe_event(text, text), public.billing_finish_stripe_event(text, text)
  from public, anon, authenticated;
grant execute on function public.billing_claim_stripe_event(text, text), public.billing_finish_stripe_event(text, text)
  to service_role;

-- ---------------------------------------------------------------------
-- 8. Bookings and money rows stay in step
-- ---------------------------------------------------------------------
-- Buying a Clarity Session online (flow 2):
--   paid_at      Stripe reported the Checkout paid. If confirming in Cal.com
--                failed, the booking is still "held" but paid; the hold job
--                then retries the confirmation and never releases it.
--   approved_at / approved_by   an on-site request approved by a person
--                with crm.manage (it can only be paid after that).
--   travel_included  the approval added the on-site travel line (an
--                expense: it never earns a referral reward and is not part
--                of the Clarity Session credit).
alter table public.bookings
  add column paid_at         timestamptz,
  add column approved_at     timestamptz,
  add column approved_by     uuid references auth.users (id) on delete set null,
  add column travel_included boolean not null default false;

-- When a booking paid before the buyer had an account is linked to its new
-- company (capture_finish_lead_signup sets bookings.org_id), give its
-- invoice, lines, payments and credit the same company, and remember the
-- Stripe customer that Checkout created for it.
-- When a booking moves (a reschedule in Cal.com), its Clarity Session
-- credit moves with it: it ends N days after the new start
-- (settings billing.clarity_credit_days, 30 at launch).
create function private.bookings_billing_sync() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_days integer;
  v_customer text;
begin
  if old.org_id is null and new.org_id is not null then
    update public.invoices set org_id = new.org_id where booking_id = new.id and org_id is null;
    update public.invoice_items set org_id = new.org_id
     where org_id is null and invoice_id in (select id from public.invoices where booking_id = new.id);
    update public.credits set org_id = new.org_id where booking_id = new.id and org_id is null;
    -- Payments are never edited, except exactly this link (section 4).
    perform set_config('app.billing_link', 'on', true);
    update public.payments set org_id = new.org_id
     where org_id is null and invoice_id in (select id from public.invoices where booking_id = new.id);
    perform set_config('app.billing_link', 'off', true);
    select i.stripe_customer_id into v_customer from public.invoices i
     where i.booking_id = new.id and i.stripe_customer_id is not null limit 1;
    if v_customer is not null
       and not exists (select 1 from public.organizations o where o.stripe_customer_id = v_customer) then
      update public.organizations set stripe_customer_id = v_customer
       where id = new.org_id and stripe_customer_id is null;
    end if;
  end if;

  if new.starts_at is distinct from old.starts_at then
    select coalesce((value ->> 'clarity_credit_days')::integer, 30) into v_days
      from public.settings where key = 'billing';
    update public.credits
       set ends_at = new.starts_at + make_interval(days => coalesce(v_days, 30))
     where booking_id = new.id and kind = 'clarity_session';
  end if;
  return new;
end;
$$;
create trigger bookings_billing_sync after update of org_id, starts_at on public.bookings
  for each row execute function private.bookings_billing_sync();

-- ---------------------------------------------------------------------
-- 9. Rights: browsers read (the policies narrow it); the server writes.
-- ---------------------------------------------------------------------
revoke all on public.credits, public.invoices, public.invoice_items, public.payments,
  public.subscriptions, public.payment_methods from public, anon, authenticated, service_role;
grant select on public.credits, public.invoices, public.invoice_items, public.payments,
  public.subscriptions, public.payment_methods to authenticated;
grant select, insert, update on public.credits, public.invoices, public.invoice_items,
  public.subscriptions to service_role;
-- payments: insert only (never edited). payment_methods: a detached card is removed.
grant select, insert on public.payments to service_role;
grant select, insert, update, delete on public.payment_methods to service_role;

alter table public.credits         enable row level security;
alter table public.invoices        enable row level security;
alter table public.invoice_items   enable row level security;
alter table public.payments        enable row level security;
alter table public.subscriptions   enable row level security;
alter table public.payment_methods enable row level security;

create policy "credits: read" on public.credits for select to authenticated
  using (private.can_read_billing(org_id));
create policy "invoices: read" on public.invoices for select to authenticated
  using (private.can_read_billing(org_id));
create policy "invoice items: read" on public.invoice_items for select to authenticated
  using (private.can_read_billing(org_id));
create policy "payments: read" on public.payments for select to authenticated
  using (private.can_read_billing(org_id));
create policy "subscriptions: read" on public.subscriptions for select to authenticated
  using (private.can_read_billing(org_id));
-- Saved methods: the Owner, and the team members who reach the company.
create policy "payment methods: read" on public.payment_methods for select to authenticated
  using (
    private.has_permission('billing.manage_methods', org_id)
    or ((select private.is_staff()) and private.has_permission('billing.view', org_id))
  );

-- The two safety locks on every new table (same pattern as before).
do $$
declare t text;
begin
  foreach t in array array['credits', 'invoices', 'invoice_items', 'payments', 'subscriptions', 'payment_methods']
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

