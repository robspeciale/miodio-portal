-- =====================================================================
-- Partner and customer referral terms: part 2. Ending a program, and
-- closing an account.
--
--   1. program_end: a superadmin ends a program. New rewards stop at once;
--      everyone with unused credit from it gets at least 60 days' notice.
--   2. Closing an account:
--      * the holder does it (a company's Owner, or a partner): they see the
--        unused credit and the warning, and confirm. Only then does the
--        credit end, and the balance, time and confirmation are saved;
--      * MioDio does it: a written reason is needed. Fraud or breach: the
--        unused credit is forfeited. Any other reason: 60 days' notice, and
--        the person can still sign in and use the credit until it ends.
--      These functions decide the CREDIT only. They delete nothing, stop no
--      plan and lock nobody out: the team finishes the closing by hand.
--   3. The 60 days start when the notice email goes out (the server sends it,
--      src/lib/referrals/notices.ts, then calls credit_notice_sent).
--   4. A partner who left or was removed is still paid the cash they already
--      earned (Partner Terms 11.3). Only "paused" makes cash wait. Rewards
--      tied to a fraud are taken back one by one (reward_reverse).
--
-- Tests: tests/db/program-closing.test.ts.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------

-- The open referral credits behind one account, with what is left on each.
--   client   every referral credit the company holds
--   partner  the credits this partner's own rewards became
create function private.program_credits(p_kind text, p_id uuid)
returns table (credit_id uuid, org_id uuid, remaining_cents bigint)
language sql stable security definer set search_path = ''
as $$
  select * from (
    select c.id, c.org_id,
           c.amount_cents - coalesce((select sum(i.credit_applied_cents) from public.invoices i
                                       where i.credit_id = c.id and i.status <> 'void'), 0) as remaining
      from public.credits c
     where c.kind = 'referral' and c.status = 'open' and (c.ends_at is null or c.ends_at > now())
       and case p_kind
             when 'client' then c.org_id = p_id
             else c.id in (select e.credit_id from public.reward_earnings e where e.referrer_id = p_id and e.credit_id is not null)
           end) x
   where x.remaining > 0
$$;

-- The exact warning on the closing screen. Kept with each confirmation.
create function private.account_close_warning() returns text
language sql immutable set search_path = ''
as $$ select 'If you close your account, this unused credit ends. You cannot use it, get it back or exchange it for cash afterwards.'::text $$;

-- What happens to a referral code nobody uses any more. People accept this
-- exact text when they choose a code, and see it again when they leave. This
-- is the ONLY place the words live: change them here (in a new migration
-- once this one is live) and every screen and saved proof follows.
create function private.referral_code_notice() returns text
language sql immutable set search_path = ''
as $$ select 'If you stop using this code or leave the program, someone else may take it after 90 days. From then on, all future referral rewards from this code, including from your old links, go to them and not to you. Referrals made before then are not affected.'::text $$;

-- The notice, for a referrer who has a code; null for everyone else.
create function private.account_close_code_notice(p_kind text, p_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select private.referral_code_notice()
   where exists (select 1 from public.referral_codes c join public.referrers r on r.id = c.referrer_id
                  where case when p_kind = 'client' then r.org_id = p_id and r.type = 'client' else r.id = p_id end)
$$;

-- Who is closing: the company (its Owner only) or the partner themselves.
-- Answers the id program_credits needs, or refuses.
create function private.account_close_target(p_kind text, p_org uuid) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_kind = 'partner' then
    v_id := (select private.my_partner_id());
  elsif p_kind = 'client' and (select private.viewing_org()) is null then
    select m.org_id into v_id from public.org_members m
     where m.org_id = p_org and m.user_id = (select auth.uid()) and m.role = 'owner' and m.status = 'active';
  end if;
  if v_id is null then
    raise exception 'Only the account''s Owner can close it' using errcode = 'insufficient_privilege';
  end if;
  return v_id;
end;
$$;

revoke all on function private.program_credits(text, uuid), private.account_close_warning(),
  private.referral_code_notice(), private.account_close_code_notice(text, uuid),
  private.account_close_target(text, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. The holder closes their account
-- ---------------------------------------------------------------------

-- What the closing screen shows: {balance_cents, warning, code_notice, closed_at}.
create function public.account_close_preview(p_kind text, p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_id uuid := private.account_close_target(p_kind, p_org);
begin
  return jsonb_build_object(
    'balance_cents', (select coalesce(sum(remaining_cents), 0) from private.program_credits(p_kind, v_id)),
    'warning', private.account_close_warning(),
    'code_notice', private.account_close_code_notice(p_kind, v_id),
    'closed_at', (select max(a.confirmed_at) from private.account_closings a
                   where a.kind = p_kind and a.done_at is null and case when p_kind = 'client' then a.org_id else a.referrer_id end = v_id));
end;
$$;

-- The separate confirmation. p_balance_shown is the amount that was on the
-- screen: if the credit changed meanwhile, nothing happens and the person
-- sees the new amount first.
create function public.account_close_confirm(p_kind text, p_org uuid, p_balance_shown bigint, p_user_agent text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id      uuid := private.account_close_target(p_kind, p_org);
  v_balance bigint;
  v_addr    record;
  v_ref     uuid;
  v_closing uuid;
begin
  perform private.referral_not_viewing();
  if exists (select 1 from private.account_closings a where a.kind = p_kind and a.done_at is null
              and case when p_kind = 'client' then a.org_id else a.referrer_id end = v_id) then
    raise exception 'Already closing' using errcode = 'unique_violation';
  end if;
  -- Lock the credits so the balance cannot change under us.
  perform 1 from public.credits c where c.id in (select credit_id from private.program_credits(p_kind, v_id)) for update;
  select coalesce(sum(remaining_cents), 0) into v_balance from private.program_credits(p_kind, v_id);
  if p_balance_shown is distinct from v_balance then
    raise exception 'The credit changed: look again' using errcode = 'serialization_failure';
  end if;
  select r.id into v_ref from public.referrers r
   where case when p_kind = 'client' then r.org_id = v_id and r.type = 'client' else r.id = v_id end;
  select * into v_addr from private.client_address();
  insert into private.account_closings (kind, org_id, referrer_id, name, side, balance_cents, warning_text, credit_result,
                                        user_id, email, ip, ip_source, user_agent)
  values (p_kind, case when p_kind = 'client' then v_id end, v_ref,
          coalesce((select o.name from public.organizations o where p_kind = 'client' and o.id = v_id),
                   (select f.brand_name from public.referrers f where f.id = v_ref), 'Partner'),
          'holder', v_balance, concat_ws(E'\n', private.account_close_warning(), private.account_close_code_notice(p_kind, v_id)), 'ended',
          (select auth.uid()), (select u.email from auth.users u where u.id = (select auth.uid())), v_addr.ip, v_addr.source, left(p_user_agent, 400))
  returning id into v_closing;
  update public.credits set status = 'void' where id in (select credit_id from private.program_credits(p_kind, v_id));
  update public.referrers set status = 'removed' where id = v_ref;
  perform private.write_audit('account.close_confirmed', case when p_kind = 'client' then v_id end, 'account_closings', v_closing::text,
    'Account holder confirmed closing the account', jsonb_build_object('kind', p_kind, 'balance_cents', v_balance));
  return v_closing;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. MioDio closes an account, and the team's list
-- ---------------------------------------------------------------------

-- p_kind client: p_id is the company; partner: p_id is the referrer.
-- rewards.manage (superadmins), because it can end someone's credit.
create function public.account_close_by_team(p_kind text, p_id uuid, p_reason text, p_note text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_name    text;
  v_ref     uuid;
  v_balance bigint;
  v_result  text := case when p_reason in ('fraud', 'breach') then 'forfeited' else 'notice' end;
  v_id      uuid;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('rewards.manage', null) then
    raise exception 'Only a superadmin can close an account' using errcode = 'insufficient_privilege';
  end if;
  if p_reason is null or p_reason not in ('fraud', 'breach', 'other') or length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'Pick a reason and write what happened' using errcode = 'invalid_parameter_value';
  end if;
  if p_kind = 'client' then
    select o.name into v_name from public.organizations o where o.id = p_id;
    select r.id into v_ref from public.referrers r where r.org_id = p_id and r.type = 'client';
  elsif p_kind = 'partner' then
    select coalesce(r.brand_name, 'Partner'), r.id into v_name, v_ref from public.referrers r where r.id = p_id and r.type = 'partner';
  end if;
  if v_name is null then
    raise exception 'No such account' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from private.account_closings a where a.kind = p_kind and a.done_at is null
              and case when p_kind = 'client' then a.org_id else a.referrer_id end = p_id) then
    raise exception 'Already closing' using errcode = 'unique_violation';
  end if;
  perform 1 from public.credits c where c.id in (select credit_id from private.program_credits(p_kind, p_id)) for update;
  select coalesce(sum(remaining_cents), 0) into v_balance from private.program_credits(p_kind, p_id);
  insert into private.account_closings (kind, org_id, referrer_id, name, side, reason, note, balance_cents, credit_result, user_id, email)
  values (p_kind, case when p_kind = 'client' then p_id end, v_ref, v_name, 'miodio', p_reason, left(btrim(p_note), 1000),
          v_balance, v_result, (select auth.uid()), (select u.email from auth.users u where u.id = (select auth.uid())))
  returning id into v_id;
  if v_result = 'forfeited' then
    update public.credits set status = 'void' where id in (select credit_id from private.program_credits(p_kind, p_id));
  else
    update public.credits set notice_cause = 'account_closed'
     where id in (select credit_id from private.program_credits(p_kind, p_id)) and notice_cause is null;
  end if;
  update public.referrers set status = 'removed' where id = v_ref;
  perform private.write_audit('account.closed_by_team', case when p_kind = 'client' then p_id end, 'account_closings', v_id::text,
    'MioDio closed an account (' || p_reason || ')', jsonb_build_object('kind', p_kind, 'reason', p_reason, 'balance_cents', v_balance));
  return jsonb_build_object('id', v_id, 'balance_cents', v_balance, 'credit_result', v_result);
end;
$$;

-- The team finished the rest of a closing (plans, files, the company).
create function public.account_closing_done(p_closing uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('rewards.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  update private.account_closings set done_at = now(), done_by = (select auth.uid()) where id = p_closing and done_at is null;
  if not found then raise exception 'Nothing to finish' using errcode = 'no_data_found'; end if;
end;
$$;

-- The team's "Programs and closings" tab: both programs, and the closings.
create function public.program_overview() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.works_on_referrals() then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return jsonb_build_object(
    'programs', (select jsonb_agg(jsonb_build_object(
        'type', t.type, 'version', private.program_terms_version(t.type),
        'ended_at', (select e.ended_at from private.program_endings e where e.program = t.type),
        'accepted', (select count(*) from public.referrers f where f.type = t.type and f.status <> 'removed' and private.referrer_accepted(f.id)),
        'waiting', (select count(*) from public.referrers f where f.type = t.type and f.status <> 'removed' and not private.referrer_accepted(f.id))))
      from (values ('partner'), ('client')) t(type)),
    'closings', coalesce((select jsonb_agg(x order by x.confirmed_at desc) from (
        select a.id, a.kind, a.name, a.side, a.reason, a.note, a.balance_cents, a.credit_result, a.confirmed_at, a.done_at,
               a.org_id, a.referrer_id
          from private.account_closings a order by a.confirmed_at desc limit 100) x), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Ending a program, and the 60-day notices
-- ---------------------------------------------------------------------

-- Ends a program for good (rewards.manage). Answers how many companies hold
-- unused credit from it; the server emails them next.
create function public.program_end(p_type text, p_note text) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('rewards.manage', null) then
    raise exception 'Only a superadmin can end a program' using errcode = 'insufficient_privilege';
  end if;
  if p_type is null or p_type not in ('partner', 'client') then
    raise exception 'Unknown program' using errcode = 'invalid_parameter_value';
  end if;
  insert into private.program_endings (program, ended_by, note)
  values (p_type, (select auth.uid()), nullif(left(btrim(coalesce(p_note, '')), 1000), ''));
  with marked as (
    update public.credits c set notice_cause = 'program_end'
      from public.reward_earnings e join public.referrers f on f.id = e.referrer_id and f.type = p_type
     where e.credit_id = c.id and c.status = 'open' and c.notice_cause is null
    returning c.org_id)
  select count(distinct org_id) into v_count from marked;
  perform private.write_audit('rewards.program_end', null, 'program_endings', p_type, 'Ended the ' || p_type || ' referral program', '{}'::jsonb);
  return v_count;
end;
$$;

-- The notices still to send: one per company and cause, with the credits it
-- covers, what is left, and the Owners to write to. Server only.
create function public.credit_notices_due()
returns table (org_id uuid, cause text, credit_ids uuid[], balance_cents bigint, emails text[])
language sql stable security definer set search_path = ''
as $$
  select c.org_id, c.notice_cause, array_agg(c.id), sum(p.remaining_cents)::bigint,
         array(select u.email::text from public.org_members m join auth.users u on u.id = m.user_id
                where m.org_id = c.org_id and m.role = 'owner' and m.status = 'active' and u.email is not null)
    from public.credits c
    cross join lateral (select x.remaining_cents from private.program_credits('client', c.org_id) x where x.credit_id = c.id) p
   where c.notice_cause is not null and c.notice_sent_at is null and c.status = 'open'
   group by c.org_id, c.notice_cause
$$;

-- The notice email went out: from now the credit has p_ends_at as its last
-- moment. Never less than 60 days away.
create function public.credit_notice_sent(p_credits uuid[], p_ends_at timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_ends_at is null or p_ends_at < now() + interval '60 days' then
    raise exception 'The notice must give at least 60 days' using errcode = 'check_violation';
  end if;
  update public.credits set notice_sent_at = now(), ends_at = p_ends_at
   where id = any (p_credits) and notice_cause is not null and notice_sent_at is null;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Earned cash is paid even after someone left (only "paused" waits)
-- ---------------------------------------------------------------------
-- Both functions are the ones of 20261213105000 with that one rule changed.

create or replace function public.payout_create(
  p_referrer uuid, p_month date, p_earnings uuid[], p_clawbacks uuid[], p_amount integer, p_fee integer,
  p_method text, p_reasons text[]
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref     public.referrers;
  v_id      uuid;
  v_sum     bigint;
  v_back    bigint;
  v_n       integer;
  v_reasons text[] := coalesce(p_reasons, '{}');
begin
  select id into v_id from public.payouts
   where referrer_id = p_referrer and run_month = p_month and status not in ('failed', 'cancelled');
  if v_id is not null then return v_id; end if;

  select * into v_ref from public.referrers where id = p_referrer for update;
  if not found or v_ref.status = 'paused' or v_ref.type <> 'partner' then
    raise exception 'This referrer cannot be paid now' using errcode = 'check_violation';
  end if;
  if not private.referrer_has_w9(p_referrer) then
    raise exception 'No W-9 on file' using errcode = 'check_violation';
  end if;
  if v_ref.recipient_status <> 'ready' or v_ref.stripe_recipient_id is null then
    raise exception 'No bank account ready' using errcode = 'check_violation';
  end if;
  if p_method is distinct from v_ref.payout_method
     or p_fee <> (case when p_method = 'instant' then private.payout_setting('instant_fee_cents') else 0 end) then
    raise exception 'Wrong method or fee' using errcode = 'check_violation';
  end if;

  select count(*), coalesce(sum(amount_cents), 0) into v_n, v_sum from public.reward_earnings
   where id = any (p_earnings) and referrer_id = p_referrer and status = 'payable' and form = 'cash' and payout_id is null;
  if v_n <> coalesce(cardinality(p_earnings), 0) or v_n = 0 then
    raise exception 'Rewards changed: build again' using errcode = 'check_violation';
  end if;
  select count(*), coalesce(sum(e.amount_cents), 0) into v_n, v_back from public.reward_earnings e
    join public.payouts p on p.id = e.payout_id and p.status = 'paid'
   where e.id = any (coalesce(p_clawbacks, '{}')) and e.referrer_id = p_referrer and e.status = 'reversed'
     and e.form = 'cash' and e.clawback_payout_id is null;
  if v_n <> coalesce(cardinality(p_clawbacks), 0) then
    raise exception 'Reversals changed: build again' using errcode = 'check_violation';
  end if;
  if p_amount <> v_sum - v_back or p_amount < private.payout_setting('min_payout_cents') or p_amount - p_fee <= 0 then
    raise exception 'The amount does not add up' using errcode = 'check_violation';
  end if;

  -- The approval rules (step 9), seen from here too.
  if p_amount > private.payout_setting('approval_cents') and not 'over_limit' = any (v_reasons) then
    v_reasons := v_reasons || 'over_limit'::text;
  end if;
  if not exists (select 1 from public.payouts where referrer_id = p_referrer and status in ('sent', 'paid'))
     and not 'first_payout' = any (v_reasons) then
    v_reasons := v_reasons || 'first_payout'::text;
  end if;
  if exists (select 1 from public.reward_earnings e join public.referrals r on r.id = e.referral_id
              where e.id = any (p_earnings) and r.was_held) and not 'fraud_flag' = any (v_reasons) then
    v_reasons := v_reasons || 'fraud_flag'::text;
  end if;

  insert into public.payouts (referrer_id, run_month, amount_cents, fee_cents, net_cents, method, status, approval_reasons)
  values (p_referrer, p_month, p_amount, p_fee, p_amount - p_fee, p_method,
          case when cardinality(v_reasons) > 0 then 'waiting_approval' else 'approved' end, v_reasons)
  returning id into v_id;
  update public.reward_earnings set payout_id = v_id where id = any (p_earnings);
  update public.reward_earnings set clawback_payout_id = v_id where id = any (coalesce(p_clawbacks, '{}'));
  return v_id;
end;
$$;

create or replace function public.payout_prepare_send(p_payout uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay   public.payouts;
  v_ref   public.referrers;
  v_sum   bigint;
  v_back  bigint;
begin
  select * into v_pay from public.payouts where id = p_payout for update;
  if not found or v_pay.status <> 'approved' or v_pay.stripe_payout_id is not null then
    return jsonb_build_object('send', false, 'reason', 'not_approved');
  end if;
  select * into v_ref from public.referrers where id = v_pay.referrer_id;
  -- A reward reversed before the money left was never paid: free it.
  update public.reward_earnings set payout_id = null where payout_id = p_payout and status = 'reversed';
  select coalesce(sum(amount_cents), 0) into v_sum from public.reward_earnings where payout_id = p_payout and status = 'payable';
  select coalesce(sum(amount_cents), 0) into v_back from public.reward_earnings where clawback_payout_id = p_payout;
  if v_sum - v_back < private.payout_setting('min_payout_cents') or v_sum - v_back - v_pay.fee_cents <= 0 then
    update public.payouts set status = 'cancelled' where id = p_payout;
    update public.reward_earnings set payout_id = null where payout_id = p_payout;
    update public.reward_earnings set clawback_payout_id = null where clawback_payout_id = p_payout;
    return jsonb_build_object('send', false, 'reason', 'cancelled');
  end if;
  if v_ref.stripe_recipient_id is null or v_ref.recipient_status <> 'ready' then
    return jsonb_build_object('send', false, 'reason', 'no_recipient');
  end if;
  -- Paused since the run was built: the money waits.
  if v_ref.status = 'paused' then
    return jsonb_build_object('send', false, 'reason', 'not_active');
  end if;
  if v_sum - v_back <> v_pay.amount_cents then
    update public.payouts set amount_cents = v_sum - v_back, net_cents = v_sum - v_back - fee_cents where id = p_payout;
  end if;
  return jsonb_build_object('send', true, 'referrer_id', v_pay.referrer_id, 'amount_cents', v_sum - v_back,
    'fee_cents', v_pay.fee_cents, 'net_cents', v_sum - v_back - v_pay.fee_cents, 'method', v_pay.method,
    'recipient', v_ref.stripe_recipient_id);
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Who may call which function
-- ---------------------------------------------------------------------
revoke all on function
  public.account_close_preview(text, uuid), public.account_close_confirm(text, uuid, bigint, text),
  public.account_close_by_team(text, uuid, text, text), public.account_closing_done(uuid), public.program_overview(),
  public.program_end(text, text), public.credit_notices_due(), public.credit_notice_sent(uuid[], timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function
  public.account_close_preview(text, uuid), public.account_close_confirm(text, uuid, bigint, text),
  public.account_close_by_team(text, uuid, text, text), public.account_closing_done(uuid), public.program_overview(),
  public.program_end(text, text)
  to authenticated;
grant execute on function public.credit_notices_due(), public.credit_notice_sent(uuid[], timestamptz) to service_role;
