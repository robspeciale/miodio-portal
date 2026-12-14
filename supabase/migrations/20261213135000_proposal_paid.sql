-- =====================================================================
-- One-link proposals, step 6: what happens once a proposal payment is paid.
--
-- Rob (2026-12-14): no Stripe invoices, so no Stripe invoice fees. The
-- Stripe payment is the money record; the portal keeps its own paid record
-- of it, so the client sees it under Billing, the team on the client's
-- page, and the referral program can reward it line by line.
--
--   1. invoices and invoice_items may now be portal-only rows: a paid record
--      of a proposal payment, or of a Clarity Session paid at Checkout (Rob,
--      2026-12-14: Checkout no longer asks Stripe for a paid invoice
--      either), with no Stripe invoice behind it.
--   2. proposal_payments.invoice_id links a payment to its record.
--   3. public.proposal_paid_record(): run by the server (webhook, or the
--      link page when the client comes back) for a paid Checkout. Once per
--      payment, in one transaction:
--        * the paid record and its lines (the quote's lines, each at its
--          share of the part paid, plus the card fee as its own line);
--        * the payment in public.payments;
--        * a lead company becomes a client;
--        * the first payment marks the company's open CRM deal won (or adds
--          a won deal when it has none);
--        * the signer is invited as an Owner when they have no account in
--          the company yet (the server sends the email).
--      Safe to run again: it then returns the record made the first time.
-- The referral reward, the invitation email and the "payment received"
-- email are done by the server right after (src/lib/agreements/proposal-paid.ts).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1 and 2. Portal-only paid records
-- ---------------------------------------------------------------------
alter table public.invoices alter column stripe_invoice_id drop not null;
alter table public.invoices
  add column proposal_payment_id uuid unique references public.proposal_payments (id) on delete restrict,
  -- Every record is a Stripe invoice's copy, a proposal payment's record, or
  -- a booking's (Clarity Session) record.
  add constraint invoices_stripe_or_portal
    check (stripe_invoice_id is not null or proposal_payment_id is not null or booking_id is not null);
-- One portal record per paid booking.
create unique index invoices_one_booking_record on public.invoices (booking_id)
  where stripe_invoice_id is null and proposal_payment_id is null;
alter table public.invoice_items alter column stripe_line_id drop not null;

alter table public.proposal_payments
  add column invoice_id uuid unique references public.invoices (id) on delete restrict;

-- ---------------------------------------------------------------------
-- 3. Recording a paid proposal payment
-- ---------------------------------------------------------------------
create function public.proposal_paid_record(p_checkout_session text, p_invite_token_hash text)
returns table (invoice_id uuid, newly boolean, payment_id uuid, org_id uuid, quote_id uuid, part text, method text,
               amount_cents bigint, proposal_number bigint, title text, signer_email text, signer_name text,
               org_name text, invitation_id uuid)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_pay     public.proposal_payments;
  v_quote   public.quotes;
  v_org     public.organizations;
  v_invoice uuid;
  v_invite  uuid;
  v_label   text;
  v_prefix  text;
  v_won     uuid;
  v_deal    uuid;
  v_email   text;
