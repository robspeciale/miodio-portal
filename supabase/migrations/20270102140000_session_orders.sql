-- Buying a Strategy Session on one page of our own, /strategy-session/<code>
-- (Rob, 2027-01-02). The website and the portal both send people there.
--   * They choose how to pay. By card: pick a time and pay right away. By bank:
--     pay without picking a time, and get a link to book once the payment
--     cleared. No time is held while a bank payment clears.
--   * Everyone reads a preparation page and answers a few questions first, then
--     ticks the boxes and signs the agreement (the legal expert's answers A1,
--     A2 and A15). All of it is kept here, word for word.
--   1. public.session_orders       one row per purchase
--   2. private.waiting_lead        also knows a lead made by such a purchase
--   3. session_order_company       whose purchase it is (a new lead if needed)
--   4. session_order_paid          the bank payment cleared: the paid record
--   5. session_order_book          puts a time on the calendar for it
--   6. session_order_countersign   MioDio's signature, once it is paid
-- Apply this BEFORE the code that comes with it. The older code keeps working.
-- Tests: tests/db/session-orders.test.ts.

create table public.session_orders (
  id                uuid primary key default gen_random_uuid(),
  -- The secret in the page's address: 32 random letters and digits.
  code              text not null unique check (code ~ '^[0-9a-f]{32}$'),
  intake_session_id uuid references public.intake_sessions (id) on delete set null,
  user_id           uuid references auth.users (id) on delete set null,
  org_id            uuid references public.organizations (id) on delete cascade, -- data retention: it goes with the company
  made_lead         boolean not null default false, -- this purchase made the company
  channel     text not null check (channel in ('website', 'portal')),
  -- open: not paid. clearing: a bank payment is on its way. paid: no time
  -- picked yet. booked: done.
  status      text not null default 'open' check (status in ('open', 'clearing', 'paid', 'booked')),
  method      text check (method in ('bank', 'card')),
  place       text not null default 'remote' check (place in ('remote', 'onsite')),
  address     text check (length(address) <= 300),
  name        text check (length(name) <= 100),
  email       text check (length(email) <= 320 and email = lower(email)),
  time_zone   text check (length(time_zone) <= 64),
  wanted_start timestamptz, -- a time they picked before they came to the page
  -- What they pay, before sales tax: [{offer_id, description, amount_cents, is_expense}].
  lines       jsonb check (jsonb_typeof(lines) = 'array' and length(lines::text) <= 5000),
  -- The preparation page: {version, answers: [{question, answer}], confirmation, at}.
  prep        jsonb check (jsonb_typeof(prep) = 'object' and length(prep::text) <= 12000),
  -- Who the agreement is with: {title, company, entity, address}.
  business    jsonb check (jsonb_typeof(business) = 'object' and length(business::text) <= 3000),
  -- What they ticked and signed at the payment button (SessionSigned in
  -- src/lib/session-orders/order.ts), and the whole text they signed: the
  -- Proposal, the Nondisclosure Agreement and the Terms.
  terms       jsonb check (jsonb_typeof(terms) = 'object' and length(terms::text) <= 20000),
  agreement   text check (length(agreement) <= 400000),
  countersignature_id uuid references public.countersignatures (id) on delete restrict, -- MioDio's signature
  countersigned_at    timestamptz,
  agreement_sent_at   timestamptz, -- the email with the signed copy
  stripe_checkout_session_id text check (length(stripe_checkout_session_id) <= 200), -- of a bank payment
  booking_id  uuid references public.bookings (id) on delete set null,
  paid_at     timestamptz,
  bank_failed_at timestamptz, -- their last bank payment didn't go through
  link_sent_at timestamptz, -- the email with the link to book
  reminded_at  timestamptz, -- the one reminder, and the team's alert
  created_at  timestamptz not null default now()
);
create index session_orders_chat_idx on public.session_orders (intake_session_id, created_at desc);
create index session_orders_user_idx on public.session_orders (user_id);
create index session_orders_org_idx on public.session_orders (org_id);
create index session_orders_booking_idx on public.session_orders (booking_id);
create index session_orders_countersignature_idx on public.session_orders (countersignature_id);
create index session_orders_to_sign_idx on public.session_orders (paid_at) where paid_at is not null and agreement_sent_at is null;
create index session_orders_to_book_idx on public.session_orders (paid_at) where status = 'paid' and reminded_at is null;

