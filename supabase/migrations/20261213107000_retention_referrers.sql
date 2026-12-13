-- =====================================================================
-- Data retention, part 2: the REFERRER RECORDS class (stage 3)
--
-- The first retention migration (20261213104000_data_retention.sql) was
-- built before the partner program existed, so it left out one row of the
-- build spec's "Data retention" table:
--
--   Referrer records | referrers, referral_codes, referrals,
--   referral_claims, reward_earnings, payouts, referrer_tax_forms |
--   7 years after the referrer's last earning or payout. A partner who
--   never earned: 2 years after their last sign-in.
--
-- This file adds it, using the same machinery as the other classes:
--   * Periods in public.retention_settings (never edited):
--       referrer_records     2557 days (7 years) after the last earning or payout
--       referrer_inactive     730 days (2 years) after the last sign-in, for a
--                            referrer who never earned anything
--       partner_applications  730 days (2 years) after a DECLINED application
--                            was reviewed (housekeeping; see section 7)
--   * Warnings in public.retention_notices. For this class the notice's
--     org_id column holds the REFERRER's id (referrers.id), not a company's:
--     the notice is "one row per organization or referrer" (build spec), and
--     reusing the column keeps the daily job (src/lib/retention/job.ts)
--     unchanged. Like records, there is nobody to warn by email: the notice
--     counts as sent at once, still runs its full 30 days, and the
--     superadmins see it in the monthly list.
--   * Holds: public.retention_holds can now hold a referrer as well as a
--     company. A referrer is also held when its own company (a client
--     referrer) or the company that holds a partner's credit is held.
--   * Deletion in dependency order inside public.retention_delete, with the
--     per-row audit entries switched off (app.retention_delete) and one
--     summary entry. Sealed tax IDs (private.referrer_tax_ids) go with their
--     W-9 rows. Big tables (clicks) go in batches.
--   * Accounts: a partner's own account is removed afterwards by the server
--     (pending_user_ids), when it belongs to no company, is not staff and is
--     no other referrer.
--
-- It also fixes two places where deleting a user failed because of the
-- partner tables (section 2): a signed W-9 (never edited) and the
-- "a partner is a person" rule on referrers.
--
-- Referral clicks were already in the housekeeping purge ("clicks", 2
-- years, 20261213104000); nothing changes for them here.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Classes, periods, notices and holds
-- ---------------------------------------------------------------------

-- The kinds of data (same list as before, three added at the end). The
-- screen shows the words from messages/en.json, "retention.classes".
create or replace function private.retention_classes() returns text[]
language sql immutable set search_path = ''
as $$ select array['project_data', 'lead_data', 'records', 'saved_logins', 'audit_trail', 'sms_consents',
                   'anonymous_chats', 'stripe_events', 'clicks', 'exports',
                   'referrer_records', 'referrer_inactive', 'partner_applications'] $$;

-- The periods at launch. 7 years = 2557 days.
insert into public.retention_settings (class, days, effective_from) values
  ('referrer_records', 2557, '2026-01-01'), ('referrer_inactive', 730, '2026-01-01'),
  ('partner_applications', 730, '2026-01-01');

-- Notices may now be about a referrer.
alter table public.retention_notices drop constraint retention_notices_class_check;
alter table public.retention_notices add constraint retention_notices_class_check
  check (class in ('project_data', 'lead_data', 'records', 'saved_logins', 'referrer_records'));
comment on column public.retention_notices.org_id is
  'The company; for class referrer_records the referrer (referrers.id). No foreign key: the notice outlives both.';

-- Holds: a company (org_id) OR a referrer (referrer_id), exactly one.
-- The company stays unique, so "on conflict (org_id)" in
-- public.retention_set_hold keeps working.
alter table public.retention_holds drop constraint retention_holds_pkey;
alter table public.retention_holds alter column org_id drop not null;
alter table public.retention_holds
  add column referrer_id uuid references public.referrers (id) on delete cascade,
  add constraint retention_holds_org_id_key unique (org_id),
  add constraint retention_holds_referrer_id_key unique (referrer_id),
  add constraint retention_holds_one_subject check (num_nonnulls(org_id, referrer_id) = 1);

