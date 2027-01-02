-- The same price for every way to pay (the legal expert's answer A10).
--
-- A card used to cost (price + $0.30) / 0.971, credit and debit alike. Debit
-- and prepaid cards may never pay more, and a credit card may only once Stripe
-- has had 30 days' notice, as its own line after we know the card is a credit
-- card. Until that is built, every way to pay costs the regular price.
-- Running payments keep the amount they were opened with.
create or replace function private.proposal_card_cents(p_base bigint) returns bigint
language sql immutable set search_path = '' as $$
  select p_base
$$;
