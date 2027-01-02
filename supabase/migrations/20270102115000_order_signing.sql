-- What a customer agrees to, and when MioDio signs (Rob, 2027-01-02):
--   1. every proposal says what is included AND what is not;
--   2. an online order is signed with short checkboxes, each saved with its
--      exact words and the time it was ticked;
--   3. MioDio signs an online order only after the first payment clears: by
--      itself when the setting "autoSign" is on, otherwise by a person;
--   4. MioDio can cancel an order it can't deliver as written and refund it all.
-- Older code keeps working: it does not know the new columns, and the boxes
-- and the waiting signature only exist on orders made by order_place().

-- ---------------------------------------------------------------------
-- 1. What the proposal says
-- ---------------------------------------------------------------------
alter table public.quotes
  add column not_included  text check (length(not_included) <= 20000), -- one per line
  -- An online order: the words next to each box, and when MioDio signs and
  -- may cancel. Empty on proposals the team makes.
  add column confirmations jsonb check (jsonb_typeof(confirmations) = 'array' and jsonb_array_length(confirmations) between 1 and 10
                                        and length(confirmations::text) <= 5000),
  add column sign_note     text check (length(sign_note) <= 2000),
  add column cancelled_at  timestamptz; -- an order MioDio cancelled and refunded
alter table public.quotes alter column not_included
  set default 'Anything not listed under Included. It would be a new order with its own price.';
update public.quotes set not_included = default where status in ('ai_draft', 'draft');
grant insert (not_included), update (not_included) on public.quotes to authenticated;
insert into private.audit_redacted_columns (table_name, column_name) values ('quotes', 'not_included');

-- The same guard as before, which now also locks the new texts.
create or replace function private.quote_proposal_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.proposal_number is distinct from old.proposal_number then
    raise exception 'A proposal number never changes' using errcode = 'check_violation';
  end if;

  -- Approving a quote with no expiry date: 30 days from today.
  if old.status in ('ai_draft', 'draft') and new.status = 'approved' and new.valid_until is null then
    new.valid_until := current_date + 30;
  end if;

  -- A test proposal is accepted only through its proposal link.
  if new.is_test and old.status = 'sent' and new.status = 'accepted'
     and coalesce(current_setting('app.proposal_flow', true), '') <> 'on' then
    raise exception 'A test proposal is accepted only through its proposal link' using errcode = 'check_violation';
  end if;

  -- The countersignature is stamped only when a proposal is issued, or after
  -- an online order is paid. Cancelling an order has its own step too.
  if (new.countersignature_id, new.countersigned_at, new.cancelled_at) is distinct from (old.countersignature_id, old.countersigned_at, old.cancelled_at)
     and coalesce(current_setting('app.proposal_flow', true), '') <> 'on' then
    raise exception 'The countersignature is applied only when a proposal is issued or an order is paid' using errcode = 'check_violation';
  end if;

  -- Same rule as the rest of the quote: content changes only as a draft.
  if old.status not in ('ai_draft', 'draft')
     and (new.purpose, new.deliverables, new.timeline, new.signer_name, new.signer_email, new.signer_title,
          new.client_legal_name, new.client_address, new.client_entity, new.allow_pay_in_full, new.is_test,
          new.not_included, new.confirmations, new.sign_note)
         is distinct from
         (old.purpose, old.deliverables, old.timeline, old.signer_name, old.signer_email, old.signer_title,
          old.client_legal_name, old.client_address, old.client_entity, old.allow_pay_in_full, old.is_test,
          old.not_included, old.confirmations, old.sign_note) then
    raise exception 'This quote is locked: reopen it as a draft to change it' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Signing: the same as before, and an order needs every box