-- Paid by bank before a time is picked: its paid record hangs on the purchase,
-- and gets the booking as well once there is one.
alter table public.invoices
  add column session_order_id uuid unique references public.session_orders (id) on delete restrict,
  drop constraint invoices_stripe_or_portal,
  add constraint invoices_stripe_or_portal
    check (stripe_invoice_id is not null or proposal_payment_id is not null or booking_id is not null or session_order_id is not null);

-- Only the server reads and writes it: the page's code is a key to it.
alter table public.session_orders enable row level security;
revoke all on public.session_orders from public, anon, authenticated, service_role;
grant select, insert, update on public.session_orders to service_role;
-- Only the server reads it. These locks stand ready, as on every table.
create policy "session_orders: staff need two-factor" on public.session_orders as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "session_orders: read-only while viewing as (insert)" on public.session_orders as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "session_orders: read-only while viewing as (update)" on public.session_orders as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "session_orders: read-only while viewing as (delete)" on public.session_orders as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);
create trigger audit after insert or update or delete on public.session_orders for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('session_orders', 'code'), ('session_orders', 'name'), ('session_orders', 'email'), ('session_orders', 'address'), ('session_orders', 'prep'),
  ('session_orders', 'business'), ('session_orders', 'terms'), ('session_orders', 'agreement');

-- Data retention: an unpaid purchase of nobody we know goes with its chat.
create function private.session_orders_with_chat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.session_orders where intake_session_id = old.id and org_id is null and paid_at is null;
  return old;
end;
$$;
revoke all on function private.session_orders_with_chat() from public, anon, authenticated, service_role;
create trigger session_orders_with_chat before delete on public.intake_sessions for each row execute function private.session_orders_with_chat();

-- The lead that waits for an email address (see 20261229230000). New: a lead
-- made by buying a Strategy Session waits the same way.
create or replace function private.waiting_lead(p_email text) returns uuid
language sql stable security definer set search_path = ''
as $$
  select o.id
    from (select b.org_id, b.created_at from public.bookings b
           where b.made_lead and lower(b.attendee_email) = lower(p_email)
          union all
          select q.org_id, q.created_at from public.quotes q
           where q.source = 'buy_online' and lower(q.signer_email) = lower(p_email)
             and q.created_at = (select g.created_at from public.organizations g where g.id = q.org_id)
          union all
          select s.org_id, s.created_at from public.session_orders s
           where s.made_lead and s.email = lower(p_email)) made
    join public.organizations o on o.id = made.org_id and o.status = 'lead'
   where not exists (select 1 from public.org_members m where m.org_id = o.id)
   order by made.created_at desc
   limit 1
$$;

