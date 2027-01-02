-- =====================================================================
-- The life of an order after it is signed: work starts, the work is ready,
-- it is handed over, or the customer cancels it. The rules come from the
-- approved legal answers (A2, A13, and points 4, 8 and 9 of 2027-01-02):
--   * The customer cancels before work starts: MioDio keeps 25% of the order
--     price or $500, whichever is more, never more than half the price and
--     never more than what was paid. The rest goes back by itself.
--   * The customer cancels after work started: no refund, and the whole price
--     is due 15 days later. The finished work is handed over once it is paid.
--   * The work is ready: the second half is due. It counts as late only 5
--     business days later. Hand-over waits until everything is paid.
-- Starting, cancelling and the rest all lock the same quote first, so a
-- cancellation and a start can never both happen.
-- Applied before the code: nothing here changes what older code does.
-- =====================================================================

create table public.order_progress (
  quote_id        uuid primary key references public.quotes (id) on delete cascade,
  org_id          uuid not null references public.organizations (id) on delete cascade,
  -- Each moment is written once and never changes (the guard below).
  work_started_at timestamptz,
  work_started_by uuid references auth.users (id) on delete set null,
  ready_at        timestamptz,
  ready_by        uuid references auth.users (id) on delete set null,
  -- Where they can see the finished work without getting a copy of it.
  preview_url     text check (preview_url ~ '^https://' and length(preview_url) <= 500),
  handed_over_at  timestamptz,
  handed_over_by  uuid references auth.users (id) on delete set null,
  -- The customer's own cancellation (MioDio's is quotes.cancelled_at alone).
  cancelled_at    timestamptz,
  cancelled_by    uuid references auth.users (id) on delete set null, -- a team member, when they cancelled in writing
  fee_cents       bigint check (fee_cents >= 0),
  refunds         jsonb not null default '[]' check (jsonb_typeof(refunds) = 'array'), -- [{payment, cents}]
  settled_at      timestamptz, -- payment pages closed and every refund asked for
  -- The unpaid rest: due on this day, and late only after late_on.
  due_on          date,
  late_on         date,
  reminders_sent  smallint not null default 0,
  reminded_at     timestamptz,
  created_at      timestamptz not null default now(),
  check (ready_at is null or work_started_at is not null)
);
create index order_progress_org_idx on public.order_progress (org_id);
create index order_progress_started_by_idx on public.order_progress (work_started_by);
create index order_progress_ready_by_idx on public.order_progress (ready_by);
create index order_progress_handed_by_idx on public.order_progress (handed_over_by);
create index order_progress_cancelled_by_idx on public.order_progress (cancelled_by);
create index order_progress_unsettled_idx on public.order_progress (cancelled_at) where cancelled_at is not null and settled_at is null;
create index order_progress_due_idx on public.order_progress (due_on) where due_on is not null;

create function private.order_progress_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (old.work_started_at is not null and new.work_started_at is distinct from old.work_started_at)
     or (old.ready_at is not null and (new.ready_at, new.preview_url) is distinct from (old.ready_at, old.preview_url))
     or (old.handed_over_at is not null and new.handed_over_at is distinct from old.handed_over_at)
     or (old.cancelled_at is not null and (new.cancelled_at, new.fee_cents, new.refunds) is distinct from (old.cancelled_at, old.fee_cents, old.refunds))
     or new.quote_id is distinct from old.quote_id or new.org_id is distinct from old.org_id then
    raise exception 'A recorded step of an order never changes' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function private.order_progress_guard() from public, anon, authenticated, service_role;
create trigger order_progress_guard before update on public.order_progress for each row execute function private.order_progress_guard();
create trigger audit after insert or update or delete on public.order_progress for each row execute function private.audit_row_change();

alter table public.order_progress enable row level security;
revoke all on public.order_progress from public, anon, authenticated, service_role;
-- Read: whoever may read the quote. Writes: only the functions below.
grant select on public.order_progress to authenticated, service_role;
create policy "order_progress: read with the quote" on public.order_progress for select to authenticated
  using (exists (select 1 from public.quotes q where q.id = quote_id));
create policy "order_progress: staff need two-factor" on public.order_progress as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "order_progress: read-only while viewing as (insert)" on public.order_progress as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "order_progress: read-only while viewing as (update)" on public.order_progress as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "order_progress: read-only while viewing as (delete)" on public.order_progress as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);