-- ---------------------------------------------------------------------
create or replace function public.proposal_sign(
  p_link_hash text, p_token_hash text,
  p_title text, p_body text, p_sha256 text,
  p_method text, p_typed_name text, p_typed_style text, p_image_png text,
  p_checks jsonb, p_ip inet, p_user_agent text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_session  public.proposal_sessions;
  v_quote    public.quotes%rowtype;
  v_template public.contract_templates%rowtype;
  v_contract uuid;
  v_name     text := btrim(coalesce(p_typed_name, ''));
  v_ua       text := left(p_user_agent, 400);
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    raise exception 'This proposal is not available' using errcode = 'no_data_found';
  end if;
  if v_session.consented_at is null then
    raise exception 'Agree to use electronic records first' using errcode = 'check_violation';
  end if;
  select * into v_quote from public.quotes where id = v_session.quote_id for update;
  if v_quote.status <> 'sent' then
    raise exception 'This proposal is not open for signing' using errcode = 'check_violation';
  end if;
  if p_sha256 is distinct from encode(sha256(convert_to(p_body, 'UTF8')), 'hex') then
    raise exception 'The fingerprint does not match the text' using errcode = 'check_violation';
  end if;
  if p_method not in ('typed', 'drawn', 'uploaded') or length(v_name) < 2 or length(v_name) > 120
     or (p_method <> 'typed' and p_image_png is null)
     or (p_image_png is not null and (p_image_png not like 'data:image/png;base64,%' or length(p_image_png) > 300000))
     or (p_method = 'typed' and coalesce(p_typed_style, '') not in ('classic', 'autograph', 'quick', 'neat', 'fine', 'ink'))
     or jsonb_typeof(p_checks) is distinct from 'object'
     or (p_checks ->> 'nda') is distinct from 'true' or (p_checks ->> 'terms') is distinct from 'true' then
    raise exception 'A signature needs both boxes ticked, a name, and a picture when drawn or uploaded'
      using errcode = 'check_violation';
  end if;
  -- An online order: every box of this order ticked, each with its exact words and time.
  if v_quote.confirmations is not null
     and v_quote.confirmations is distinct from
         (select jsonb_agg(c.box -> 'text' order by c.n)
            from jsonb_array_elements(case when jsonb_typeof(p_checks -> 'confirmations') = 'array'
                                           then p_checks -> 'confirmations' else '[]'::jsonb end) with ordinality c (box, n)
           where coalesce(c.box ->> 'at', '') <> '') then
    raise exception 'A signature needs every box ticked' using errcode = 'check_violation';
  end if;
  -- A price for every part: each package line lists its parts, and everything adds up.
  if exists (select 1 from public.quote_items i join public.offers o on o.id = i.offer_id
              where i.quote_id = v_quote.id
                and ((i.price_items is null and o.order_spec ? 'items')
                     or (i.price_items is not null and i.unit_price_cents is distinct from
                         (select sum((x ->> 'cents')::bigint) from jsonb_array_elements(i.price_items) x))))
     or v_quote.total_cents is distinct from (select sum(i.quantity * i.unit_price_cents) from public.quote_items i where i.quote_id = v_quote.id) then
    raise exception 'This proposal needs a price for each item that adds up' using errcode = 'check_violation';
  end if;
  select * into v_template from public.contract_templates where key = 'miodio_proposal' and status = 'active';
  if not found then
    raise exception 'The proposal agreement is not set up' using errcode = 'check_violation';
  end if;

  -- Accept the quote (the one-link flow may also accept a test proposal).
  perform set_config('app.agreements_server', 'on', true);
  perform set_config('app.proposal_flow', 'on', true);
  update public.quotes set status = 'accepted' where id = v_quote.id;
  perform set_config('app.proposal_flow', 'off', true);
  perform set_config('app.agreements_server', 'off', true);

  -- The agreement: the exact text signed, already signed.
  insert into public.contracts (org_id, quote_id, template_id, template_key, template_version, title, body, sha256,
                                status, signed_at)
  values (v_quote.org_id, v_quote.id, v_template.id, v_template.key, v_template.version, p_title, p_body, p_sha256,
          'signed', now())
  returning id into v_contract;

  insert into public.signatures
    (org_id, contract_id, signer_id, signer_email, method, typed_name, drawn_png, typed_style, consent_version,
     contract_sha256, ip, ip_source, user_agent, checks)
  values
    (v_quote.org_id, v_contract, null, v_quote.signer_email, p_method, v_name, p_image_png,
     case when p_method = 'typed' then p_typed_style end, v_session.consent_version,
     p_sha256, p_ip, 'edge', v_ua, p_checks);

  -- The agreement's trail, as for any other signing.
  insert into public.signature_events (org_id, contract_id, event, actor_email, consent_version, at, ip, ip_source, user_agent)
  values
    (v_quote.org_id, v_contract, 'sent', null, null, coalesce(v_quote.countersigned_at, v_quote.sent_at, now()), null, null, null),
    (v_quote.org_id, v_contract, 'consented', v_quote.signer_email, v_session.consent_version, v_session.consented_at, p_ip, 'edge', v_ua),
    (v_quote.org_id, v_contract, 'signed', v_quote.signer_email, v_session.consent_version, clock_timestamp(), p_ip, 'edge', v_ua);

  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_quote.id, v_quote.org_id, 'signed', p_ip, left(p_user_agent, 500));
  return v_contract;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Rob's authorization, and MioDio's signature on a paid order
-- ---------------------------------------------------------------------
-- The portal signs by itself only under the written authorization the legal
-- expert gave (answer A7, 2027-01-02). It is accepted together with the
-- picture of the signature: its exact words (adoption_text), its version and
-- the time. A signature adopted before has no version, so nothing is signed
-- automatically with it. Revoking ends the use of that signature for anything
-- new; agreements already signed stay signed.
alter table public.countersignatures
  add column authorization_version text check (length(authorization_version) between 1 and 40),
  drop constraint countersignatures_adoption_text_check,
  add constraint countersignatures_adoption_text_check check (length(adoption_text) between 20 and 4000);

