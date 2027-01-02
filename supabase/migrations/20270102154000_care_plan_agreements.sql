-- =====================================================================
-- What a customer agreed to before a care plan starts or changes (the
-- approved legal answers A9 and A14): the exact words on the page, the boxes
-- they ticked, and the Care Plan Proposal with its exhibits. No care plan
-- starts without one.
--   offered  the team set a plan up; the customer still has to agree to it
--   agreed   the customer agreed; the plan starts (or changes) at Stripe
-- Applied before the code: nothing here changes what older code does.
-- =====================================================================
create table public.care_plan_agreements (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade, -- data retention: it goes with the company
  offer_id    uuid not null references public.offers (id) on delete restrict,
  status      text not null check (status in ('offered', 'agreed')),
  trial_days  smallint not null default 0 check (trial_days between 0 and 90),
  offered_by  uuid references auth.users (id) on delete set null,
  user_id     uuid references auth.users (id) on delete set null, -- who agreed
  method      text check (method in ('bank', 'card')),
  price_cents bigint check (price_cents > 0),
  name        text check (length(name) <= 100),
  email       text check (length(email) <= 320 and email = lower(email)),
  business    jsonb check (jsonb_typeof(business) = 'object' and length(business::text) <= 3000),
  disclosure  text check (length(disclosure) <= 2000), -- the price and renewal words they saw
  terms       jsonb check (jsonb_typeof(terms) = 'object' and length(terms::text) <= 20000),
  agreement   text check (length(agreement) <= 400000),
  stripe_subscription_id text check (length(stripe_subscription_id) <= 200),
  agreed_at    timestamptz,
  confirmed_at timestamptz, -- the "your plan is active" email
  reminded_at  timestamptz, -- the email 7 days before the first charge
  created_at   timestamptz not null default now(),
  check (status = 'offered' or (agreed_at is not null and terms is not null and agreement is not null and disclosure is not null
                                and method is not null and price_cents is not null and email is not null))
);
create index care_plan_agreements_org_idx on public.care_plan_agreements (org_id, created_at desc);
create index care_plan_agreements_offer_idx on public.care_plan_agreements (offer_id);
create index care_plan_agreements_offered_by_idx on public.care_plan_agreements (offered_by);
create index care_plan_agreements_user_idx on public.care_plan_agreements (user_id);
create index care_plan_agreements_sub_idx on public.care_plan_agreements (stripe_subscription_id);
-- One open offer for a company at a time.
create unique index care_plan_agreements_one_offer on public.care_plan_agreements (org_id) where status = 'offered';

-- What was agreed never changes afterwards.
create function private.care_plan_agreements_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'agreed' and
     (new.status, new.org_id, new.offer_id, new.trial_days, new.method, new.price_cents, new.name, new.email, new.business, new.disclosure, new.terms, new.agreement, new.agreed_at)
     is distinct from
     (old.status, old.org_id, old.offer_id, old.trial_days, old.method, old.price_cents, old.name, old.email, old.business, old.disclosure, old.terms, old.agreement, old.agreed_at) then
    raise exception 'A care plan agreement never changes' using errcode = 'check_violation';
  end if;
  if old.stripe_subscription_id is not null and new.stripe_subscription_id is distinct from old.stripe_subscription_id then
    raise exception 'A care plan agreement never changes' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function private.care_plan_agreements_guard() from public, anon, authenticated, service_role;
create trigger care_plan_agreements_guard before update on public.care_plan_agreements
  for each row execute function private.care_plan_agreements_guard();
create trigger audit after insert or update or delete on public.care_plan_agreements for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('care_plan_agreements', 'name'), ('care_plan_agreements', 'email'), ('care_plan_agreements', 'business'),
  ('care_plan_agreements', 'terms'), ('care_plan_agreements', 'agreement');

-- Only the server reads and writes it.
alter table public.care_plan_agreements enable row level security;
revoke all on public.care_plan_agreements from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.care_plan_agreements to service_role;
create policy "care_plan_agreements: staff need two-factor" on public.care_plan_agreements as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "care_plan_agreements: read-only while viewing as (insert)" on public.care_plan_agreements as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "care_plan_agreements: read-only while viewing as (update)" on public.care_plan_agreements as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "care_plan_agreements: read-only while viewing as (delete)" on public.care_plan_agreements as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);

-- =====================================================================
-- Permission to take money from a bank account (answer A14): the exact box
-- they ticked beside Stripe's own authorization, and later Stripe's own ids
-- of the payment and of the mandate. One row for every time it was given.
-- =====================================================================
create table public.bank_authorizations (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid references public.organizations (id) on delete cascade, -- data retention: it goes with the company
  subject    text not null check (subject in ('proposal_payment', 'session_order', 'invoice', 'care_plan')),
  subject_id uuid not null, -- the payment, purchase, invoice or care plan (public.subscriptions) it is for
  user_id    uuid references auth.users (id) on delete set null,
  email      text check (length(email) <= 320),
  words      text not null check (length(words) <= 1000), -- the box, word for word
  ticked_at  timestamptz not null,
  ip         inet,
  user_agent text check (length(user_agent) <= 500),
  stripe_payment_intent_id text check (length(stripe_payment_intent_id) <= 200),
  stripe_mandate_id        text check (length(stripe_mandate_id) <= 200),
  created_at timestamptz not null default now()
);
create index bank_authorizations_org_idx on public.bank_authorizations (org_id);
create index bank_authorizations_user_idx on public.bank_authorizations (user_id);
create index bank_authorizations_subject_idx on public.bank_authorizations (subject, subject_id, created_at desc);

alter table public.bank_authorizations enable row level security;
revoke all on public.bank_authorizations from public, anon, authenticated, service_role;
grant select, insert on public.bank_authorizations to service_role;
grant update (stripe_payment_intent_id, stripe_mandate_id) on public.bank_authorizations to service_role;
create policy "bank_authorizations: staff need two-factor" on public.bank_authorizations as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "bank_authorizations: read-only while viewing as (insert)" on public.bank_authorizations as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "bank_authorizations: read-only while viewing as (update)" on public.bank_authorizations as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "bank_authorizations: read-only while viewing as (delete)" on public.bank_authorizations as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);
create trigger audit after insert or update or delete on public.bank_authorizations for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('bank_authorizations', 'email'), ('bank_authorizations', 'ip'), ('bank_authorizations', 'user_agent');