-- The new steps also go in the proposal's trail.
alter table public.proposal_events drop constraint proposal_events_event_check;
alter table public.proposal_events add constraint proposal_events_event_check
  check (event in ('opened', 'code_sent', 'code_failed', 'code_verified', 'consented', 'nda_read', 'terms_opened', 'signed',
                   'pay_started', 'pay_processing', 'paid', 'pay_failed', 'emailed', 'payment_requested',
                   'work_started', 'work_ready', 'handed_over', 'customer_cancelled'));

-- ---------------------------------------------------------------------
-- The rules, each in one place so a changed answer is one change
-- ---------------------------------------------------------------------
-- What MioDio keeps when the customer cancels before work starts.
create function private.order_cancel_fee(p_price bigint, p_paid bigint) returns bigint
language sql immutable set search_path = '' as $$
  select least(greatest(round(p_price * 0.25)::bigint, 50000), p_price / 2, p_paid);
$$;
-- The day the rest is due after a late cancellation. p_ready: the day the
-- ready notice went out, if it did: the rest was due that day already (Terms
-- 4.8 and 7.2; Rob's third answers file, point 1, 2027-01-02).
create function private.order_cancel_due(p_cancelled date, p_ready date) returns date
language sql immutable set search_path = '' as $$ select coalesce(p_ready, p_cancelled + 15); $$;
-- A number of business days later (Monday to Friday).
create function private.business_days_after(p_day date, p_days integer) returns date
language sql immutable set search_path = '' as $$
  select d::date from generate_series(p_day + 1, p_day + p_days * 2 + 5, interval '1 day') d
   where extract(isodow from d) < 6 order by d offset p_days - 1 limit 1;
$$;
create function private.miodio_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'America/New_York')::date; $$;

