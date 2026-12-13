-- =====================================================================
-- Numbers over time for the portal's charts (PR "Panelo UI charts").
--
--   1. public.ops_money_by_month(p_now, p_months)
--        money collected and money returned per month, the last p_months
--        months up to this one (New York months), for the line chart on
--        the ops dashboard (/team/dashboard).
--   2. public.ai_usage_by_day(p_from, p_to)
--        AI calls and cost per day (UTC days, like the AI cap's calendar
--        month), for the spending line on Team > AI > Spending.
--   3. public.ai_usage_by_job(p_from, p_to, p_model)
--        AI calls and cost per job, for the "cost by job" donut on
--        Team > AI > Costs.
--
-- All three are "security invoker": they run with the CALLER's rights,
-- so row-level security still decides which rows go into each sum.
--   * 1 also starts with private.ops_require_view(), like every other ops
--     function (migration 20261213101000_ops_dashboard.sql): anyone
--     without ops.view gets an error, never a row of zeros.
--   * 2 and 3 read public.ai_usage, which only llm.manage and ops.view may
--     read (migration 20261212102000_ai_foundation.sql). Anyone else gets
--     no rows, the same as public.ai_usage_totals.
-- Nothing here writes anything.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Money collected per month
-- ---------------------------------------------------------------------
-- Uses the same rules as ops_money: a Stripe payment counts once per
-- payment intent, a refund once per refund, a lost dispute once per
-- dispute; offline payments count too. Months are New York months. The
-- current month counts up to p_now. Every month in the range gets a row,
-- with zeros when nothing came in.
create function public.ops_money_by_month(p_now timestamptz default now(), p_months integer default 6)
returns table (month date, collected_cents bigint, returned_cents bigint)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  -- The first of this month, in New York, as a plain date.
  v_this date := date_trunc('month', p_now at time zone 'America/New_York')::date;
begin
  perform private.ops_require_view();
  if p_months is null or p_months < 1 or p_months > 24 then
    raise exception 'p_months must be between 1 and 24' using errcode = 'invalid_parameter_value';
  end if;

  return query
  with months as (
    -- The months, oldest first, each with its start and end as moments.
    select m::date as month,
           (m::timestamp at time zone 'America/New_York') as starts,
           least(((m + interval '1 month')::timestamp at time zone 'America/New_York'), p_now) as ends
      from generate_series(v_this - make_interval(months => p_months - 1), v_this, interval '1 month') as m
  ),
  money_in as (
    select distinct on (coalesce(p.stripe_payment_intent_id, p.id::text)) p.amount_cents, p.created_at
      from public.payments p
     where p.kind in ('payment', 'offline') and p.status = 'succeeded'
     order by coalesce(p.stripe_payment_intent_id, p.id::text), p.created_at
  ),
  money_back as (
    select distinct on (p.kind, coalesce(p.stripe_refund_id, p.stripe_dispute_id, p.id::text)) p.amount_cents, p.created_at
      from public.payments p
     where (p.kind = 'refund' and p.status = 'succeeded') or (p.kind = 'dispute' and p.status = 'lost')
     order by p.kind, coalesce(p.stripe_refund_id, p.stripe_dispute_id, p.id::text), p.created_at
  )
  select mo.month,
         (select coalesce(sum(i.amount_cents), 0) from money_in i where i.created_at >= mo.starts and i.created_at < mo.ends)::bigint,
         (select coalesce(sum(b.amount_cents), 0) from money_back b where b.created_at >= mo.starts and b.created_at < mo.ends)::bigint
    from months mo
   order by mo.month;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. AI calls and cost per day
-- ---------------------------------------------------------------------
-- Only days with calls get a row; the page fills in the empty days.
create function public.ai_usage_by_day(p_from timestamptz, p_to timestamptz)
returns table (day date, calls bigint, cost_micro_usd bigint)
language sql stable security invoker set search_path = ''
as $$
  select (u.at at time zone 'UTC')::date, count(*), sum(u.cost_micro_usd)
    from public.ai_usage u
   where u.at >= p_from and u.at < p_to
   group by 1
   order by 1
$$;

-- ---------------------------------------------------------------------
-- 3. AI calls and cost per job
-- ---------------------------------------------------------------------
-- Takes the same model filter as the cost log, so the donut matches the
-- page's other numbers. Biggest cost first.
create function public.ai_usage_by_job(p_from timestamptz, p_to timestamptz, p_model uuid default null)
returns table (job text, calls bigint, cost_micro_usd bigint)
language sql stable security invoker set search_path = ''
as $$
  select u.job, count(*), sum(u.cost_micro_usd)
    from public.ai_usage u
   where u.at >= p_from and u.at < p_to
     and (p_model is null or u.model_id = p_model)
   group by u.job
   order by 3 desc
$$;

-- ---------------------------------------------------------------------
-- Who may call them: signed-in users only (the checks above do the rest).
-- ---------------------------------------------------------------------
revoke all on function public.ops_money_by_month(timestamptz, integer),
  public.ai_usage_by_day(timestamptz, timestamptz),
  public.ai_usage_by_job(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.ops_money_by_month(timestamptz, integer),
  public.ai_usage_by_day(timestamptz, timestamptz),
  public.ai_usage_by_job(timestamptz, timestamptz, uuid) to authenticated;
