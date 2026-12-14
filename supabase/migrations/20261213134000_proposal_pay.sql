-- =====================================================================
-- One-link proposals, step 5: paying on the link page (Stripe Checkout).
--
-- After signing, the client pays on the same page, by bank (ACH) or card:
--   * the deposit (the quote's deposit_percent: 50 for packages and AI
--     Fibers, 40 for custom software), then later the balance from the
--     same link (Rob, 2026-12-13: no automatic charge);
--   * or everything at once, when the quote allows paying in full.
-- Card prices carry the card fee: (bank price + $0.30) / 0.971, rounded
-- half up to the cent (miodio-sign's formula; Rob checked it legally).
--
-- Every amount is worked out HERE from the saved quote, never taken from
-- the browser. The server then makes the Stripe Checkout Session and the
-- payment webhook records the outcome.
--
--   1. The link keeps opening after signing (to pay the balance and to
--      download the signed PDF): an accepted proposal is open, whatever
--      its expiry date.
--   2. proposal_payments    one row per Checkout started. Server only.
--   3. private.proposal_card_cents(), private.proposal_payable()
--   4. proposal_pay_start() / proposal_pay_session() / proposal_pay_update()
--   5. proposal_pay_state() for the page.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Accepted proposals stay open on their link.
-- ---------------------------------------------------------------------
create or replace function private.open_proposal(p_link_hash text) returns public.quotes
language sql stable security definer set search_path = ''
as $$
  select q.* from public.proposal_links l join public.quotes q on q.id = l.quote_id
   where l.code_hash = p_link_hash
     and (q.status = 'accepted' or (q.status = 'sent' and (q.valid_until is null or q.valid_until >= current_date)))
$$;

-- The trail learns the payment steps.
alter table public.proposal_events drop constraint proposal_events_event_check;
alter table public.proposal_events add constraint proposal_events_event_check
  check (event in ('opened', 'code_sent', 'code_failed', 'code_verified', 'consented', 'nda_read', 'terms_opened', 'signed',
                   'pay_started', 'pay_processing', 'paid', 'pay_failed'));

-- ---------------------------------------------------------------------
-- 2. proposal_payments
-- ---------------------------------------------------------------------
create table public.proposal_payments (
  id                  uuid primary key default gen_random_uuid(),
  quote_id            uuid not null references public.quotes (id) on delete restrict,
  org_id              uuid not null references public.organizations (id) on delete restrict,
  -- full = everything at once; deposit = the quote's deposit share;
  -- balance = the rest, after the deposit is paid.
  part                text not null check (part in ('full', 'deposit', 'balance')),
  method              text not null check (method in ('ach', 'card')),
  -- The bank price of this part, and what is charged (card adds the fee).
  base_cents          bigint not null check (base_cents > 0),
  amount_cents        bigint not null check (amount_cents >= base_cents),
  -- open: Checkout started; processing: a bank payment is clearing;
  -- paid; failed (declined or the bank payment bounced); expired (left
  -- unpaid, or replaced by a newer Checkout).
  status              text not null default 'open'
                      check (status in ('open', 'processing', 'paid', 'failed', 'expired')),
  stripe_checkout_session_id text unique,
  stripe_payment_intent_id   text,
  -- A test proposal is only ever paid with Stripe test keys.
  is_test             boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  paid_at             timestamptz,
  check ((status = 'paid') = (paid_at is not null))
);
create index proposal_payments_quote_idx on public.proposal_payments (quote_id, created_at);
create index proposal_payments_org_idx on public.proposal_payments (org_id);
-- One Checkout open (or clearing) at a time per proposal, so two tabs can
-- never both take a payment.
create unique index proposal_payments_one_open on public.proposal_payments (quote_id)
  where status in ('open', 'processing');
-- A part is paid at most once.
create unique index proposal_payments_paid_once on public.proposal_payments (quote_id, part) where status = 'paid';

alter table public.proposal_payments enable row level security;
revoke all on public.proposal_payments from public, anon, authenticated, service_role;
-- Read: the team (two-factor) and the company's own people. Writes: only
-- the functions below.
grant select on public.proposal_payments to authenticated, service_role;
create policy "proposal_payments: read with the quote" on public.proposal_payments for select
  to authenticated
  using (exists (select 1 from public.quotes q where q.id = quote_id));
create policy "proposal_payments: staff need two-factor" on public.proposal_payments as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "proposal_payments: read-only while viewing as (insert)" on public.proposal_payments
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "proposal_payments: read-only while viewing as (update)" on public.proposal_payments
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "proposal_payments: read-only while viewing as (delete)" on public.proposal_payments
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);
create trigger audit after insert or update or delete on public.proposal_payments
  for each row execute function private.audit_row_change();
