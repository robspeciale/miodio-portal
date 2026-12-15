-- =====================================================================
-- Payment requests get a name (Rob, 2026-12-15): the title shown at the
-- top of the payment box in the email, such as "Second installment" or
-- "Final payment", typed or picked by the team when sending. The same
-- name shows on the client's payment page and in the receipt email.
--
--   1. proposal_payment_requests.label (required from now on; older rows
--      read "Balance").
--   2. proposal_request_payment() takes the name.
--   3. proposal_pay_state() hands the open request's name to the page.
--   4. proposal_payment_label(): the name of a paid payment's request,
--      for the receipt email (server only).
-- =====================================================================

alter table public.proposal_payment_requests
  add column label text not null default 'Balance' check (char_length(btrim(label)) between 1 and 80);
alter table public.proposal_payment_requests alter column label drop default;

-- 2. The team's request, now with its name.
drop function public.proposal_request_payment(uuid, bigint, text);
create function public.proposal_request_payment(p_quote uuid, p_amount bigint, p_note text, p_label text)
returns table (request_id uuid, amount_cents bigint, card_cents bigint, remaining_cents bigint,
               signer_email text, signer_name text, proposal_number bigint, title text, client_name text, label text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_quote public.quotes;
  v_left  bigint;
  v_id    uuid;
  v_label text := left(btrim(coalesce(p_label, '')), 80);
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
  if v_label = '' then
    raise exception 'Give the payment a name' using errcode = 'check_violation';
  end if;

  update public.proposal_payment_requests set status = 'replaced', updated_at = now()
   where quote_id = p_quote and status = 'open';
  insert into public.proposal_payment_requests (quote_id, org_id, amount_cents, note, label, sent_to, created_by)
    values (p_quote, v_quote.org_id, p_amount, nullif(left(btrim(coalesce(p_note, '')), 500), ''), v_label,
            lower(trim(v_quote.signer_email)), (select auth.uid()))
    returning id into v_id;
  insert into public.proposal_events (quote_id, org_id, event) values (v_quote.id, v_quote.org_id, 'payment_requested');
  return query select v_id, p_amount, private.proposal_card_cents(p_amount), v_left,
                      lower(trim(v_quote.signer_email)), v_quote.signer_name, v_quote.proposal_number, v_quote.title,
                      v_quote.client_legal_name, v_label;
end;
$$;

-- 3. The page: the balance option carries the open request's name.
create or replace function public.proposal_pay_state(p_link_hash text, p_token_hash text)
returns table (payable jsonb, payments jsonb, total_cents bigint, deposit_percent integer, remaining_cents bigint)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_session public.proposal_sessions;
  v_quote   public.quotes;
  v_label   text;
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    return;
  end if;
  select * into v_quote from public.quotes where id = v_session.quote_id;
  v_label := (private.proposal_open_request(v_quote.id)).label;
  return query select
    coalesce((select jsonb_agg(jsonb_build_object(
        'part', p, 'ach', private.proposal_part_base(v_quote, p),
        'card', private.proposal_card_cents(private.proposal_part_base(v_quote, p)),
        'label', case when p = 'balance' then v_label end) order by p)
      from unnest(private.proposal_payable(v_quote)) as p), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object(
        'part', pp.part, 'method', pp.method, 'amount', pp.amount_cents, 'status', pp.status, 'paid_at', pp.paid_at,
        'label', r.label)
        order by pp.created_at)
      from public.proposal_payments pp left join public.proposal_payment_requests r on r.id = pp.request_id
     where pp.quote_id = v_quote.id and pp.status in ('processing', 'paid', 'failed')), '[]'::jsonb),
    v_quote.total_cents, v_quote.deposit_percent, private.proposal_remaining(v_quote);
end;
$$;

-- 4. A payment's request name, for the receipt email.
create function public.proposal_payment_label(p_payment uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select r.label from public.proposal_payments p join public.proposal_payment_requests r on r.id = p.request_id
   where p.id = p_payment
$$;

revoke all on function public.proposal_request_payment(uuid, bigint, text, text), public.proposal_pay_state(text, text),
  public.proposal_payment_label(uuid) from public, anon, authenticated, service_role;
grant execute on function public.proposal_request_payment(uuid, bigint, text, text) to authenticated;
grant execute on function public.proposal_pay_state(text, text), public.proposal_payment_label(uuid) to service_role;