begin
  if p_invite_token_hash is not null and p_invite_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Bad token' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_pay from public.proposal_payments where stripe_checkout_session_id = p_checkout_session for update;
  if not found or v_pay.status <> 'paid' then
    return; -- not ours, or not paid (yet)
  end if;
  select * into v_quote from public.quotes where id = v_pay.quote_id;
  select * into v_org from public.organizations where id = v_pay.org_id;
  v_email := lower(trim(v_quote.signer_email));

  -- Already recorded: hand back the record (the server's follow-ups are
  -- each safe to repeat).
  if v_pay.invoice_id is not null then
    return query select v_pay.invoice_id, false, v_pay.id, v_pay.org_id, v_pay.quote_id, v_pay.part, v_pay.method,
      v_pay.amount_cents, v_quote.proposal_number, v_quote.title, v_email, v_quote.signer_name, v_org.name, null::uuid;
    return;
  end if;

  -- The paid record. Its number: the proposal's number and which payment
  -- this is (MD-1001-1, MD-1001-2).
  v_label := 'MD-' || v_quote.proposal_number;
  insert into public.invoices (org_id, quote_id, proposal_payment_id, number, kind, status,
                               subtotal_cents, total_cents, amount_paid_cents, amount_due_cents,
                               description, finalized_at, paid_at)
  values (v_pay.org_id, v_quote.id, v_pay.id,
          v_label || '-' || (select count(*) + 1 from public.proposal_payments p where p.quote_id = v_quote.id and p.invoice_id is not null),
          case v_pay.part when 'deposit' then 'deposit' when 'balance' then 'milestone' else 'one_off' end,
          'paid', v_pay.amount_cents, v_pay.amount_cents, v_pay.amount_cents, 0,
          left(format('Proposal %s: %s (%s)', v_label, v_quote.title,
                      case v_pay.part when 'deposit' then 'deposit' when 'balance' then 'balance' else 'paid in full' end), 500),
          v_pay.paid_at, v_pay.paid_at)
  returning id into v_invoice;

  -- Its lines: each quote line at its share of the part paid. The shares
  -- are cut by running totals, so they add up exactly to the part's bank
  -- price, whatever the rounding.
  v_prefix := case v_pay.part when 'deposit' then format('Deposit (%s%%): ', v_quote.deposit_percent)
                              when 'balance' then 'Balance: ' else '' end;
  insert into public.invoice_items (invoice_id, org_id, offer_id, description, quantity, amount_cents, is_expense, position)
  select v_invoice, v_pay.org_id, l.offer_id, left(v_prefix || l.name, 500), 1,
         (round(l.running * v_pay.base_cents::numeric / nullif(v_quote.total_cents, 0))
          - round((l.running - l.line_total) * v_pay.base_cents::numeric / nullif(v_quote.total_cents, 0)))::integer,
         l.is_expense, l.n - 1
    from (select i.offer_id, coalesce(nullif(btrim(i.description), ''), o.name) as name, o.offer_type = 'expense' as is_expense,
                 i.quantity::bigint * coalesce(i.unit_price_cents, 0) as line_total,
                 sum(i.quantity::bigint * coalesce(i.unit_price_cents, 0)) over (order by i.position, i.id) as running,
                 row_number() over (order by i.position, i.id) as n
            from public.quote_items i join public.offers o on o.id = i.offer_id
           where i.quote_id = v_quote.id) l;
  -- The card fee: its own line, never part of a referral reward.
  if v_pay.amount_cents > v_pay.base_cents then
    insert into public.invoice_items (invoice_id, org_id, offer_id, description, quantity, amount_cents, is_expense, position)
    values (v_invoice, v_pay.org_id, null, 'Card processing fee', 1, (v_pay.amount_cents - v_pay.base_cents)::integer, true, 1000);
  end if;

  -- The payment itself.
  insert into public.payments (org_id, invoice_id, kind, status, method, amount_cents, stripe_payment_intent_id)
  values (v_pay.org_id, v_invoice, 'payment', 'succeeded',
          case v_pay.method when 'card' then 'card' else 'us_bank_account' end,
          v_pay.amount_cents::integer, v_pay.stripe_payment_intent_id);

  update public.proposal_payments set invoice_id = v_invoice, updated_at = now() where id = v_pay.id;

  -- A lead company is now a client.
  update public.organizations set status = 'client' where id = v_pay.org_id and status = 'lead';

  -- The first payment wins the deal: the company's most recently opened
  -- open deal moves to the first "won" column; without one, a won deal is
  -- added so the pipeline counts it.
  if v_pay.part <> 'balance' then
    select s.id into v_won from public.pipeline_stages s where s.outcome = 'won' order by (s.key = 'won') desc, s.position limit 1;
    if v_won is not null then
      select d.id into v_deal from public.deals d join public.pipeline_stages s on s.id = d.stage_id
       where d.org_id = v_pay.org_id and s.outcome = 'open' order by d.created_at desc limit 1;
      if v_deal is not null then
        update public.deals set stage_id = v_won, close_reason = format('Proposal %s signed and paid', v_label),
                                value_cents = coalesce(value_cents, v_quote.total_cents),
                                value_kind = coalesce(value_kind, 'entered')
         where id = v_deal;
      else
        insert into public.deals (org_id, stage_id, kind, title, value_cents, value_kind, source, closed_at, close_reason)
        values (v_pay.org_id, v_won, case when v_org.status = 'lead' then 'lead' else 'upsell' end,
                left(v_quote.title, 200), v_quote.total_cents, 'entered', 'manual', now(),
                format('Proposal %s signed and paid', v_label));
      end if;
    end if;
  end if;

  -- The signer gets an Owner account in the company (Owners sign and pay),
  -- unless they already have one or an invitation is open.
  if p_invite_token_hash is not null and v_email is not null
     and not exists (select 1 from public.org_members m join auth.users u on u.id = m.user_id
                      where m.org_id = v_pay.org_id and m.status = 'active' and lower(u.email) = v_email)
     and not exists (select 1 from public.invitations i
                      where i.org_id = v_pay.org_id and i.email = v_email and i.accepted_at is null and i.revoked_at is null
                        and i.expires_at > now()) then
    -- An expired open invite is closed first (one open invite per person).
    update public.invitations set revoked_at = now()
     where org_id = v_pay.org_id and email = v_email and accepted_at is null and revoked_at is null;
    insert into public.invitations (org_id, email, client_role, full_name, token_hash, invited_by)
    values (v_pay.org_id, v_email, 'owner', nullif(left(btrim(v_quote.signer_name), 120), ''), p_invite_token_hash, null)
    returning id into v_invite;
  end if;

  return query select v_invoice, true, v_pay.id, v_pay.org_id, v_pay.quote_id, v_pay.part, v_pay.method,
    v_pay.amount_cents, v_quote.proposal_number, v_quote.title, v_email, v_quote.signer_name, v_org.name, v_invite;
