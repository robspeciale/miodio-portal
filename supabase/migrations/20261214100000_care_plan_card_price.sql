-- Care plans: a second Stripe price for paying by card (Rob, 2026-12-14).
--
-- Paying a care plan by bank (ACH) costs its listed price. Paying by card
-- costs (price + $0.30) / 0.971 to cover Stripe's card fee, the same rule
-- as proposal payments. The server keeps both prices in Stripe and puts a
-- running plan on the one that matches the company's default way to pay
-- (src/lib/billing/card-fee.ts and subscriptions.ts).
--
-- stripe_price_id stays the bank price. The new column holds the card one.
-- Only care plans get it; it stays empty for every other offer.
alter table public.offers
  add column stripe_card_price_id text check (length(stripe_card_price_id) <= 200),
  add constraint offers_card_price_care_plan_only check (
    stripe_card_price_id is null or offer_type = 'care_plan'
  );

comment on column public.offers.stripe_card_price_id is
  'Care plans only: the monthly Stripe price charged when the company pays by card ((price + $0.30) / 0.971). Filled in by the server.';

-- What each running plan really costs a month, and how it is paid, copied
-- from Stripe by the server (mirrorSubscription). A plan keeps its price
-- when the catalog price changes later, so the Billing page shows these,
-- not the catalog's price.
alter table public.subscriptions
  add column pay_method text check (pay_method in ('ach', 'card')),
  add column amount_cents integer check (amount_cents >= 0);

comment on column public.subscriptions.pay_method is
  'How the plan is paid: ach (bank, listed price) or card (with the card fee). From Stripe.';
comment on column public.subscriptions.amount_cents is
  'The plan''s monthly price in cents before tax, as Stripe charges it. From Stripe.';