create table public.countersignature_revocations (
  countersignature_id uuid primary key references public.countersignatures (id) on delete restrict,
  revoked_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz not null default now()
);
create index countersignature_revocations_by_idx on public.countersignature_revocations (revoked_by);
alter table public.countersignature_revocations enable row level security;
revoke all on public.countersignature_revocations from public, anon, authenticated, service_role;
grant select on public.countersignature_revocations to authenticated, service_role;
create trigger audit_row_change after insert or update or delete on public.countersignature_revocations
  for each row execute function private.audit_row_change();
create policy "countersignature_revocations: staff read" on public.countersignature_revocations for select to authenticated
  using ((select private.is_staff()));
create policy "countersignature_revocations: staff need two-factor" on public.countersignature_revocations as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "countersignature_revocations: read-only while viewing as (insert)" on public.countersignature_revocations
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "countersignature_revocations: read-only while viewing as (update)" on public.countersignature_revocations
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "countersignature_revocations: read-only while viewing as (delete)" on public.countersignature_revocations
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- The signature in use: the newest one, unless it was revoked (an older one
-- never comes back by itself). Empty when there is none.
create function public.countersignature_in_use() returns uuid
language sql stable security definer set search_path = '' as $$
  select c.id from (select id from public.countersignatures order by adopted_at desc limit 1) c
   where not exists (select 1 from public.countersignature_revocations r where r.countersignature_id = c.id)
$$;
revoke all on function public.countersignature_in_use() from public, anon, authenticated;
grant execute on function public.countersignature_in_use() to service_role;

-- May the portal sign by itself now? Needs the authorization and the switch.
create function private.may_auto_sign() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value -> 'autoSign' from public.settings where key = 'orders') = 'true'::jsonb, false)
     and exists (select 1 from public.countersignatures c
                  where c.id = public.countersignature_in_use() and c.authorization_version is not null)
$$;
revoke all on function private.may_auto_sign() from public, anon, authenticated, service_role;