end;
$$;
revoke all on function public.proposal_paid_record(text, text) from public, anon, authenticated, service_role;
grant execute on function public.proposal_paid_record(text, text) to service_role;

-- ---------------------------------------------------------------------
-- 4. A Clarity Session paid at Checkout: its portal paid record
-- ---------------------------------------------------------------------
-- The server passes the Checkout's lines (from Stripe, matched to offers):
-- [{"offer_id", "description", "amount_cents", "is_expense"}]. Returns the
-- record's id; a second call returns the first record.
create function public.server_record_booking_paid(p_booking uuid, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_id      uuid;
  v_total   bigint;
begin
  select * into v_booking from public.bookings where id = p_booking for update;
  if not found then
    raise exception 'Unknown booking' using errcode = 'no_data_found';
  end if;
  select id into v_id from public.invoices
   where booking_id = p_booking and stripe_invoice_id is null and proposal_payment_id is null;
  if v_id is not null then
    return v_id;
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 20 then
    raise exception 'Bad lines' using errcode = 'invalid_parameter_value';
  end if;
  select sum((l ->> 'amount_cents')::bigint) into v_total from jsonb_array_elements(p_lines) l;
  insert into public.invoices (org_id, booking_id, kind, status, subtotal_cents, total_cents, amount_paid_cents,
                               amount_due_cents, description, finalized_at, paid_at)
  values (v_booking.org_id, p_booking, 'clarity_session', 'paid', v_total, v_total, v_total, 0,
          left(p_lines -> 0 ->> 'description', 500), now(), now())
  returning id into v_id;
  insert into public.invoice_items (invoice_id, org_id, offer_id, description, quantity, amount_cents, is_expense, position)
  select v_id, v_booking.org_id, nullif(l ->> 'offer_id', '')::uuid, left(l ->> 'description', 500), 1,
         (l ->> 'amount_cents')::integer, coalesce((l ->> 'is_expense')::boolean, false), (n - 1)::integer
    from jsonb_array_elements(p_lines) with ordinality as x(l, n);
  return v_id;
end;
$$;
revoke all on function public.server_record_booking_paid(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.server_record_booking_paid(uuid, jsonb) to service_role;
