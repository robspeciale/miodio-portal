-- =====================================================================
-- Stage 3: the team's ops dashboard (/team/dashboard).
--
-- No new tables. Six read-only functions add up numbers that already sit
-- in the stage 1 and 2 tables, so the screen never has to fetch every row
-- and do the sums in the browser:
--
--   1. public.ops_attention()  what needs someone now: overdue approvals,
--                              invoices whose last payment attempt failed,
--                              and quotes waiting for an admin's approval
--   2. public.ops_money()      recurring revenue (MRR) from care plans, and
--                              money collected this month vs last month
--   3. public.ops_renewals()   care plans renewing in the next 14 days
--   4. public.ops_pipeline()   deals and their value per pipeline column
--   5. public.ops_sessions()   this week's Clarity Sessions and kickoff calls
--                              (the Cal.com bookings already stored)
--   6. public.ops_workload()   per manager: clients, open deals, approvals
--                              waiting and sessions this week
--
-- Who may call what (plan, "Who can do what": "See the audit log and the
-- ops dashboard: Superadmin, Admin, Manager: own workload only"):
--   * 1 to 5 need ops.view (admins and superadmins, after two-factor).
--     Anyone else gets an error, never an empty answer that looks like "0".
--   * 6: a team member with ops.view gets every manager's row; any other
--     team member (a manager) gets only their own row. Clients, leads and
--     partners get an error.
--
-- Every function is "security invoker": it runs with the CALLER's rights,
-- so row-level security still decides which rows go into each sum. The
-- permission check at the top of each one is a second lock on top of that.
--
-- Times: "this month" and "this week" are counted in New York time, the
-- zone the rest of the portal shows (src/i18n/request.ts). Weeks start on
-- Monday. Every function takes p_now (default: now) so tests can fix the
-- clock. Money is whole cents (USD), returned as bigint.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Two small shared rules
-- ---------------------------------------------------------------------

-- Stops the call unless the caller holds ops.view. has_permission already
-- requires two-factor for team roles and answers "no" while a superadmin
-- views the portal as a client.
create function private.ops_require_view() returns void
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if not private.has_permission('ops.view', null) then
    raise exception 'Not allowed to see the ops dashboard' using errcode = 'insufficient_privilege';
  end if;
end;
$$;

-- How many days an approval may wait on the client before it counts as
-- overdue: the day the manager gets a task (setting approval_reminders,
-- manager_task_after_days, 5 at launch). Falls back to 5 if the setting is
-- missing or unreadable.
create function private.ops_overdue_days() returns integer
language sql stable security invoker set search_path = ''
as $$
  select coalesce(
    (select (s.value ->> 'manager_task_after_days')::integer
       from public.settings s where s.key = 'approval_reminders'),
    5)
$$;

revoke all on function private.ops_require_view(), private.ops_overdue_days() from public, anon;
grant execute on function private.ops_require_view(), private.ops_overdue_days() to authenticated;

-- ---------------------------------------------------------------------
-- 1. Needs attention
-- ---------------------------------------------------------------------
-- One list with three kinds of line:
--   overdue_approval  waiting on the client (version 1 or later posted) for
--                     at least ops_overdue_days() days since the current
--                     version was posted, or past its due date
--   failed_payment    an open invoice whose newest payment attempt failed
--                     (amount = what is still due)
--   quote_waiting     a quote drafted by the team or the AI that an admin
--                     has not approved yet (amount = its total so far)
-- since = when the wait started; days = whole days since then.
create function public.ops_attention(p_now timestamptz default now())
returns table (kind text, id uuid, org_id uuid, org_name text, title text,
               amount_cents bigint, since timestamptz, days integer)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_overdue integer := private.ops_overdue_days();
  v_today   date := (p_now at time zone 'America/New_York')::date;
begin
  perform private.ops_require_view();

  return query
  with approvals as (
    -- When each waiting item's current version was posted.
    select a.id, a.org_id, a.title, a.due_date,
           coalesce(v.created_at, a.created_at) as sent_at
      from public.approval_items a
      left join public.approval_versions v on v.item_id = a.id and v.version = a.current_version
     where a.status = 'waiting' and a.current_version >= 1
  ),
  lines as (
    select 'overdue_approval'::text as kind, x.id, x.org_id, x.title, null::bigint as amount_cents, x.sent_at as since
      from approvals x
     where x.sent_at <= p_now - make_interval(days => v_overdue)
        or (x.due_date is not null and x.due_date < v_today)
    union all
    select 'failed_payment', i.id, i.org_id, coalesce(i.number, i.kind), i.amount_due_cents::bigint, p.created_at
      from public.invoices i
      -- The newest payment attempt on the invoice (refunds and disputes
      -- are other kinds and do not count here).
      join lateral (
        select pay.status, pay.created_at from public.payments pay
         where pay.invoice_id = i.id and pay.kind = 'payment'
         order by pay.created_at desc, pay.id desc limit 1
      ) p on true
     where i.status = 'open' and p.status = 'failed'
    union all
    select 'quote_waiting', q.id, q.org_id, q.title, q.total_cents, q.created_at
      from public.quotes q
     where q.status in ('ai_draft', 'draft')
  )
  select l.kind, l.id, l.org_id, o.name, l.title, l.amount_cents, l.since,
         greatest(0, floor(extract(epoch from (p_now - l.since)) / 86400))::integer
    from lines l
    left join public.organizations o on o.id = l.org_id
   order by l.since, l.id;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Recurring revenue and money collected
-- ---------------------------------------------------------------------
-- mrr_cents        the monthly price of every care plan that is active or
--                  past due (a failed renewal is still owed). The price is
--                  the plan's offer price today (founding price while set);
--                  every care plan bills monthly, so no conversion is needed.
--                  Free trial months are left out until they start paying.
-- paying_plans     how many plans went into mrr_cents
-- trialing_plans   plans still in their free month
-- unpriced_plans   paying plans with no price to count (no offer linked):
--                  shown so a missing number is never hidden
-- collected_*      succeeded payments (Stripe and offline), counted when they
--                  succeeded. A Stripe payment counts once even if its
--                  success was recorded twice.
-- returned_*       succeeded refunds plus lost disputes in the same period.
--                  Net collected = collected - returned (done on the screen,
--                  src/lib/ops/math.ts).
-- *_last_to_date   last month up to the same point in the month as now, so
--                  "this month so far" is compared fairly.
create function public.ops_money(p_now timestamptz default now())
returns table (mrr_cents bigint, paying_plans integer, trialing_plans integer, unpriced_plans integer,
               collected_this_month bigint, returned_this_month bigint,
               collected_last_month bigint, returned_last_month bigint,
               collected_last_to_date bigint, returned_last_to_date bigint)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  -- Month starts as moments: midnight on the 1st in New York.
  v_this timestamptz := date_trunc('month', p_now at time zone 'America/New_York') at time zone 'America/New_York';
  v_last timestamptz := (date_trunc('month', p_now at time zone 'America/New_York') - interval '1 month') at time zone 'America/New_York';
  -- The same point last month (clipped to last month's end by the month length).
  v_last_cut timestamptz := least(
    ((p_now at time zone 'America/New_York') - interval '1 month') at time zone 'America/New_York', v_this);
begin
  perform private.ops_require_view();

  return query
  with plans as (
    select s.status, coalesce(o.founding_price_cents, o.list_price_cents) as price
      from public.subscriptions s
      left join public.offers o on o.id = s.offer_id
  ),
  money_in as (
    -- One row per succeeded payment: Stripe payments once per payment intent.
    select distinct on (coalesce(p.stripe_payment_intent_id, p.id::text)) p.amount_cents, p.created_at
      from public.payments p
     where p.kind in ('payment', 'offline') and p.status = 'succeeded'
     order by coalesce(p.stripe_payment_intent_id, p.id::text), p.created_at
  ),
  money_back as (
    -- One row per succeeded refund and per lost dispute.
    select distinct on (p.kind, coalesce(p.stripe_refund_id, p.stripe_dispute_id, p.id::text)) p.amount_cents, p.created_at
      from public.payments p
     where (p.kind = 'refund' and p.status = 'succeeded') or (p.kind = 'dispute' and p.status = 'lost')
     order by p.kind, coalesce(p.stripe_refund_id, p.stripe_dispute_id, p.id::text), p.created_at
  )
  select
    (select coalesce(sum(price), 0) from plans where status in ('active', 'past_due'))::bigint,
    (select count(*) from plans where status in ('active', 'past_due') and price is not null)::integer,
    (select count(*) from plans where status = 'trialing')::integer,
    (select count(*) from plans where status in ('active', 'past_due') and price is null)::integer,
    (select coalesce(sum(amount_cents), 0) from money_in where created_at >= v_this and created_at <= p_now)::bigint,
    (select coalesce(sum(amount_cents), 0) from money_back where created_at >= v_this and created_at <= p_now)::bigint,
    (select coalesce(sum(amount_cents), 0) from money_in where created_at >= v_last and created_at < v_this)::bigint,
    (select coalesce(sum(amount_cents), 0) from money_back where created_at >= v_last and created_at < v_this)::bigint,
    (select coalesce(sum(amount_cents), 0) from money_in where created_at >= v_last and created_at < v_last_cut)::bigint,
    (select coalesce(sum(amount_cents), 0) from money_back where created_at >= v_last and created_at < v_last_cut)::bigint;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Renewals in the next p_days days (14 on the screen)
-- ---------------------------------------------------------------------
-- Care plans (active, past due or in their free month) whose next renewal
-- falls between now and now + p_days. ending = the Owner cancelled, so
-- the plan stops on that date instead of renewing.
create function public.ops_renewals(p_now timestamptz default now(), p_days integer default 14)
returns table (id uuid, org_id uuid, org_name text, plan_name text, amount_cents bigint,
               renews_at timestamptz, status text, ending boolean)
language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform private.ops_require_view();
  if p_days is null or p_days < 1 or p_days > 90 then
    raise exception 'Days must be between 1 and 90' using errcode = 'invalid_parameter_value';
  end if;

  return query
  select s.id, s.org_id, o.name, f.name,
         coalesce(f.founding_price_cents, f.list_price_cents)::bigint,
         s.current_period_end, s.status, s.cancel_at_period_end
    from public.subscriptions s
    left join public.organizations o on o.id = s.org_id
    left join public.offers f on f.id = s.offer_id
   where s.status in ('active', 'past_due', 'trialing')
     and s.current_period_end >= p_now
     and s.current_period_end < p_now + make_interval(days => p_days)
   order by s.current_period_end, s.id;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. The pipeline, one row per column
-- ---------------------------------------------------------------------
-- Open columns count every deal in them. The won and lost columns count only
-- deals closed this month (by closed_at, or created_at if it was never set),
-- so they do not grow forever. value_cents adds up deals that have a price;
-- unpriced counts the ones still "To quote".
create function public.ops_pipeline(p_now timestamptz default now())
returns table (stage_id uuid, key text, name text, outcome text, "position" integer,
               deals integer, value_cents bigint, unpriced integer)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_this timestamptz := date_trunc('month', p_now at time zone 'America/New_York') at time zone 'America/New_York';
begin
  perform private.ops_require_view();

  return query
  select st.id, st.key, st.name, st.outcome, st.position,
         count(d.id)::integer,
         coalesce(sum(d.value_cents), 0)::bigint,
         count(d.id) filter (where d.value_cents is null)::integer
    from public.pipeline_stages st
    left join public.deals d on d.stage_id = st.id
     and (st.outcome = 'open' or (coalesce(d.closed_at, d.created_at) >= v_this and coalesce(d.closed_at, d.created_at) <= p_now))
   group by st.id, st.key, st.name, st.outcome, st.position
   order by st.position;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. This week's sessions and calls (Monday to Sunday, New York time)
-- ---------------------------------------------------------------------
-- Held and confirmed Cal.com bookings starting this week. host_name: the
-- team member's name, or the name Cal.com gave if the host is not linked.
create function public.ops_sessions(p_now timestamptz default now())
returns table (id uuid, org_id uuid, org_name text, attendee_name text, booking_type text,
               starts_at timestamptz, ends_at timestamptz, status text, host_name text)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_week timestamptz := date_trunc('week', p_now at time zone 'America/New_York') at time zone 'America/New_York';
begin
  perform private.ops_require_view();

  return query
  select b.id, b.org_id, o.name, b.attendee_name, b.booking_type, b.starts_at, b.ends_at, b.status,
         coalesce(sm.full_name, b.host_name)
    from public.bookings b
    left join public.organizations o on o.id = b.org_id
    left join public.staff_members sm on sm.user_id = b.host_id
   where b.status in ('held', 'confirmed')
     and b.starts_at >= v_week
     and b.starts_at < v_week + interval '7 days'
   order by b.starts_at, b.id;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Manager workload
-- ---------------------------------------------------------------------
-- One row per team member:
--   clients            client companies assigned to them (leads and past
--                      clients not counted)
--   open_deals         deals they own in an open pipeline column
--   open_deal_cents    the priced value of those deals
--   waiting_approvals  approvals waiting on their assigned clients
--   overdue_approvals  of those, the overdue ones (rule as in section 1)
--   sessions_this_week held or confirmed bookings they host this week
-- Callers with ops.view: every active manager, plus any admin or superadmin
-- who has work in one of the columns. Any other team member: only their own
-- row (always shown, even with all zeros).
create function public.ops_workload(p_now timestamptz default now())
returns table (user_id uuid, name text, role text, clients integer, open_deals integer, open_deal_cents bigint,
               waiting_approvals integer, overdue_approvals integer, sessions_this_week integer)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_all     boolean := private.has_permission('ops.view', null);
  v_me      uuid := (select auth.uid());
  v_overdue integer := private.ops_overdue_days();
  v_today   date := (p_now at time zone 'America/New_York')::date;
  v_week    timestamptz := date_trunc('week', p_now at time zone 'America/New_York') at time zone 'America/New_York';
begin
  -- Team members only, after two-factor (is_staff is false while viewing
  -- the portal as a client).
  if not (private.is_staff() and private.is_aal2()) then
    raise exception 'Not allowed to see the ops dashboard' using errcode = 'insufficient_privilege';
  end if;

  return query
  with people as (
    select s.user_id, s.full_name, s.role::text as role
      from public.staff_members s
     where s.active and (v_all or s.user_id = v_me)
  ),
  waiting as (
    -- Waiting approvals with the moment their current version was posted.
    select a.org_id, a.due_date, coalesce(v.created_at, a.created_at) as sent_at
      from public.approval_items a
      left join public.approval_versions v on v.item_id = a.id and v.version = a.current_version
     where a.status = 'waiting' and a.current_version >= 1
  ),
  counted as (
    select p.user_id, p.full_name, p.role,
      (select count(*) from public.org_assignments oa
         join public.organizations o on o.id = oa.org_id
        where oa.staff_user_id = p.user_id and o.status = 'client')::integer as clients,
      (select count(*) from public.deals d
         join public.pipeline_stages st on st.id = d.stage_id
        where d.owner_id = p.user_id and st.outcome = 'open')::integer as open_deals,
      (select coalesce(sum(d.value_cents), 0) from public.deals d
         join public.pipeline_stages st on st.id = d.stage_id
        where d.owner_id = p.user_id and st.outcome = 'open')::bigint as open_deal_cents,
      (select count(*) from waiting w
         join public.org_assignments oa on oa.org_id = w.org_id and oa.staff_user_id = p.user_id)::integer as waiting_approvals,
      (select count(*) from waiting w
         join public.org_assignments oa on oa.org_id = w.org_id and oa.staff_user_id = p.user_id
        where w.sent_at <= p_now - make_interval(days => v_overdue)
           or (w.due_date is not null and w.due_date < v_today))::integer as overdue_approvals,
      (select count(*) from public.bookings b
        where b.host_id = p.user_id and b.status in ('held', 'confirmed')
          and b.starts_at >= v_week and b.starts_at < v_week + interval '7 days')::integer as sessions_this_week
      from people p
  )
  select c.user_id, c.full_name, c.role, c.clients, c.open_deals, c.open_deal_cents,
         c.waiting_approvals, c.overdue_approvals, c.sessions_this_week
    from counted c
   where c.role = 'manager' or c.user_id = v_me
      or c.clients + c.open_deals + c.waiting_approvals + c.sessions_this_week > 0
   order by c.full_name, c.user_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Who may call the functions: signed-in people only (each function
--    then checks the caller itself). Not signed-out visitors, and not the
--    server's secret key: the dashboard always reads as the person.
-- ---------------------------------------------------------------------
revoke all on function public.ops_attention(timestamptz), public.ops_money(timestamptz),
  public.ops_renewals(timestamptz, integer), public.ops_pipeline(timestamptz),
  public.ops_sessions(timestamptz), public.ops_workload(timestamptz)
  from public, anon, service_role;
grant execute on function public.ops_attention(timestamptz), public.ops_money(timestamptz),
  public.ops_renewals(timestamptz, integer), public.ops_pipeline(timestamptz),
  public.ops_sessions(timestamptz), public.ops_workload(timestamptz)
  to authenticated;