-- The payments that can still go back, and how much of each.
create function private.order_refundable(p_quote uuid) returns table (payment uuid, cents bigint, at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.amount_cents - coalesce((select sum(r.amount_cents) from public.payments r
            where r.kind = 'refund' and r.status <> 'failed' and r.stripe_payment_intent_id = p.stripe_payment_intent_id), 0), p.created_at
    from public.payments p join public.invoices i on i.id = p.invoice_id
   where i.quote_id = p_quote and p.kind = 'payment' and p.status = 'succeeded'
     and not exists (select 1 from public.payments d where d.kind = 'dispute' and d.stripe_payment_intent_id = p.stripe_payment_intent_id);
$$;

-- Where an order is, and what cancelling it now would mean.
--   cancel: null = it can't be cancelled here; 'clearing' = a payment is on its
--   way, so not now; 'before' / 'after' = before or after work started.
create function private.order_life(p_quote public.quotes) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v      public.order_progress%rowtype;
  v_paid bigint;
  v_how  text;
  v_fee  bigint;
begin
  select * into v from public.order_progress where quote_id = p_quote.id;
  select coalesce(sum(cents), 0) into v_paid from private.order_refundable(p_quote.id);
  if p_quote.status = 'accepted' and p_quote.cancelled_at is null and v.cancelled_at is null and v.handed_over_at is null
     -- Only an agreement signed with the refund rules next to its boxes.
     and exists (select 1 from public.contracts c join public.signatures s on s.contract_id = c.id
                  where c.quote_id = p_quote.id and c.status = 'signed' and s.checks ->> 'boxesCoverAll' = 'true') then
    v_how := case
      when v.work_started_at is not null then 'after'
      -- A payment is clearing, or is not in the books yet.
      when exists (select 1 from public.proposal_payments where quote_id = p_quote.id and status = 'processing')
        or (select count(*) from public.proposal_payments where quote_id = p_quote.id and status = 'paid')
           > (select count(*) from public.payments p join public.invoices i on i.id = p.invoice_id
               where i.quote_id = p_quote.id and p.kind = 'payment' and p.status = 'succeeded') then 'clearing'
      else 'before' end;
  end if;
  v_fee := private.order_cancel_fee(p_quote.total_cents, v_paid);
  return jsonb_build_object(
    'cancel', v_how, 'paid', v_paid,
    'fee', coalesce(v.fee_cents, case when v_how = 'before' then v_fee end),
    'refund', case when v.cancelled_at is not null then (select coalesce(sum((x ->> 'cents')::bigint), 0) from jsonb_array_elements(v.refunds) x)
                   when v_how = 'before' then v_paid - v_fee end,
    'remaining', private.proposal_remaining(p_quote),
    'dueIfCancelled', private.order_cancel_due(private.miodio_today(), (v.ready_at at time zone 'America/New_York')::date),
    'startedAt', v.work_started_at, 'readyAt', v.ready_at, 'previewUrl', v.preview_url, 'handedOverAt', v.handed_over_at,
    -- Until this day they can say what doesn't match the "Included" list.
    'reportBy', case when v.ready_at is not null then private.business_days_after((v.ready_at at time zone 'America/New_York')::date, 5) end,
    'cancelledAt', v.cancelled_at, 'dueOn', v.due_on, 'lateOn', v.late_on);
end;
$$;

-- ---------------------------------------------------------------------
-- The team's three steps
-- ---------------------------------------------------------------------
create function private.order_step_check(p_quote uuid) returns public.quotes
language plpgsql security definer set search_path = '' as $$
declare v_quote public.quotes%rowtype;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or (select private.viewing_org()) is not null or not private.has_permission('quotes.approve_send', v_quote.org_id) then
    raise exception 'Not allowed to change this order' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.status <> 'accepted' or v_quote.cancelled_at is not null then
    raise exception 'This order is not running' using errcode = 'check_violation';
  end if;
  return v_quote;
end;
$$;

-- "Start work": only once it is signed by both sides and the first payment cleared.
create function public.order_start_work(p_quote uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_quote public.quotes%rowtype;
begin
  v_quote := private.order_step_check(p_quote);
  if (v_quote.source = 'buy_online' and v_quote.countersignature_id is null)
     or not exists (select 1 from public.proposal_payments where quote_id = p_quote and status = 'paid') then
    raise exception 'Work starts after the first payment clears and both sides signed' using errcode = 'check_violation';
  end if;
  insert into public.order_progress (quote_id, org_id, work_started_at, work_started_by)
    values (p_quote, v_quote.org_id, now(), (select auth.uid())) on conflict (quote_id) do nothing;
  if not found then
    raise exception 'Work on this order started already' using errcode = 'check_violation';
  end if;
  insert into public.proposal_events (quote_id, org_id, event) values (p_quote, v_quote.org_id, 'work_started');
end;
$$;

-- "Send the ready notice". Answers how much is still unpaid.
create function public.order_work_ready(p_quote uuid, p_preview text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_quote public.quotes%rowtype;
  v_left  bigint;
  v_today date := private.miodio_today();
begin
  v_quote := private.order_step_check(p_quote);
  v_left := private.proposal_remaining(v_quote);
  if v_left > 0 and nullif(btrim(p_preview), '') is null then
    raise exception 'The ready notice needs a preview while something is unpaid' using errcode = 'check_violation';
  end if;
  update public.order_progress set ready_at = now(), ready_by = (select auth.uid()), preview_url = nullif(btrim(p_preview), ''),
         due_on = case when v_left > 0 then v_today end, late_on = case when v_left > 0 then private.business_days_after(v_today, 5) end
   where quote_id = p_quote and work_started_at is not null and ready_at is null and cancelled_at is null;
  if not found then
    raise exception 'The ready notice comes once, after work started' using errcode = 'check_violation';
  end if;
  insert into public.proposal_events (quote_id, org_id, event) values (p_quote, v_quote.org_id, 'work_ready');
  return v_left;
end;
$$;

-- "Handed over": never while something is unpaid. Also after a late
-- cancellation, for the work that was finished by then.
create function public.order_hand_over(p_quote uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_quote public.quotes%rowtype;
begin
  v_quote := private.order_step_check(p_quote);
  if private.proposal_remaining(v_quote) > 0 then
    raise exception 'The work is handed over after everything is paid' using errcode = 'check_violation';
  end if;
  update public.order_progress set handed_over_at = now(), handed_over_by = (select auth.uid())
   where quote_id = p_quote and handed_over_at is null and (ready_at is not null or cancelled_at is not null);
  if not found then
    raise exception 'The ready notice comes first' using errcode = 'check_violation';
  end if;
  insert into public.proposal_events (quote_id, org_id, event) values (p_quote, v_quote.org_id, 'handed_over');
end;
$$;

-- ---------------------------------------------------------------------
-- The customer cancels
-- ---------------------------------------------------------------------
-- p_seen: what the screen said ('before' or 'after', and the refund). If work
-- started or a payment arrived since, nothing happens and they look again.
create function private.order_customer_cancels(p_quote uuid, p_seen text, p_refund bigint, p_by uuid, p_ip inet, p_user_agent text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_quote   public.quotes%rowtype;
  v_life    jsonb;
  v_left    bigint;
  v_today   date := private.miodio_today();
  v_refunds jsonb := '[]';
  r         record;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  v_life := private.order_life(v_quote);
  if v_life ->> 'cancel' is null then
    raise exception 'This order can''t be cancelled here' using errcode = 'check_violation';
  end if;
  if v_life ->> 'cancel' = 'clearing' then
    raise exception 'A bank payment is still clearing' using errcode = 'object_not_in_prerequisite_state';
  end if;
  if v_life ->> 'cancel' is distinct from p_seen or coalesce((v_life ->> 'refund')::bigint, 0) is distinct from coalesce(p_refund, 0) then
    return jsonb_build_object('status', 'changed');
  end if;

  if p_seen = 'before' then
    -- Give back the newest payment first.
    v_left := (v_life ->> 'refund')::bigint;
    for r in select * from private.order_refundable(p_quote) order by at desc, payment loop
      exit when v_left <= 0;
      continue when r.cents <= 0;
      v_refunds := v_refunds || jsonb_build_object('payment', r.payment, 'cents', least(r.cents, v_left));
      v_left := v_left - least(r.cents, v_left);
    end loop;
    update public.proposal_payments set status = 'expired', updated_at = now() where quote_id = p_quote and status = 'open';
    insert into public.order_progress (quote_id, org_id, cancelled_at, cancelled_by, fee_cents, refunds)
      values (p_quote, v_quote.org_id, now(), p_by, (v_life ->> 'fee')::bigint, v_refunds);
    perform set_config('app.proposal_flow', 'on', true);
    update public.quotes set cancelled_at = now() where id = p_quote;
    perform set_config('app.proposal_flow', 'off', true);
  else
    v_left := (v_life ->> 'remaining')::bigint;
    -- The whole rest is due now, so an installment the team asked for no longer counts.
    update public.proposal_payment_requests set status = 'closed', updated_at = now() where quote_id = p_quote and status = 'open';
    update public.order_progress set cancelled_at = now(), cancelled_by = p_by, settled_at = now() where quote_id = p_quote;
    -- After a ready notice the rest was due already: its days, and the
    -- reminders sent so far, stay as they are.
    update public.order_progress set due_on = private.order_cancel_due(v_today, null), late_on = private.order_cancel_due(v_today, null)
     where quote_id = p_quote and ready_at is null and v_left > 0;
  end if;
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (p_quote, v_quote.org_id, 'customer_cancelled', p_ip, left(p_user_agent, 500));
  return private.order_life((select q from public.quotes q where q.id = p_quote))
    || jsonb_build_object('status', 'cancelled', 'when', p_seen, 'quoteId', p_quote, 'orgId', v_quote.org_id,
         'orderId', (select id from public.orders where quote_id = p_quote order by created_at desc limit 1));
end;
$$;

-- From the order's own page: the link and the browser's session prove who it is.
create function public.order_page_state(p_link_hash text, p_token_hash text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_session public.proposal_sessions;
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then return null; end if;
  return private.order_life((select q from public.quotes q where q.id = v_session.quote_id));
end;
$$;
create function public.order_page_cancel(p_link_hash text, p_token_hash text, p_seen text, p_refund bigint, p_ip inet, p_user_agent text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_session public.proposal_sessions;
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    raise exception 'This proposal is not available' using errcode = 'no_data_found';
  end if;
  return private.order_customer_cancels(v_session.quote_id, p_seen, p_refund, null, p_ip, p_user_agent);
end;
$$;

-- The customer wrote to us instead: a team member who may refund records it.
create function public.order_team_state(p_quote uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_quote public.quotes%rowtype;
begin
  select * into v_quote from public.quotes where id = p_quote;
  if not found or not private.has_permission('quotes.approve_send', v_quote.org_id) then return null; end if;
  return private.order_life(v_quote);
end;
$$;
create function public.order_cancel_in_writing(p_quote uuid, p_seen text, p_refund bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if (select private.viewing_org()) is not null
     or not exists (select 1 from public.quotes q where q.id = p_quote and private.has_permission('refunds.issue', q.org_id)) then
    raise exception 'Not allowed to cancel this order' using errcode = 'insufficient_privilege';
  end if;
  return private.order_customer_cancels(p_quote, p_seen, p_refund, (select auth.uid()), null, null);
end;
$$;

-- Cancelled orders whose payment pages or refunds are not done yet. The
-- server runs this right after a cancellation, and a job tries again.
create function public.order_cancels_to_settle(p_quote uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('quote', o.quote_id, 'refunds', o.refunds, 'checkouts', coalesce(
           (select jsonb_agg(p.stripe_checkout_session_id) from public.proposal_payments p
             where p.quote_id = o.quote_id and p.status = 'expired' and p.stripe_checkout_session_id is not null), '[]'::jsonb))), '[]'::jsonb)
    from public.order_progress o
   where o.cancelled_at is not null and o.settled_at is null and (p_quote is null or o.quote_id = p_quote);
$$;
create function public.order_cancel_settled(p_quote uuid) returns void
language sql security definer set search_path = '' as $$
  update public.order_progress set settled_at = now() where quote_id = p_quote and cancelled_at is not null and settled_at is null;
$$;

-- ---------------------------------------------------------------------
-- Reminders about an unpaid rest
-- ---------------------------------------------------------------------
-- After a ready notice: 3 business days later, then when it is late, then 15
-- business days after the notice. After a cancellation with no ready notice: 5
-- days before it is due, the day after, and 15 days after. None while a payment is clearing.
create function public.order_reminders_due() returns jsonb
language sql stable security definer set search_path = '' as $$
  with open as (
    select o.quote_id, o.org_id, o.due_on, o.late_on, o.reminders_sent, o.cancelled_at is not null as cancelled, o.ready_at is not null as ready,
           private.proposal_remaining(q) as remaining, private.miodio_today() as today,
           case when o.ready_at is null then array[o.due_on - 5, o.due_on + 1, o.due_on + 15]
                else array[private.business_days_after(o.due_on, 3), o.late_on + 1, private.business_days_after(o.due_on, 15)] end as days
      from public.order_progress o join public.quotes q on q.id = o.quote_id
     where o.due_on is not null and o.handed_over_at is null and q.status = 'accepted' and q.cancelled_at is null
       and not exists (select 1 from public.proposal_payments p where p.quote_id = o.quote_id and p.status = 'processing')
  ), next as (
    select *, (select count(*) from unnest(days) d where d <= today) as n from open where remaining > 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('quote', quote_id, 'org', org_id, 'n', n, 'dueOn', due_on, 'lateOn', late_on,
           'late', today > late_on, 'cancelled', cancelled, 'ready', ready, 'remaining', remaining)), '[]'::jsonb)
    from next where n > reminders_sent;
$$;
create function public.order_reminded(p_quote uuid, p_n integer) returns void
language sql security definer set search_path = '' as $$
  update public.order_progress set reminders_sent = p_n, reminded_at = now() where quote_id = p_quote and reminders_sent < p_n;
$$;

-- "Cancel and refund in full" is for MioDio's own cancellation. After the
-- customer's, it would give back the fee too, so it is refused.
alter function public.order_cancel(uuid) rename to order_cancel_full;
alter function public.order_cancel_full(uuid) set schema private;
create function public.order_cancel(p_quote uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.quotes where id = p_quote for update;
  if exists (select 1 from public.order_progress where quote_id = p_quote and cancelled_at is not null) then
    raise exception 'The customer cancelled this order' using errcode = 'check_violation';
  end if;
  return private.order_cancel_full(p_quote);
end;
$$;

revoke all on function private.order_cancel_fee(bigint, bigint), private.order_cancel_due(date, date), private.business_days_after(date, integer),
  private.miodio_today(), private.order_refundable(uuid), private.order_life(public.quotes), private.order_step_check(uuid),
  private.order_customer_cancels(uuid, text, bigint, uuid, inet, text), private.order_cancel_full(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.order_start_work(uuid), public.order_work_ready(uuid, text), public.order_hand_over(uuid), public.order_cancel(uuid),
  public.order_team_state(uuid), public.order_cancel_in_writing(uuid, text, bigint), public.order_page_state(text, text),
  public.order_page_cancel(text, text, text, bigint, inet, text), public.order_cancels_to_settle(uuid), public.order_cancel_settled(uuid),
  public.order_reminders_due(), public.order_reminded(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.order_start_work(uuid), public.order_work_ready(uuid, text), public.order_hand_over(uuid), public.order_cancel(uuid),
  public.order_team_state(uuid), public.order_cancel_in_writing(uuid, text, bigint) to authenticated;
grant execute on function public.order_page_state(text, text), public.order_page_cancel(text, text, text, bigint, inet, text),
  public.order_cancels_to_settle(uuid), public.order_cancel_settled(uuid), public.order_reminders_due(), public.order_reminded(uuid, integer) to service_role;