create trigger proposal_payments_no_truncate before truncate on public.proposal_payments
  for each statement execute function private.never_edited();

-- ---------------------------------------------------------------------
-- 3. Prices
-- ---------------------------------------------------------------------
-- The card price of a bank price: (base + 30) / 0.971, rounded half up,
-- in whole cents (integer math, the same as src/lib/agreements/proposal-pay.ts).
create function private.proposal_card_cents(p_base bigint) returns bigint
language sql immutable set search_path = ''
as $$ select ((2 * (p_base + 30) * 1000 + 971) / (2 * 971))::bigint $$;

-- The bank price of each part of a quote: the deposit is deposit_percent of
-- the total, rounded to the cent; the balance is the rest.
create function private.proposal_part_base(p_quote public.quotes, p_part text) returns bigint
language sql immutable set search_path = ''
as $$
  select case p_part
    when 'full' then p_quote.total_cents
    when 'deposit' then round(p_quote.total_cents * p_quote.deposit_percent / 100.0)::bigint
    when 'balance' then p_quote.total_cents - round(p_quote.total_cents * p_quote.deposit_percent / 100.0)::bigint
  end
$$;

-- The parts the client may pay next:
--   * nothing paid: the deposit, and "full" when allowed (just "full" when
--     the deposit is the whole price);
--   * the deposit paid: the balance;
--   * everything paid, or a bank payment clearing: nothing.
create function private.proposal_payable(p_quote public.quotes) returns text[]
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
  if 'full' = any(v_paid) or 'balance' = any(v_paid) then
    return '{}';
  end if;
  if 'deposit' = any(v_paid) then
    return array['balance'];
  end if;
  if p_quote.deposit_percent >= 100 then
    return array['full'];
  end if;
  return case when p_quote.allow_pay_in_full then array['deposit', 'full'] else array['deposit'] end;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Paying
-- ---------------------------------------------------------------------
-- Starts a payment for the signed proposal of this link and browser:
-- checks the part may be paid now, works out the price, closes any older
-- open Checkout (its Stripe id is returned so the server expires it too),
-- and records the new one. Returns the payment's id and price.
create function public.proposal_pay_start(
  p_link_hash text, p_token_hash text, p_part text, p_method text, p_stripe_test boolean,
  p_ip inet, p_user_agent text
) returns table (payment_id uuid, base_cents bigint, amount_cents bigint, proposal_number bigint,
                 title text, signer_email text, expired_sessions text[])
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_session public.proposal_sessions;
  v_quote   public.quotes;
  v_base    bigint;
  v_amount  bigint;
  v_id      uuid;
  v_old     text[];
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    raise exception 'This proposal is not available' using errcode = 'insufficient_privilege';
  end if;
  select * into v_quote from public.quotes where id = v_session.quote_id for update;
  if p_method not in ('ach', 'card') or not (p_part = any(private.proposal_payable(v_quote))) then
    raise exception 'That payment is not open' using errcode = 'check_violation';
  end if;
  -- Real money only for real proposals; test proposals only in test mode.
  if v_quote.is_test is distinct from p_stripe_test then
    raise exception 'Test proposals take test payments only, and real ones real payments only'
      using errcode = 'check_violation';
  end if;

  v_base := private.proposal_part_base(v_quote, p_part);
  v_amount := case when p_method = 'card' then private.proposal_card_cents(v_base) else v_base end;
  if v_base <= 0 then
    raise exception 'That payment is not open' using errcode = 'check_violation';
  end if;

  -- An older open Checkout is replaced.
  with closed as (
    update public.proposal_payments set status = 'expired', updated_at = now()
     where quote_id = v_quote.id and status = 'open' returning stripe_checkout_session_id
  ) select coalesce(array_agg(stripe_checkout_session_id) filter (where stripe_checkout_session_id is not null), '{}')
      into v_old from closed;

  insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, is_test)
    values (v_quote.id, v_quote.org_id, p_part, p_method, v_base, v_amount, v_quote.is_test)
    returning id into v_id;
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_quote.id, v_quote.org_id, 'pay_started', p_ip, left(p_user_agent, 500));
  return query select v_id, v_base, v_amount, v_quote.proposal_number, v_quote.title, v_quote.signer_email, v_old;