-- ---------------------------------------------------------------------
-- 2. Deleting a user: the partner tables
-- ---------------------------------------------------------------------

-- A signed W-9 is never edited, but its signed_by must be able to go empty
-- when the signer's account is deleted ("on delete set null" is an UPDATE).
-- Same split as the other never-edited tables in 20261213104000: deletes
-- keep their own trigger, updates let a pure user unlink through.
drop trigger referrer_tax_forms_guard on public.referrer_tax_forms;
create trigger referrer_tax_forms_guard_delete before delete on public.referrer_tax_forms
  for each row execute function private.referrer_tax_forms_guard();
create trigger referrer_tax_forms_guard_update before update on public.referrer_tax_forms
  for each row when (not private.is_user_unlink('public.referrer_tax_forms', to_jsonb(old), to_jsonb(new)))
  execute function private.referrer_tax_forms_guard();

-- "A partner is a person: an account, or an approved address waiting for
-- one" was a CHECK, so deleting a partner's account (user_id -> empty)
-- failed. The rule moves into a trigger that still refuses making a valid
-- partner row personless, except when its account really was deleted. The
-- row (and its 7-year records) then stays without an account.
alter table public.referrers drop constraint referrers_partner_person;
create function private.referrers_partner_person() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.type <> 'partner' or new.user_id is not null or new.invite_email is not null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'A partner needs an account or an email' using errcode = 'check_violation';
  end if;
  -- An update: fine when the row was already personless, or when the
  -- account it named no longer exists (the account was deleted).
  if (old.type = 'partner' and old.user_id is null and old.invite_email is null)
     or (old.user_id is not null and not exists (select 1 from auth.users u where u.id = old.user_id)) then
    return new;
  end if;
  raise exception 'A partner needs an account or an email' using errcode = 'check_violation';
end;
$$;
revoke all on function private.referrers_partner_person() from public, anon, authenticated, service_role;
create trigger referrers_partner_person before insert or update on public.referrers
  for each row execute function private.referrers_partner_person();

-- A referrer's own custom reward rule goes with the referrer's records.
-- Reward rules are otherwise never deleted (configuration is kept); the
-- retention job is the one exception, like the other never-edited tables.
-- (Same body as 20261212109000 apart from the first check.)
create or replace function private.reward_rules_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and old.scope = 'referrer' and current_setting('app.retention_delete', true) = 'on' then
    return old;
  end if;
  if tg_op = 'UPDATE' and old.retired_at is null and new.retired_at is not null
     and (to_jsonb(old) - 'retired_at') = (to_jsonb(new) - 'retired_at') then
    return new;
  end if;
  raise exception 'Reward rules are never changed: add a new rule instead' using errcode = 'insufficient_privilege';
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------

