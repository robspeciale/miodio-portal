-- The team quote page's balance view now says WHY "Send payment request"
-- is not offered, instead of always blaming a clearing bank payment.
--
-- Found on staging (MD-1004, 2026-12-20): the proposal was signed, the
-- signer opened Stripe Checkout for the deposit and left without paying.
-- The page said "a bank payment is still clearing", but nothing was
-- clearing: a request is only for the balance, and the balance can't be
-- paid until the deposit is. An open or abandoned Checkout never blocked
-- anything (only status 'processing' does); the message was wrong.
--
-- waiting_on, when requestable is false and money is still owed:
--   'clearing' - a bank (ACH) payment was submitted and Stripe is still
--                clearing it (status 'processing'); only this blocks;
--   'deposit'  - nothing is paid yet: the client first pays the deposit
--                (or everything) on the proposal link.
-- Null when a request can be sent, or nothing is left to pay.
drop function public.proposal_balance(uuid);
create function public.proposal_balance(p_quote uuid)
returns table (remaining_cents bigint, requestable boolean, open_request_cents bigint, open_request_at timestamptz,
               waiting_on text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_quote       public.quotes;
  v_req         public.proposal_payment_requests;
  v_left        bigint;
  v_requestable boolean;
begin
  select * into v_quote from public.quotes where id = p_quote;
  if not found or not private.has_permission('quotes.approve_send', v_quote.org_id) then
    return;
  end if;
  v_req := private.proposal_open_request(p_quote);
  v_left := private.proposal_remaining(v_quote);
  v_requestable := 'balance' = any(private.proposal_payable(v_quote));
  return query select v_left, v_requestable, v_req.amount_cents, v_req.created_at,
    case
      when v_requestable or v_left <= 0 or v_quote.status <> 'accepted' then null
      when exists (select 1 from public.proposal_payments
                    where quote_id = p_quote and status = 'processing') then 'clearing'
      when not exists (select 1 from public.proposal_payments
                        where quote_id = p_quote and status = 'paid') then 'deposit'
    end;
end;
$$;

revoke all on function public.proposal_balance(uuid) from public, anon, authenticated, service_role;
grant execute on function public.proposal_balance(uuid) to authenticated;