-- Whose purchase this is. Called when they go and pay by bank: the paid
-- record needs a company, and there is no booking yet to make one.
create function public.session_order_company(p_order uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.session_orders;
  v_org   uuid;
  v_new   boolean := false;
begin
  select * into v_order from public.session_orders where id = p_order;
  if not found or v_order.email is null or v_order.name is null then
    raise exception 'Unknown order' using errcode = 'no_data_found';
  end if;
  perform private.lead_email_lock(v_order.email);
  select * into v_order from public.session_orders where id = p_order for update;
  if v_order.org_id is not null then
    return v_order.org_id;
  end if;
  select s.org_id into v_org from public.intake_sessions s where s.id = v_order.intake_session_id;
  if v_org is null then
    select m.org_id into v_org
      from auth.users u
      join public.org_members m on m.user_id = u.id and m.status = 'active'
      join public.organizations o on o.id = m.org_id
     where lower(u.email) = v_order.email
     order by o.last_activity_at desc limit 1;
  end if;
  v_org := coalesce(v_org, private.waiting_lead(v_order.email));
  if v_org is null then
    insert into public.organizations (name, status) values (left(coalesce(nullif(btrim(v_order.business ->> 'company'), ''), v_order.name), 200), 'lead') returning id into v_org;
    v_new := true;
    perform private.write_audit('chat.purchase_lead', v_org, 'organizations', v_org::text,
      'A lead was created from a Strategy Session bought online', '{}'::jsonb);
    -- Only a lead this purchase made takes the chat along: anyone can type
    -- someone else's address, and must not get into that company with it.
    if v_order.intake_session_id is not null then
      perform private.chat_to_lead(v_order.intake_session_id, v_org);
    end if;
  end if;
  update public.organizations set last_activity_at = now() where id = v_org;
  update public.session_orders set org_id = v_org, made_lead = v_new where id = p_order;
  return v_org;
end;
$$;

-- The bank payment cleared. Makes the portal's own paid record and returns its
-- id. Safe to call again: the second time it changes nothing.
create function public.session_order_paid(p_order uuid, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.session_orders;
  v_total bigint;
  v_id    uuid;
  v_deal  uuid;
begin
  select * into v_order from public.session_orders where id = p_order for update;
  if not found or v_order.org_id is null then
    raise exception 'Unknown order' using errcode = 'no_data_found';
  end if;
  select i.id into v_id from public.invoices i where i.session_order_id = p_order;
  if v_id is not null then
    return v_id;
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 20 then
    raise exception 'Bad lines' using errcode = 'invalid_parameter_value';
  end if;
  select sum((l ->> 'amount_cents')::bigint) into v_total from jsonb_array_elements(p_lines) l;
  insert into public.invoices (org_id, session_order_id, kind, status, subtotal_cents, total_cents, amount_paid_cents, amount_due_cents,
                               description, finalized_at, paid_at)
  values (v_order.org_id, p_order, 'clarity_session', 'paid', v_total, v_total, v_total, 0,
          left(p_lines -> 0 ->> 'description', 500), now(), now())
  returning id into v_id;
  insert into public.invoice_items (invoice_id, org_id, offer_id, description, quantity, amount_cents, is_expense, position)
  select v_id, v_order.org_id, nullif(l ->> 'offer_id', '')::uuid, left(l ->> 'description', 500), 1,
         (l ->> 'amount_cents')::integer, coalesce((l ->> 'is_expense')::boolean, false), (n - 1)::integer
    from jsonb_array_elements(p_lines) with ordinality as x(l, n);
  update public.session_orders
     set status = 'paid', method = 'bank', paid_at = now(), bank_failed_at = null where id = p_order;

  v_deal := private.capture_deal_for(v_order.org_id);
  if v_deal is not null then
    insert into public.crm_activities (deal_id, org_id, kind, body)
    values (v_deal, v_order.org_id, 'note', 'Paid for a Strategy Session by bank. They have the link to pick a time.');
  end if;
  return v_id;
end;
$$;

-- Puts a time on the calendar for this purchase, from inside the calendar's
-- own "book" step. Not paid yet (card): held for 31 minutes while they pay.
-- Paid already (bank): the caller confirms it right after. Returns the booking's id.
create function public.session_order_book(
  p_order uuid, p_uid text, p_starts timestamptz, p_ends timestamptz, p_host_email text, p_host_name text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_order  public.session_orders;
  v_type   text;
  v_host   uuid;
  v_org    uuid;
  v_id     uuid;
  v_deal   uuid;
begin
  select * into v_order from public.session_orders where id = p_order;
  if not found or v_order.email is null or v_order.name is null or v_order.terms is null
     or (v_order.place = 'onsite' and coalesce(btrim(v_order.address), '') = '')
     or p_starts is null or p_ends is null or p_ends <= p_starts then
    raise exception 'Bad booking details' using errcode = 'invalid_parameter_value';
  end if;
  perform private.lead_email_lock(v_order.email);   -- first, see calendar_record_call
  select * into v_order from public.session_orders where id = p_order for update;
  -- One time per purchase: two tabs must not hold two.
  if v_order.status not in ('open', 'paid')
     or exists (select 1 from public.bookings b where b.id = v_order.booking_id and b.status in ('held', 'confirmed')) then
    raise exception 'This purchase already has a time' using errcode = 'object_in_use';
  end if;

  v_type := case when v_order.place = 'onsite' then 'clarity_onsite' else 'clarity_remote' end;
  select s.user_id into v_host from public.staff_members s where s.active and lower(s.email) = lower(p_host_email);
  v_org := v_order.org_id;
  if v_org is null then
    select m.org_id into v_org
      from auth.users u
      join public.org_members m on m.user_id = u.id and m.status = 'active'
      join public.organizations o on o.id = m.org_id
     where lower(u.email) = v_order.email
     order by o.last_activity_at desc limit 1;
  end if;

  insert into public.bookings (org_id, booking_type, cal_booking_uid, cal_event_type_id, starts_at, ends_at,
                               attendee_name, attendee_email, host_id, host_name, status, hold_expires_at, paid_at,
                               place_address, terms_agreed_at, approved_at, travel_included)
  values (v_org, v_type, p_uid, 'portal', p_starts, p_ends, v_order.name, v_order.email, v_host, left(p_host_name, 200),
          'held', now() + interval '31 minutes', v_order.paid_at,
          case when v_order.place = 'onsite' then btrim(v_order.address) end, (v_order.terms ->> 'at')::timestamptz,
          case when v_order.place = 'onsite' then now() end, v_order.place = 'onsite')
  returning id into v_id;
  if v_org is not null then
    perform private.booking_on_deal(v_org, p_starts, v_host, v_type);
  end if;
  if v_order.intake_session_id is not null then
    perform private.chat_booking_link(v_order.intake_session_id, v_id);
  elsif v_org is null then
    perform private.lead_of_booking(v_id);
  end if;
  select org_id into v_org from public.bookings where id = v_id;

  -- What they answered on the preparation page, for whoever runs the session.
  v_deal := case when v_org is not null then private.capture_deal_for(v_org) end;
  if v_deal is not null and v_order.prep is not null and v_order.booking_id is null then
    insert into public.crm_activities (deal_id, org_id, kind, body)
    select v_deal, v_org, 'note', left('Strategy Session preparation:' || coalesce(string_agg(
             E'\n\n' || (a ->> 'question') || E'\n' || (a ->> 'answer'), '' order by n), ''), 5000)
      from jsonb_array_elements(v_order.prep -> 'answers') with ordinality x (a, n);
  end if;

  if v_order.paid_at is not null then
    update public.invoices set booking_id = v_id where session_order_id = p_order;
  end if;
  update public.session_orders
     set booking_id = v_id, org_id = v_org,
         status = case when v_order.paid_at is not null then 'booked' else status end
   where id = p_order;
  return v_id;
end;
$$;

-- A signed agreement never changes once it is paid for.
create function private.session_orders_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.paid_at is not null and (new.agreement, new.terms, new.business, new.lines) is distinct from (old.agreement, old.terms, old.business, old.lines) then
    raise exception 'A paid agreement never changes' using errcode = 'check_violation';
  end if;
  if old.countersigned_at is not null
     and (new.countersignature_id, new.countersigned_at) is distinct from (old.countersignature_id, old.countersigned_at) then
    raise exception 'MioDio signs an agreement once' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function private.session_orders_guard() from public, anon, authenticated, service_role;
create trigger session_orders_guard before update on public.session_orders for each row execute function private.session_orders_guard();

-- MioDio's signature, only after the payment cleared. True: it is signed (now,
-- or already).
create function private.session_countersign(p_order uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_order   public.session_orders;
  v_counter uuid := public.countersignature_in_use();
begin
  select * into v_order from public.session_orders where id = p_order for update;
  if v_order.countersigned_at is not null then
    return true;
  end if;
  if v_order.paid_at is null or v_order.agreement is null or v_counter is null then
    return false;
  end if;
  update public.session_orders set countersignature_id = v_counter, countersigned_at = now() where id = p_order;
  return true;
end;
$$;
revoke all on function private.session_countersign(uuid) from public, anon, authenticated, service_role;

-- By the server: only under Rob's authorization.
create function public.session_order_countersign(p_order uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.may_auto_sign() then
    return coalesce((select countersigned_at is not null from public.session_orders where id = p_order), false);
  end if;
  return private.session_countersign(p_order);
end;
$$;

-- "Sign for MioDio", by the people who may send proposals.
create function public.session_order_sign(p_order uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  select org_id into v_org from public.session_orders where id = p_order;
  if not found or (select private.viewing_org()) is not null or not private.has_permission('quotes.approve_send', v_org) then
    raise exception 'Not allowed to sign this order' using errcode = 'insufficient_privilege';
  end if;
  return private.session_countersign(p_order);
end;
$$;

-- The team's list: paid sessions that wait for MioDio's signature.
create function public.session_orders_to_sign() returns table (id uuid, org_id uuid, name text, email text, company text, place text, paid_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.org_id, s.name, s.email, s.business ->> 'company', s.place, s.paid_at
    from public.session_orders s
   where s.paid_at is not null and s.agreement is not null and s.countersigned_at is null
     and (select private.is_staff()) and (select private.is_aal2()) and private.has_permission('quotes.approve_send', s.org_id)
   order by s.paid_at
$$;
revoke all on function public.session_order_countersign(uuid), public.session_order_sign(uuid), public.session_orders_to_sign()
  from public, anon, authenticated, service_role;
grant execute on function public.session_order_countersign(uuid) to service_role;
grant execute on function public.session_order_sign(uuid), public.session_orders_to_sign() to authenticated;

revoke all on function public.session_order_company(uuid), public.session_order_paid(uuid, jsonb),
  public.session_order_book(uuid, text, timestamptz, timestamptz, text, text) from public, anon, authenticated, service_role;
grant execute on function public.session_order_company(uuid), public.session_order_paid(uuid, jsonb),
  public.session_order_book(uuid, text, timestamptz, timestamptz, text, text) to service_role;