-- When each referrer's records are due (build spec):
--   * it has earned (a reward, or a payout): 7 years after the latest
--     reward or payout (a payout counts from its paid day when later);
--   * it never earned: 2 years after the last sign-in (a partner's own
--     account; a client company's last activity). The day the referrer was
--     made counts as activity, so a new partner is never due at once.
-- A client company's referrer is left alone while the company is a current
-- client: its records count from the end of its work, like the company's.
create function private.retention_referrer_due() returns table (referrer_id uuid, name text, due_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select r.id, coalesce(r.brand_name, o.name),
         case when m.last_money is not null then m.last_money + private.retention_period('referrer_records')
              when r.type = 'partner' then greatest(r.created_at, u.last_sign_in_at) + private.retention_period('referrer_inactive')
              else greatest(r.created_at, o.last_activity_at) + private.retention_period('referrer_inactive') end
    from public.referrers r
    left join public.organizations o on o.id = r.org_id
    left join auth.users u on u.id = r.user_id
    cross join lateral (select greatest(
        (select max(e.created_at) from public.reward_earnings e where e.referrer_id = r.id),
        (select max(greatest(p.created_at, p.paid_at)) from public.payouts p where p.referrer_id = r.id)) as last_money) m
   where r.type = 'partner' or o.status is distinct from 'client'
$$;

-- Is this company, or for referrer_records this referrer, on hold? A
-- referrer is also held through its own company or the company that holds
-- a partner's credit.
create function private.retention_is_held(p_id uuid, p_class text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select case when p_class = 'referrer_records' then exists (
           select 1 from public.retention_holds h
             join public.referrers r on r.id = p_id
            where h.referrer_id = r.id or h.org_id = r.org_id or h.org_id = r.credit_org_id)
         else exists (select 1 from public.retention_holds h where h.org_id = p_id) end
$$;

-- When each company's (and now each referrer's) data in each class is due.
-- Same as 20261213104000, plus:
--   * records: not again once done (a company row kept for its referrer's
--     records would otherwise be warned every day);
--   * referrer_records: one row per referrer (org_id = the referrer's id).
create or replace function private.retention_org_due() returns table (org_id uuid, org_name text, class text, due_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.name, 'project_data', o.work_ended_at + private.retention_period('project_data')
    from public.organizations o
   where o.status = 'past' and o.work_ended_at is not null
     and not private.retention_done_since(o.id, 'project_data', o.work_ended_at)
  union all
  select o.id, o.name, 'lead_data', o.last_activity_at + private.retention_period('lead_data')
    from public.organizations o
   where o.status = 'lead'
     and not private.retention_done_since(o.id, 'lead_data', o.last_activity_at)
  union all
  select o.id, o.name, 'records', o.work_ended_at + private.retention_period('records')
    from public.organizations o
   where o.status in ('past', 'lead') and o.work_ended_at is not null
     and private.retention_has_records(o.id)
     and not private.retention_done_since(o.id, 'records', o.work_ended_at)
  union all
  select o.id, o.name, 'saved_logins', o.work_ended_at + private.retention_period('saved_logins')
    from public.organizations o
   where o.work_ended_at is not null
     and exists (select 1 from public.vault_items v where v.org_id = o.id)
  union all
  select d.referrer_id, d.name, 'referrer_records', d.due_at
    from private.retention_referrer_due() d
$$;

-- Why a deletion may not run now, or null when it may. Same as before,
-- with referrer_records allowed and holds checked through the helper.
create or replace function private.retention_block_reason(p_org uuid, p_class text, p_now timestamptz) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_notice public.retention_notices%rowtype;
  v_due    timestamptz;
begin
  if p_class not in ('project_data', 'lead_data', 'records', 'referrer_records') then return 'class'; end if;
  if private.retention_paused() then return 'paused'; end if;
  if private.retention_is_held(p_org, p_class) then return 'hold'; end if;
  select * into v_notice from public.retention_notices n
   where n.org_id = p_org and n.class = p_class and n.status = 'pending';
  if not found then return 'no_notice'; end if;
  if v_notice.sent_at is null then return 'notice_not_sent'; end if;
  if v_notice.delete_after > p_now then return 'notice_running'; end if;
  if not v_notice.early then
    -- The clock must still stand: the due day, worked out again now.
    select d.due_at into v_due from private.retention_org_due() d where d.org_id = p_org and d.class = p_class;
    if v_due is null or v_due > p_now then return 'not_due'; end if;
  end if;
  return null;
end;
$$;

revoke all on function private.retention_referrer_due(), private.retention_is_held(uuid, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. The daily job: warnings (same as before, holds through the helper,
--    referrer records counted as sent at once like records)
-- ---------------------------------------------------------------------
create or replace function public.retention_due(p_as_of timestamptz default now())
returns table (notice_id uuid, org_id uuid, org_name text, class text, due_at timestamptz,
               delete_after timestamptz, action text, user_ids uuid[])
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := least(coalesce(p_as_of, now()), now());
begin
  perform private.retention_refresh_dates(v_now);

  -- Cancel: on hold, or (for a normal warning) no longer due within 30
  -- days, or no longer due at all.
  update public.retention_notices n
     set status = 'cancelled', cancelled_at = v_now
   where n.status = 'pending' and n.class <> 'saved_logins'
     and (private.retention_is_held(n.org_id, n.class)
          or (not n.early and not exists (
                select 1 from private.retention_org_due() d
                 where d.org_id = n.org_id and d.class = n.class and d.due_at <= v_now + interval '30 days')));

  -- Saved logins: done once the vault job removed them (or the clock moved).
  update public.retention_notices n
     set status = case when exists (select 1 from public.organizations o where o.id = n.org_id and o.work_ended_at is not null)
                       then 'done' else 'cancelled' end,
         done_at = v_now, cancelled_at = null
   where n.status = 'pending' and n.class = 'saved_logins'
     and not exists (select 1 from public.vault_items v where v.org_id = n.org_id);
  update public.retention_notices n set cancelled_at = v_now
   where n.class = 'saved_logins' and n.status = 'cancelled' and n.cancelled_at is null;

  -- New warnings, 30 days ahead. Records and referrer records have nobody
  -- left to tell: counted as sent at once (the superadmins get the monthly
  -- list), and still never deleted before 30 days have run.
  insert into public.retention_notices (org_id, org_name, class, due_at, noticed_at, delete_after, sent_at)
  select d.org_id, d.org_name, d.class, d.due_at, v_now,
         greatest(d.due_at, v_now + interval '30 days'),
         case when d.class in ('records', 'referrer_records') then v_now end
    from private.retention_org_due() d
   where d.due_at <= v_now + interval '30 days'
     and not private.retention_is_held(d.org_id, d.class)
  on conflict do nothing;

  return query
    select n.id, n.org_id, n.org_name, n.class, n.due_at, n.delete_after,
           case when n.status = 'done' then 'users'
                when n.sent_at is null then 'notice'
                else 'delete' end,
           n.pending_user_ids
      from public.retention_notices n
     where (n.status = 'pending' and n.class <> 'saved_logins'
            and (n.sent_at is null or private.retention_block_reason(n.org_id, n.class, v_now) is null))
        or (n.status = 'pending' and n.class = 'saved_logins' and n.sent_at is null)
        or (n.status = 'done' and cardinality(n.pending_user_ids) > 0)
     order by n.delete_after;
end;
$$;

-- The monthly list for superadmins: records and referrer records coming up
-- in the next 31 days.
create or replace function public.retention_upcoming_records(p_as_of timestamptz default now())
returns table (org_id uuid, org_name text, class text, due_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select d.org_id, d.org_name, d.class, d.due_at from private.retention_org_due() d
   where d.class in ('records', 'referrer_records')
     and d.due_at <= least(coalesce(p_as_of, now()), now()) + interval '31 days'
     and not private.retention_is_held(d.org_id, d.class)
   order by d.due_at
$$;

-- ---------------------------------------------------------------------
-- 5. Deleting one referrer's records
-- ---------------------------------------------------------------------

-- Called by public.retention_delete (below) once every check passed and
-- app.retention_delete is on. Deletes in dependency order and returns
-- {"done": bool, "counts": {...}, "user_ids": [...], "org_id": ...}.
-- Clicks go in batches (done=false while more is left).
create function private.retention_delete_referrer(p_referrer uuid, p_counts jsonb, p_batch integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref    public.referrers%rowtype;
  v_counts jsonb := p_counts;
  v_n      integer;
  v_users  uuid[] := '{}';
  v_org_gone boolean := false;
begin
  select * into v_ref from public.referrers where id = p_referrer;
  if not found then
    -- Already gone (a run that stopped halfway): nothing left to do.
    return jsonb_build_object('done', true, 'counts', v_counts, 'user_ids', '[]'::jsonb);
  end if;

  -- Clicks first, in batches: the only table here that can be large.
  delete from public.referral_clicks
   where id in (select id from public.referral_clicks where referrer_id = p_referrer limit p_batch);
  get diagnostics v_n = row_count;
  v_counts := jsonb_set(v_counts, '{referral_clicks}', to_jsonb(coalesce((v_counts ->> 'referral_clicks')::int, 0) + v_n));
  if v_n = p_batch then
    return jsonb_build_object('done', false, 'counts', v_counts);
  end if;

  -- The partner's own account goes afterwards (through Supabase Auth),
  -- when it is no company's member, not staff and no other referrer.
  if v_ref.type = 'partner' and v_ref.user_id is not null
     and not exists (select 1 from public.org_members m where m.user_id = v_ref.user_id)
     and not exists (select 1 from public.staff_members s where s.user_id = v_ref.user_id)
     and not exists (select 1 from public.referrers x where x.user_id = v_ref.user_id and x.id <> p_referrer) then
    v_users := array[v_ref.user_id];
  end if;

  -- Money first: rewards point at payouts, payouts at nothing of ours.
  delete from public.reward_earnings where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('reward_earnings', v_n);
  delete from public.payouts where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('payouts', v_n);
  -- W-9s, and their sealed tax IDs with them (counted on their own).
  delete from private.referrer_tax_ids where form_id in
    (select id from public.referrer_tax_forms where referrer_id = p_referrer);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referrer_tax_ids', v_n);
  delete from public.referrer_tax_forms where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referrer_tax_forms', v_n);
  -- Referrals, then the leads registered by hand, then the approved
  -- application that made the partner.
  delete from public.referrals where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referrals', v_n);
  delete from public.referral_claims where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referral_claims', v_n);
  delete from public.partner_applications where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('partner_applications', v_n);
  delete from public.referral_codes where referrer_id = p_referrer;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referral_codes', v_n);
  -- The referrer's own custom reward rule (its rates go with it).
  delete from public.reward_rules where referrer_id = p_referrer and scope = 'referrer';
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('reward_rules', v_n);
  delete from public.retention_holds where referrer_id = p_referrer;   -- none: a held referrer never gets here
  delete from public.referrers where id = p_referrer;
  v_counts := v_counts || jsonb_build_object('referrers', 1);

  -- A client company kept only for its referrer's records (its own records
  -- or project data already went) goes now too.
  if v_ref.org_id is not null
     and exists (select 1 from public.organizations o where o.id = v_ref.org_id and o.status <> 'client')
     and not private.retention_has_records(v_ref.org_id)
     and exists (select 1 from public.retention_notices n where n.org_id = v_ref.org_id and n.status = 'done'
                  and n.class in ('records', 'project_data', 'lead_data')) then
    delete from public.organizations where id = v_ref.org_id;
    v_org_gone := true;
  end if;

  v_counts := v_counts || jsonb_build_object('organization', case when v_org_gone then 1 else 0 end,
                                             'users', cardinality(v_users));
  return jsonb_build_object('done', true, 'counts', v_counts, 'user_ids', to_jsonb(v_users), 'org_id', v_ref.org_id);
end;
$$;
revoke all on function private.retention_delete_referrer(uuid, jsonb, integer) from public, anon, authenticated, service_role;

-- Step 4 of the daily job, now with the referrer class. Same as
-- 20261213104000, except:
--   * referrer_records go to private.retention_delete_referrer;
--   * records keep the company row while a referrer row still points at
--     it: the referrer's own records count from its last earning and go
--     with the referrer_records class, which then removes the company.
create or replace function public.retention_delete(p_org uuid, p_class text, p_as_of timestamptz default now(),
                                                   p_batch integer default 1000)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_now    timestamptz := least(coalesce(p_as_of, now()), now());
  v_batch  integer := greatest(1, least(coalesce(p_batch, 1000), 10000));
  v_reason text;
  v_notice public.retention_notices%rowtype;
  v_counts jsonb;
  v_n      integer;
  v_users  uuid[];
  v_org_gone boolean := false;
  v_res    jsonb;
begin
  -- One deletion of one company (or referrer) at a time.
  select * into v_notice from public.retention_notices n
   where n.org_id = p_org and n.class = p_class and n.status = 'pending'
   for update;
  v_reason := private.retention_block_reason(p_org, p_class, v_now);
  if v_reason is not null then
    return jsonb_build_object('deleted', false, 'reason', v_reason);
  end if;
  v_counts := v_notice.counts;

  -- This transaction only: lets the never-edited tables' rows go and
  -- leaves out the per-row audit entries.
  perform set_config('app.retention_delete', 'on', true);

  -- A referrer's records.
  if p_class = 'referrer_records' then
    v_res := private.retention_delete_referrer(p_org, v_counts, v_batch);
    v_counts := v_res -> 'counts';
    if not (v_res ->> 'done')::boolean then
      update public.retention_notices set counts = v_counts where id = v_notice.id;
      return jsonb_build_object('deleted', true, 'done', false, 'counts', v_counts);
    end if;
    v_users := array(select jsonb_array_elements_text(v_res -> 'user_ids')::uuid);
    update public.retention_notices
       set status = 'done', done_at = v_now, counts = v_counts, pending_user_ids = v_users
     where id = v_notice.id;
    perform private.write_audit('retention.delete', nullif(v_res ->> 'org_id', '')::uuid, 'retention_notices', v_notice.id::text,
      'Scheduled deletion: ' || p_class, jsonb_build_object('class', p_class, 'counts', v_counts));
    return jsonb_build_object('deleted', true, 'done', true, 'counts', v_counts, 'user_ids', to_jsonb(v_users));
  end if;

  -- Big tables first, in batches.
  delete from public.automation_runs
   where id in (select id from public.automation_runs where org_id = p_org limit v_batch);
  get diagnostics v_n = row_count;
  v_counts := jsonb_set(v_counts, '{automation_runs}', to_jsonb(coalesce((v_counts ->> 'automation_runs')::int, 0) + v_n));
  if v_n = v_batch then
    update public.retention_notices set counts = v_counts where id = v_notice.id;
    return jsonb_build_object('deleted', true, 'done', false, 'counts', v_counts);
  end if;
  delete from public.messages
   where id in (select id from public.messages where org_id = p_org limit v_batch);
  get diagnostics v_n = row_count;
  v_counts := jsonb_set(v_counts, '{messages}', to_jsonb(coalesce((v_counts ->> 'messages')::int, 0) + v_n));
  if v_n = v_batch then
    update public.retention_notices set counts = v_counts where id = v_notice.id;
    return jsonb_build_object('deleted', true, 'done', false, 'counts', v_counts);
  end if;

  -- The accounts that go with the company, worked out before its people
  -- are removed.
  v_users := private.retention_users_to_delete(p_org);

  if p_class = 'records' then
    -- Agreements first (their own links refuse removal otherwise), then
    -- the money rows. The company row goes last, with everything left.
    delete from public.signature_events where contract_id in (select id from public.contracts where org_id = p_org);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('signature_events', v_n);
    delete from public.signatures where contract_id in (select id from public.contracts where org_id = p_org);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('signatures', v_n);
    delete from public.contracts where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('contracts', v_n);
    delete from public.reward_earnings where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('reward_earnings', v_n);
    delete from public.payments where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('payments', v_n);
    delete from public.invoices where org_id = p_org;   -- invoice_items go with them
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('invoices', v_n);
    delete from public.credits where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('credits', v_n);
    delete from public.subscriptions where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('subscriptions', v_n);
    delete from public.quotes where org_id = p_org;     -- quote_items go with them
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('quotes', v_n);
    delete from public.files where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('files', v_n);
    -- The company row, unless the company is a referrer whose own records
    -- are not due yet (the referrer_records class removes it later).
    if not exists (select 1 from public.referrers r where r.org_id = p_org) then
      delete from public.organizations where id = p_org;
      v_org_gone := true;
    end if;
  else
    -- Project data, in dependency order. Approvals before files (a version
    -- may point at a file); signed agreements' PDFs stay with the records.
    delete from public.approval_items where org_id = p_org;   -- versions, comments, decisions go too
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('approval_items', v_n);
    delete from public.ai_handoffs where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('ai_handoffs', v_n);
    delete from public.threads where org_id = p_org;          -- thread_reads go too
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('threads', v_n);
    delete from public.automations where org_id = p_org;      -- their keys go too
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('automations', v_n);
    delete from public.value_reports where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('value_reports', v_n);
    delete from public.new_work_requests where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('new_work_requests', v_n);
    delete from public.projects where org_id = p_org;         -- milestones and updates go too
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('projects', v_n);
    delete from public.files f where f.org_id = p_org
       and not exists (select 1 from public.contracts c where c.signed_pdf_file_id = f.id);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('files', v_n);
    delete from public.bookings where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('bookings', v_n);
    delete from public.lead_brief_notes where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('lead_brief_notes', v_n);
    delete from public.lead_briefs where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('lead_briefs', v_n);
    delete from public.live_plans where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('live_plans', v_n);
    delete from public.intake_sessions where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('intake_sessions', v_n);
    delete from public.deals where org_id = p_org;            -- crm_activities go too
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('deals', v_n);
    delete from public.calculator_results where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('calculator_results', v_n);
    delete from public.invitations where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('invitations', v_n);
    delete from public.payment_methods where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('payment_methods', v_n);
    delete from public.notifications where org_id = p_org;    -- their deliveries go too
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('notifications', v_n);
    delete from public.data_exports where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('data_exports', v_n);
    delete from public.org_assignments where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('org_assignments', v_n);
    delete from public.org_members where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('org_members', v_n);
    -- A company with no records goes with its project data (and a
    -- referral for a lead that never bought goes with the lead).
    if not private.retention_has_records(p_org) then
      delete from public.organizations where id = p_org;
      v_org_gone := true;
    end if;
  end if;

  v_counts := v_counts || jsonb_build_object('organization', case when v_org_gone then 1 else 0 end,
                                             'users', coalesce(cardinality(v_users), 0));
  update public.retention_notices
     set status = 'done', done_at = v_now, counts = v_counts, pending_user_ids = coalesce(v_users, '{}')
   where id = v_notice.id;
  perform private.write_audit('retention.delete', p_org, 'retention_notices', v_notice.id::text,
    'Scheduled deletion: ' || p_class, jsonb_build_object('class', p_class, 'counts', v_counts));
  return jsonb_build_object('deleted', true, 'done', true, 'counts', v_counts, 'user_ids', to_jsonb(coalesce(v_users, '{}')));
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Holding a referrer (retention.manage, fresh two-factor, audited)
-- ---------------------------------------------------------------------

-- Put a referrer (a partner, or a client company's referral program) on
-- hold, with a reason. Its open warning is cancelled; when the hold is
-- lifted, anything overdue gets a fresh 30-day warning.
create function public.retention_set_referrer_hold(p_referrer uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason text := trim(coalesce(p_reason, ''));
begin
  perform private.retention_gate();
  if length(v_reason) not between 5 and 500 then
    raise exception 'A reason of 5 to 500 characters is needed' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.referrers where id = p_referrer) then
    raise exception 'No such referrer' using errcode = 'no_data_found';
  end if;
  insert into public.retention_holds (referrer_id, reason, set_by) values (p_referrer, v_reason, (select auth.uid()))
  on conflict (referrer_id) do update set reason = excluded.reason, set_by = excluded.set_by, set_at = now();
  update public.retention_notices set status = 'cancelled', cancelled_at = now()
   where org_id = p_referrer and class = 'referrer_records' and status = 'pending';
  perform private.write_audit('retention.hold', null, 'retention_holds', p_referrer::text,
    'Put a referrer on hold: nothing of theirs is deleted', jsonb_build_object('reason', v_reason));
end;
$$;

create function public.retention_lift_referrer_hold(p_referrer uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.retention_gate();
  delete from public.retention_holds where referrer_id = p_referrer;
  if not found then
    raise exception 'This referrer is not on hold' using errcode = 'no_data_found';
  end if;
  perform private.write_audit('retention.hold_lifted', null, 'retention_holds', p_referrer::text,
    'Lifted a hold: overdue data gets a fresh 30-day warning', '{}'::jsonb);
end;
$$;

revoke all on function public.retention_set_referrer_hold(uuid, text), public.retention_lift_referrer_hold(uuid)
  from public, anon;
grant execute on function public.retention_set_referrer_hold(uuid, text), public.retention_lift_referrer_hold(uuid)
  to authenticated;

-- ---------------------------------------------------------------------
-- 7. Rows that belong to no company: declined partner applications
-- ---------------------------------------------------------------------
-- Same as 20261213104000, plus one housekeeping step: a DECLINED partner
-- application is deleted 2 years (partner_applications period) after it
-- was reviewed. An approved application stays with the partner's records
-- (it goes with the referrer_records class); one still in review is open
-- work and is never removed by the clock.
create or replace function public.retention_purge(p_as_of timestamptz default now(), p_batch integer default 1000) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_now    timestamptz := least(coalesce(p_as_of, now()), now());
  v_batch  integer := greatest(1, least(coalesce(p_batch, 1000), 10000));
  v_counts jsonb := '{}'::jsonb;
  v_more   boolean := false;
  v_n      integer;
  v_cut    timestamptz;
begin
  if private.retention_paused() then
    return jsonb_build_object('deleted', false, 'reason', 'paused');
  end if;
  perform set_config('app.retention_delete', 'on', true);

  -- Audit trail: each row 7 years (the audit log's own guard also
  -- refuses anything younger than 7 years, whatever the setting says).
  v_cut := v_now - private.retention_period('audit_trail');
  delete from public.audit_log where id in (select id from public.audit_log where at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('audit_log', v_n); v_more := v_more or v_n = v_batch;
  delete from public.vault_access_log where id in (select id from public.vault_access_log where at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('vault_access_log', v_n); v_more := v_more or v_n = v_batch;
  delete from public.impersonation_sessions where id in
    (select id from public.impersonation_sessions where started_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('impersonation_sessions', v_n); v_more := v_more or v_n = v_batch;
  delete from public.ai_cap_events where id in (select id from public.ai_cap_events where at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('ai_cap_events', v_n); v_more := v_more or v_n = v_batch;

  -- Text-message consent: every row for a phone number whose latest event
  -- is an opt-out older than the period.
  v_cut := v_now - private.retention_period('sms_consents');
  delete from public.sms_consents c
   where c.phone in (select l.phone from (
           select distinct on (s.phone) s.phone, s.event, s.created_at
             from public.sms_consents s order by s.phone, s.created_at desc) l
          where l.event = 'opt_out' and l.created_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sms_consents', v_n);

  -- Anonymous site chats: no confirmed email, no account, no company.
  v_cut := v_now - private.retention_period('anonymous_chats');
  delete from public.live_plans where id in (
    select p.id from public.live_plans p
     where p.user_id is null and p.org_id is null and p.updated_at < v_cut
       and (p.intake_session_id is null or exists (
             select 1 from public.intake_sessions s where s.id = p.intake_session_id and s.email_confirmed_at is null))
     limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('live_plans', v_n); v_more := v_more or v_n = v_batch;
  delete from public.intake_sessions where id in (
    select s.id from public.intake_sessions s
     where s.email_confirmed_at is null and s.user_id is null and s.org_id is null and s.last_activity_at < v_cut
     limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('intake_sessions', v_n); v_more := v_more or v_n = v_batch;

  -- Housekeeping.
  v_cut := v_now - private.retention_period('stripe_events');
  delete from private.stripe_events where id in (select id from private.stripe_events where received_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('stripe_events', v_n); v_more := v_more or v_n = v_batch;
  v_cut := v_now - private.retention_period('clicks');
  delete from public.referral_clicks where id in (select id from public.referral_clicks where created_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referral_clicks', v_n); v_more := v_more or v_n = v_batch;
  delete from public.toolkit_clicks where id in (select id from public.toolkit_clicks where clicked_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('toolkit_clicks', v_n); v_more := v_more or v_n = v_batch;
  -- Declined partner applications (counted from the review).
  v_cut := v_now - private.retention_period('partner_applications');
  delete from public.partner_applications where id in (
    select a.id from public.partner_applications a
     where a.status = 'declined' and coalesce(a.reviewed_at, a.created_at) < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('partner_applications', v_n); v_more := v_more or v_n = v_batch;

  -- Only the tables that lost rows, for a short audit entry.
  v_counts := coalesce((select jsonb_object_agg(key, value) from jsonb_each(v_counts) where value <> '0'::jsonb), '{}'::jsonb);
  if v_counts <> '{}'::jsonb then
    perform private.write_audit('retention.purge', null, null, null,
      'Scheduled deletion: rows past their period', jsonb_build_object('counts', v_counts));
  end if;
  return jsonb_build_object('deleted', true, 'counts', v_counts, 'more', v_more);
end;
$$;
