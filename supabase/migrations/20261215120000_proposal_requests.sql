-- =====================================================================
-- One-link proposals: emailing the proposal, and payment requests.
--
-- Rob (2026-12-14): the team needs a button that emails the client a
-- payment request for the remaining balance, with an amount the team may
-- change before sending, in a polished branded email. The amount may be
-- LOWER than what is left (a part payment) but never higher: more money
-- means a new or changed proposal. The team also gets an "Email the
-- proposal" button, so nobody has to copy the link by hand.
--
--   1. The trail learns two team steps: 'emailed' and 'payment_requested'.
--   2. proposal_payment_requests: one row per request the team sends. At
--      most one is open per proposal; a new one replaces it.
--   3. The balance may now be paid in more than one piece:
--        * proposal_payments.request_id ties a payment to its request;
--        * "a part is paid once" now holds for the deposit and "full" only;
--        * private.proposal_remaining(): the bank price still unpaid;
--        * the balance's price is the open request's amount, else all
--          that is left; it stays payable until nothing is left.
--   4. proposal_pay_start()/proposal_pay_update() fill in and close the
--      request; proposal_pay_state() also says what is left.
--   5. Team functions (the signed-in person's rights are checked here):
--        proposal_email_check()       may this person email this proposal?
--        proposal_request_payment()   record a request (amount checked).
-- Every amount is checked here from the saved quote, never taken on trust
-- from the browser.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Two more trail steps.
-- ---------------------------------------------------------------------
alter table public.proposal_events drop constraint proposal_events_event_check;
alter table public.proposal_events add constraint proposal_events_event_check
  check (event in ('opened', 'code_sent', 'code_failed', 'code_verified', 'consented', 'nda_read', 'terms_opened', 'signed',
                   'pay_started', 'pay_processing', 'paid', 'pay_failed', 'emailed', 'payment_requested'));

-- ---------------------------------------------------------------------
-- 2. proposal_payment_requests
-- ---------------------------------------------------------------------
create table public.proposal_payment_requests (
  id            uuid primary key default gen_random_uuid(),
  quote_id      uuid not null references public.quotes (id) on delete restrict,
  org_id        uuid not null references public.organizations (id) on delete restrict,
  -- The bank (ACH) price asked for; paying by card adds the card fee.
  amount_cents  bigint not null check (amount_cents > 0),
  -- An optional short note from the team, shown in the email.
  note          text check (char_length(note) <= 500),
  -- open: waiting; paid: its payment went through; replaced: a newer
  -- request took its place; closed: the balance was paid another way.
  status        text not null default 'open' check (status in ('open', 'paid', 'replaced', 'closed')),
  sent_to       text not null,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index proposal_payment_requests_quote_idx on public.proposal_payment_requests (quote_id, created_at);
create index proposal_payment_requests_org_idx on public.proposal_payment_requests (org_id);
-- One open request per proposal.
create unique index proposal_payment_requests_one_open on public.proposal_payment_requests (quote_id)
  where status = 'open';

alter table public.proposal_payment_requests enable row level security;
revoke all on public.proposal_payment_requests from public, anon, authenticated, service_role;
-- Read: whoever may read the quote. Writes: only the functions below.
grant select on public.proposal_payment_requests to authenticated, service_role;
create policy "proposal_payment_requests: read with the quote" on public.proposal_payment_requests for select
  to authenticated
  using (exists (select 1 from public.quotes q where q.id = quote_id));
create policy "proposal_payment_requests: staff need two-factor" on public.proposal_payment_requests as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "proposal_payment_requests: read-only while viewing as (insert)" on public.proposal_payment_requests
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "proposal_payment_requests: read-only while viewing as (update)" on public.proposal_payment_requests
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "proposal_payment_requests: read-only while viewing as (delete)" on public.proposal_payment_requests
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);
create trigger audit after insert or update or delete on public.proposal_payment_requests
  for each row execute function private.audit_row_change();
-- The audit log keeps that a request went out, not to which address.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('proposal_payment_requests', 'sent_to');

-- ---------------------------------------------------------------------
-- 3. The balance in pieces.
-- ---------------------------------------------------------------------
alter table public.proposal_payments
  add column request_id uuid references public.proposal_payment_requests (id) on delete restrict;

-- The deposit and "full" are still paid once; the balance may be paid in
-- several pieces (each one asked for by a request).
drop index public.proposal_payments_paid_once;
create unique index proposal_payments_paid_once on public.proposal_payments (quote_id, part)
  where status = 'paid' and part in ('full', 'deposit');

-- The bank price still unpaid: the total less every paid payment's bank
-- price (the card fee is never counted as paying the price).
create function private.proposal_remaining(p_quote public.quotes) returns bigint
language sql stable security definer set search_path = ''
as $$
  select greatest(p_quote.total_cents - coalesce((select sum(base_cents) from public.proposal_payments
                                                    where quote_id = p_quote.id and status = 'paid'), 0), 0)::bigint
$$;

-- The open request of a proposal, if any.
create function private.proposal_open_request(p_quote uuid) returns public.proposal_payment_requests
language sql stable security definer set search_path = ''
as $$ select * from public.proposal_payment_requests where quote_id = p_quote and status = 'open' $$;

-- Each part's bank price. The balance: the open request's amount (never
-- more than is left), else everything that is left.
create or replace function private.proposal_part_base(p_quote public.quotes, p_part text) returns bigint
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_left bigint;
  v_req  public.proposal_payment_requests;
begin
  if p_part = 'full' then
    return p_quote.total_cents;
  elsif p_part = 'deposit' then
    return round(p_quote.total_cents * p_quote.deposit_percent / 100.0)::bigint;
  elsif p_part = 'balance' then
    v_left := private.proposal_remaining(p_quote);
    v_req := private.proposal_open_request(p_quote.id);
    return case when v_req.id is not null then least(v_req.amount_cents, v_left) else v_left end;
  end if;
  return null;
end;
$$;

-- The parts the client may pay next:
--   * nothing paid: the deposit, and "full" when allowed (just "full" when
--     the deposit is the whole price);
--   * the deposit (or part of the balance) paid: the balance, while some
--     is left;
--   * everything paid, or a bank payment clearing: nothing.
create or replace function private.proposal_payable(p_quote public.quotes) returns text[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_paid text[];
begin
  if p_quote.status <> 'accepted' or p_quote.total_cents <= 0 then
    return '{}';
  end if;
  if exists (select 1 from public.proposal_payments where quote_id = p_quote.id and status = 'processing') then
    return '{}';
  end if;
  select coalesce(array_agg(part), '{}') into v_paid
    from public.proposal_payments where quote_id = p_quote.id and status = 'paid';
  if 'full' = any(v_paid) or private.proposal_remaining(p_quote) <= 0 then
    return '{}';
  end if;
  if 'deposit' = any(v_paid) or 'balance' = any(v_paid) then
    return array['balance'];
  end if;
  if p_quote.deposit_percent >= 100 then
    return array['full'];
  end if;
  return case when p_quote.allow_pay_in_full then array['deposit', 'full'] else array['deposit'] end;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Paying: tie a balance payment to its request, close the request.
-- ---------------------------------------------------------------------
-- A balance Checkout started while a request is open belongs to it.
create function private.proposal_payment_request_link() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.part = 'balance' and new.request_id is null then
    new.request_id := (private.proposal_open_request(new.quote_id)).id;
  end if;
  return new;
end;
$$;
create trigger proposal_payments_request before insert on public.proposal_payments
  for each row execute function private.proposal_payment_request_link();

-- Once a payment is paid: its request is paid; and when nothing is left,
-- any other open request is closed (the balance was paid another way).
create function private.proposal_payment_request_close() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    if new.request_id is not null then
      update public.proposal_payment_requests set status = 'paid', updated_at = now()
       where id = new.request_id and status = 'open';
    end if;
    select * into v_quote from public.quotes where id = new.quote_id;
    if private.proposal_remaining(v_quote) <= 0 then
      update public.proposal_payment_requests set status = 'closed', updated_at = now()
       where quote_id = new.quote_id and status = 'open';
    end if;
  end if;
  return new;
end;
$$;
create trigger proposal_payments_request_close after update of status on public.proposal_payments
  for each row execute function private.proposal_payment_request_close();

-- What the page shows: as before, plus what is left to pay.
drop function public.proposal_pay_state(text, text);
create function public.proposal_pay_state(p_link_hash text, p_token_hash text)
returns table (payable jsonb, payments jsonb, total_cents bigint, deposit_percent integer, remaining_cents bigint)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_session public.proposal_sessions;
  v_quote   public.quotes;
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    return;
  end if;
  select * into v_quote from public.quotes where id = v_session.quote_id;
  return query select
    coalesce((select jsonb_agg(jsonb_build_object(
        'part', p, 'ach', private.proposal_part_base(v_quote, p),
        'card', private.proposal_card_cents(private.proposal_part_base(v_quote, p))) order by p)
      from unnest(private.proposal_payable(v_quote)) as p), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object(
        'part', pp.part, 'method', pp.method, 'amount', pp.amount_cents, 'status', pp.status, 'paid_at', pp.paid_at)
        order by pp.created_at)
      from public.proposal_payments pp where pp.quote_id = v_quote.id and pp.status in ('processing', 'paid', 'failed')), '[]'::jsonb),
    v_quote.total_cents, v_quote.deposit_percent, private.proposal_remaining(v_quote);
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Team functions.
-- ---------------------------------------------------------------------
-- The team side's balance view: what is left, whether a balance may be
-- asked for now, and the open request. Read by the team quote page.
create function public.proposal_balance(p_quote uuid)
returns table (remaining_cents bigint, requestable boolean, open_request_cents bigint, open_request_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_req   public.proposal_payment_requests;
begin
  select * into v_quote from public.quotes where id = p_quote;
  if not found or not private.has_permission('quotes.approve_send', v_quote.org_id) then
    return;
  end if;
  v_req := private.proposal_open_request(p_quote);
  return query select private.proposal_remaining(v_quote), 'balance' = any(private.proposal_payable(v_quote)),
                      v_req.amount_cents, v_req.created_at;
end;
$$;

-- "Email the proposal": checks the person may send this proposal, records
-- the step in the trail, and returns who it goes to. The server then
-- opens the link and sends the email.
create function public.proposal_email_check(p_quote uuid)
returns table (signer_email text, signer_name text, proposal_number bigint, title text,
               client_name text, valid_until date, total_cents bigint)
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  select * into v_quote from public.quotes where id = p_quote;
  if not found or (select private.viewing_org()) is not null
     or not private.has_permission('quotes.approve_send', v_quote.org_id) then
    raise exception 'Not allowed to send this proposal' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.status <> 'sent' or v_quote.signer_email is null then
    raise exception 'Only an issued, unsigned proposal can be emailed' using errcode = 'check_violation';
  end if;
  if v_quote.valid_until is not null and v_quote.valid_until < current_date then
    raise exception 'This proposal''s expiry date has passed' using errcode = 'check_violation';
  end if;
  insert into public.proposal_events (quote_id, org_id, event) values (v_quote.id, v_quote.org_id, 'emailed');
  return query select lower(trim(v_quote.signer_email)), v_quote.signer_name, v_quote.proposal_number, v_quote.title,
                      v_quote.client_legal_name, v_quote.valid_until, v_quote.total_cents;
end;
$$;

-- "Send payment request": records a request for p_amount cents (bank
-- price) of the balance. Refused unless the balance can be paid now, and
-- when the amount is zero or MORE than is left. Replaces an open request.
create function public.proposal_request_payment(p_quote uuid, p_amount bigint, p_note text)
returns table (request_id uuid, amount_cents bigint, card_cents bigint, remaining_cents bigint,
               signer_email text, signer_name text, proposal_number bigint, title text, client_name text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_quote public.quotes;
  v_left  bigint;
  v_id    uuid;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or (select private.viewing_org()) is not null
     or not private.has_permission('quotes.approve_send', v_quote.org_id) then
    raise exception 'Not allowed to request payment for this proposal' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.signer_email is null or not ('balance' = any(private.proposal_payable(v_quote))) then
    raise exception 'There is no balance to request right now' using errcode = 'check_violation';
  end if;
  v_left := private.proposal_remaining(v_quote);
  if p_amount is null or p_amount <= 0 or p_amount > v_left then
    raise exception 'The amount must be more than $0 and no more than the balance' using errcode = 'check_violation';
  end if;

  update public.proposal_payment_requests set status = 'replaced', updated_at = now()
   where quote_id = p_quote and status = 'open';
  insert into public.proposal_payment_requests (quote_id, org_id, amount_cents, note, sent_to, created_by)
    values (p_quote, v_quote.org_id, p_amount, nullif(left(btrim(coalesce(p_note, '')), 500), ''),
            lower(trim(v_quote.signer_email)), (select auth.uid()))
    returning id into v_id;
  insert into public.proposal_events (quote_id, org_id, event) values (v_quote.id, v_quote.org_id, 'payment_requested');
  return query select v_id, p_amount, private.proposal_card_cents(p_amount), v_left,
                      lower(trim(v_quote.signer_email)), v_quote.signer_name, v_quote.proposal_number, v_quote.title,
                      v_quote.client_legal_name;
end;
$$;

revoke all on function private.proposal_remaining(public.quotes), private.proposal_open_request(uuid),
  private.proposal_part_base(public.quotes, text), private.proposal_payable(public.quotes),
  private.proposal_payment_request_link(), private.proposal_payment_request_close()
  from public, anon, authenticated, service_role;
revoke all on function public.proposal_pay_state(text, text), public.proposal_balance(uuid),
  public.proposal_email_check(uuid), public.proposal_request_payment(uuid, bigint, text)
  from public, anon, authenticated, service_role;
grant execute on function public.proposal_pay_state(text, text) to service_role;
grant execute on function public.proposal_balance(uuid), public.proposal_email_check(uuid),
  public.proposal_request_payment(uuid, bigint, text) to authenticated;