end;
$$;

-- Saves the Checkout Session id once Stripe made it.
create function public.proposal_pay_session(p_payment uuid, p_checkout_session text) returns void
language sql security definer set search_path = ''
as $$
  update public.proposal_payments set stripe_checkout_session_id = p_checkout_session, updated_at = now()
   where id = p_payment and status = 'open' and stripe_checkout_session_id is null;
$$;

-- What Stripe says about a Checkout (the webhook, or the thank-you page
-- checking): processing, paid, failed or expired. Only forward moves count
-- (paid and failed are final; a clearing bank payment may still fail).
-- Returns the payment's quote, or nothing when the Checkout is not ours or
-- nothing changed.
create function public.proposal_pay_update(p_checkout_session text, p_status text, p_payment_intent text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay public.proposal_payments;
begin
  if p_status not in ('processing', 'paid', 'failed', 'expired') then
    raise exception 'Unknown payment status' using errcode = 'check_violation';
  end if;
  select * into v_pay from public.proposal_payments where stripe_checkout_session_id = p_checkout_session for update;
  if not found then
    return null;
  end if;
  if not (
    (v_pay.status = 'open' and p_status in ('processing', 'paid', 'failed', 'expired'))
    or (v_pay.status = 'processing' and p_status in ('paid', 'failed'))
    -- A Checkout replaced by a newer one may still have been paid.
    or (v_pay.status = 'expired' and p_status = 'paid')
  ) then
    return null;
  end if;
  update public.proposal_payments
     set status = p_status, updated_at = now(),
         stripe_payment_intent_id = coalesce(p_payment_intent, stripe_payment_intent_id),
         paid_at = case when p_status = 'paid' then now() end
   where id = v_pay.id;
  if p_status <> 'expired' then
    insert into public.proposal_events (quote_id, org_id, event)
      values (v_pay.quote_id, v_pay.org_id,
              case p_status when 'processing' then 'pay_processing' when 'paid' then 'paid' else 'pay_failed' end);
  end if;
  return v_pay.quote_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. What the page shows: the parts open now with both prices, and the
--    payments so far.
-- ---------------------------------------------------------------------
create function public.proposal_pay_state(p_link_hash text, p_token_hash text)
returns table (payable jsonb, payments jsonb, total_cents bigint, deposit_percent integer)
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
    v_quote.total_cents, v_quote.deposit_percent;
end;
$$;

revoke all on function private.proposal_card_cents(bigint), private.proposal_part_base(public.quotes, text),
  private.proposal_payable(public.quotes) from public, anon, authenticated, service_role;
revoke all on function
  public.proposal_pay_start(text, text, text, text, boolean, inet, text),
  public.proposal_pay_session(uuid, text),
  public.proposal_pay_update(text, text, text),
  public.proposal_pay_state(text, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.proposal_pay_start(text, text, text, text, boolean, inet, text),
  public.proposal_pay_session(uuid, text),
  public.proposal_pay_update(text, text, text),
  public.proposal_pay_state(text, text)
  to service_role;