-- Adopting a signature, now with the authorization's version. Older code
-- calls it without one, and that signature then never signs by itself.
drop function public.adopt_countersignature(text, text);
create function public.adopt_countersignature(p_image_png text, p_adoption_text text, p_authorization_version text default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (select private.staff_role()) is distinct from 'superadmin' or not (select private.is_aal2())
     or (select private.viewing_org()) is not null then
    raise exception 'Only a superadmin adopts the countersignature' using errcode = 'insufficient_privilege';
  end if;
  if p_image_png is null or p_image_png not like 'data:image/png;base64,%' or length(p_image_png) > 600000 then
    raise exception 'The signature must be a PNG picture' using errcode = 'check_violation';
  end if;
  insert into public.countersignatures (image_png, sha256, adoption_text, adopted_by, authorization_version)
    values (p_image_png, encode(sha256(convert_to(p_image_png, 'UTF8')), 'hex'), p_adoption_text, (select auth.uid()), p_authorization_version)
    returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.adopt_countersignature(text, text, text) from public, anon, service_role;
grant execute on function public.adopt_countersignature(text, text, text) to authenticated;

-- "Revoke": takes effect at once, for proposals and for online orders.
create function public.revoke_countersignature() returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := public.countersignature_in_use();
begin
  if (select private.staff_role()) is distinct from 'superadmin' or not (select private.is_aal2())
     or (select private.viewing_org()) is not null then
    raise exception 'Only a superadmin revokes the countersignature' using errcode = 'insufficient_privilege';
  end if;
  if v_id is null then
    return false;
  end if;
  insert into public.countersignature_revocations (countersignature_id, revoked_by) values (v_id, (select auth.uid()))
    on conflict do nothing;
  return true;
end;
$$;
revoke all on function public.revoke_countersignature() from public, anon, service_role;
grant execute on function public.revoke_countersignature() to authenticated;

-- A revoked signature is never put on anything new, whichever function asks
-- (issuing a proposal picks the newest one without knowing about this).
create function private.no_revoked_countersignature() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.countersignature_id is not null and new.countersignature_id is distinct from old.countersignature_id
     and exists (select 1 from public.countersignature_revocations r where r.countersignature_id = new.countersignature_id) then
    raise exception 'Adopt MioDio''s countersignature first: the last one was revoked' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function private.no_revoked_countersignature() from public, anon, authenticated, service_role;
create trigger no_revoked_countersignature before update on public.quotes
  for each row execute function private.no_revoked_countersignature();

-- Stamps the newest adopted signature. Returns the agreement's id.
create function private.order_countersign(p_quote uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_quote    public.quotes%rowtype;
  v_counter  uuid;
  v_contract uuid;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if v_quote.source is distinct from 'buy_online' or v_quote.status <> 'accepted' or v_quote.cancelled_at is not null
     or v_quote.countersignature_id is not null then
    raise exception 'This order does not wait for MioDio''s signature' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.proposal_payments where quote_id = p_quote and status = 'paid') then
    raise exception 'MioDio signs an order after its first payment clears' using errcode = 'check_violation';
  end if;
  v_counter := public.countersignature_in_use();
  select id into v_contract from public.contracts where quote_id = p_quote and status = 'signed' order by signed_at desc limit 1;
  if v_counter is null or v_contract is null then
    raise exception 'Adopt MioDio''s countersignature first' using errcode = 'check_violation';
  end if;
  perform set_config('app.proposal_flow', 'on', true);
  update public.quotes set countersignature_id = v_counter, countersigned_at = now() where id = p_quote;
  perform set_config('app.proposal_flow', 'off', true);
  return v_contract;
end;
$$;
revoke all on function private.order_countersign(uuid) from public, anon, authenticated, service_role;

-- The server, right after a payment cleared:
--   signed   MioDio signed it now ("autoSign" is on and Rob's authorization stands)
--   waiting  a person signs it
--   none     nothing to sign (not an online order, signed before, or cancelled)
create function public.order_paid(p_quote uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_quote public.quotes%rowtype;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if v_quote.source is distinct from 'buy_online' or v_quote.status <> 'accepted' or v_quote.cancelled_at is not null
     or v_quote.countersignature_id is not null
     or not exists (select 1 from public.proposal_payments where quote_id = p_quote and status = 'paid') then
    return jsonb_build_object('status', 'none');
  end if;
  if private.may_auto_sign() then
    return jsonb_build_object('status', 'signed', 'contract_id', private.order_countersign(p_quote));
  end if;
  return jsonb_build_object('status', 'waiting', 'org_id', v_quote.org_id,
    'order_id', (select id from public.orders where quote_id = p_quote order by created_at desc limit 1));
end;
$$;
revoke all on function public.order_paid(uuid) from public, anon, authenticated;
grant execute on function public.order_paid(uuid) to service_role;

-- "Sign for MioDio", by the people who may send proposals.
create function public.order_sign(p_quote uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  select org_id into v_org from public.quotes where id = p_quote;
  if not found or (select private.viewing_org()) is not null or not private.has_permission('quotes.approve_send', v_org) then
    raise exception 'Not allowed to sign this order' using errcode = 'insufficient_privilege';
  end if;
  return private.order_countersign(p_quote);
end;
$$;
revoke all on function public.order_sign(uuid) from public, anon, service_role;
grant execute on function public.order_sign(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Cancelling an order
-- ---------------------------------------------------------------------
-- Nothing more can be paid on a cancelled order.
create or replace function private.proposal_payable(p_quote public.quotes) returns text[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_paid text[];
begin
  if p_quote.status <> 'accepted' or p_quote.total_cents <= 0 or p_quote.cancelled_at is not null then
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

-- Stops the order and says which payments to give back; the server then
-- refunds them in Stripe. Safe to run again when a refund did not go through.
create function public.order_cancel(p_quote uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_quote public.quotes%rowtype;
  v_open  text[];
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or (select private.viewing_org()) is not null or not private.has_permission('refunds.issue', v_quote.org_id) then
    raise exception 'Not allowed to cancel this order' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.source <> 'buy_online' or v_quote.status <> 'accepted' then
    raise exception 'Only a signed online order is cancelled this way' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.proposal_payments where quote_id = p_quote and status = 'processing') then
    raise exception 'A bank payment is still clearing' using errcode = 'object_not_in_prerequisite_state';
  end if;
  update public.proposal_payments set status = 'expired', updated_at = now() where quote_id = p_quote and status = 'open';
  -- Every page that was never paid, also the ones closed here before: if Stripe
  -- did not answer the last time, running this again must close them after all.
  select coalesce(array_agg(stripe_checkout_session_id), '{}') into v_open from public.proposal_payments
   where quote_id = p_quote and status = 'expired' and stripe_checkout_session_id is not null;
  if v_quote.cancelled_at is null then
    perform set_config('app.proposal_flow', 'on', true);
    update public.quotes set cancelled_at = now() where id = p_quote;
    perform set_config('app.proposal_flow', 'off', true);
  end if;
  return jsonb_build_object('fresh', v_quote.cancelled_at is null, 'checkouts', to_jsonb(v_open), 'payments', coalesce(
    (select jsonb_agg(p.id) from public.payments p join public.invoices i on i.id = p.invoice_id
      where i.quote_id = p_quote and p.kind = 'payment' and p.status = 'succeeded'), '[]'::jsonb));
end;
$$;
revoke all on function public.order_cancel(uuid) from public, anon, service_role;
grant execute on function public.order_cancel(uuid) to authenticated;
