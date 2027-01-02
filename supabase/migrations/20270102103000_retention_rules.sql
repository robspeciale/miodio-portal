-- =====================================================================
-- Keeping rules from the final answers of 2027-01-02:
--
--   1. Records: kept 7 years after the LATER of the end of the client's
--      work and the day MioDio filed its tax return for the year of the
--      client's last payment. No filing date entered = never deleted.
--   2. Legal hold: every deletion job now leaves a held client's (or a held
--      referrer's) rows alone, the yearly clean-up of logs included.
--   3. Saved logins: each login has its own end date, 30 days after the
--      later of its work ending and any care plan ending. A client with no
--      project: 30 days after their last activity. Always after a warning.
--      Archiving a client by hand does not start any clock while a care
--      plan is active.
--   4. Newsletter: the proof of consent is kept 5 years after someone leaves
--      the list. Text-message consent: 5 years after the opt-out.
--
-- Nothing is deleted by this file, and no clock moves earlier because of a
-- missing date: where a date is not known, the data stays.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Dates the rules need
-- ---------------------------------------------------------------------

-- The day a project was finished. Empty while it is not done. Set by the
-- database, so nobody can type a day of their own.
alter table public.projects add column done_at timestamptz;
-- Projects finished before this file: the last change the audit log knows
-- of, or today. Never earlier than the truth, so nothing goes too soon.
update public.projects p
   set done_at = coalesce((select max(a.at) from public.audit_log a
                            where a.target_table = 'projects' and a.target_id = p.id::text), now())
 where p.status = 'done';
create function private.projects_done_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status <> 'done' then
    new.done_at := null;
  elsif tg_op = 'UPDATE' and old.status = 'done' and current_user = 'authenticated' then
    new.done_at := old.done_at;                     -- already done: the day stands
  elsif current_user = 'authenticated' then
    new.done_at := now();
  else
    new.done_at := coalesce(new.done_at, now());    -- the database's own functions
  end if;
  return new;
end;
$$;
revoke all on function private.projects_done_at() from public, anon, authenticated, service_role;
create trigger projects_done_at before insert or update on public.projects
  for each row execute function private.projects_done_at();

-- The day a care plan ended. Empty while it runs.
alter table public.subscriptions add column ended_at timestamptz;
update public.subscriptions set ended_at = updated_at where status in ('canceled', 'incomplete_expired');
create function private.subscriptions_ended_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.ended_at := case when new.status in ('canceled', 'incomplete_expired') then coalesce(new.ended_at, now()) end;
  return new;
end;
$$;
revoke all on function private.subscriptions_ended_at() from public, anon, authenticated, service_role;
create trigger subscriptions_ended_at before insert or update on public.subscriptions
  for each row execute function private.subscriptions_ended_at();

-- The project a saved login is for. Empty = for all of the company's work.
alter table public.vault_items add column project_id uuid,
  add constraint vault_items_project_fkey foreign key (project_id, org_id)
    references public.projects (id, org_id) on delete set null (project_id);
create index vault_items_project_idx on public.vault_items (project_id) where project_id is not null;

-- When MioDio filed its tax return for a year. One row per year, entered by
-- a superadmin. No row = not filed yet (or nobody entered it).
create table public.tax_filings (
  tax_year integer primary key check (tax_year between 2000 and 2200),
  filed_on date not null,
  set_by   uuid references auth.users (id) on delete set null,
  set_at   timestamptz not null default now(),
  -- A return is filed after its year is over: catches a mistyped year.
  check (filed_on > make_date(tax_year, 12, 31))
);
create index tax_filings_set_by_idx on public.tax_filings (set_by);

-- ---------------------------------------------------------------------
-- 2. Newsletter: the proof of consent, in its own table
-- ---------------------------------------------------------------------

-- The exact words next to each newsletter checkbox, by version. A new
-- wording is a new row in a new migration; a row is never changed.
create table private.newsletter_wordings (
  version text primary key check (version ~ '^[A-Za-z0-9._-]{1,50}$'),
  wording text not null check (length(wording) between 1 and 1000)
);
alter table private.newsletter_wordings enable row level security;
revoke all on private.newsletter_wordings from public, anon, authenticated, service_role;
insert into private.newsletter_wordings (version, wording) values
  ('2027-01-v1', 'Send me MioDio''s newsletter and marketing emails. I can unsubscribe at any time.');

-- One row per time someone joined the list. public.subscribers stays the
-- list itself (and, cut down, the do-not-email list, kept for good).
create table public.subscriber_consents (
  id              uuid primary key default gen_random_uuid(),
  email           text not null check (length(email) <= 320),
  source          text not null,                 -- the form or page
  consent_version text not null,
  wording         text,                          -- the exact checkbox words
  prechecked      boolean,                       -- was the box already ticked?
  country         text,
  ip              inet,
  consented_at    timestamptz not null,
  -- The click in the confirmation email. Empty until those emails exist.
  confirmed_at    timestamptz,
  ended_at        timestamptz,                   -- left the list
  ended_reason    text check (ended_reason in ('unsubscribed', 'bounced', 'complained', 'deleted')),
  check ((ended_at is null) = (ended_reason is null))
);
create index subscriber_consents_email_idx on public.subscriber_consents (email);
create index subscriber_consents_ended_idx on public.subscriber_consents (ended_at) where ended_at is not null;

-- Keep the address, the IP and the login's name out of the audit log.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('subscriber_consents', 'email'), ('subscriber_consents', 'ip'), ('subscriber_consents', 'country'),
  ('retention_notices', 'item_name');

-- Everyone on the list today keeps the proof they have.
insert into public.subscriber_consents (email, source, consent_version, wording, prechecked, country, ip, consented_at)
select s.email, s.source, s.consent_version, w.wording, s.consent_prechecked, s.consent_country, s.consent_ip, s.consented_at
  from public.subscribers s left join private.newsletter_wordings w on w.version = s.consent_version
 where s.status = 'subscribed';

-- Joining writes a proof, leaving closes it. Runs after the trigger that
-- cuts the list's own row down, and never depends on what that one wiped.
create function private.subscribers_keep_proof() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' and old.status = 'subscribed' and (tg_op = 'DELETE' or new.status <> 'subscribed') then
    update public.subscriber_consents
       set ended_at = case when tg_op = 'DELETE' then now() else coalesce(new.unsubscribed_at, now()) end,
           ended_reason = case when tg_op = 'DELETE' then 'deleted' else new.status end
     where email = old.email and ended_at is null;
  end if;
  if tg_op <> 'DELETE' and new.status = 'subscribed' and (tg_op = 'INSERT' or old.status <> 'subscribed') then
    insert into public.subscriber_consents (email, source, consent_version, wording, prechecked, country, ip, consented_at)
    values (new.email, new.source, new.consent_version,
            (select w.wording from private.newsletter_wordings w where w.version = new.consent_version),
            new.consent_prechecked, new.consent_country, new.consent_ip, new.consented_at);
  end if;
  return null;
end;
$$;
revoke all on function private.subscribers_keep_proof() from public, anon, authenticated, service_role;
create trigger subscribers_keep_proof after insert or update or delete on public.subscribers
  for each row execute function private.subscribers_keep_proof();

-- Same as 20261212107000, plus: a wording this database does not know is
-- refused, because the proof must hold the exact words.
create or replace function public.capture_subscribe(
  p_email text, p_source text, p_consent_version text, p_ip inet,
  p_prechecked boolean default null, p_country text default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
begin
  if not private.capture_email_ok(p_email) then
    raise exception 'Bad email' using errcode = 'invalid_parameter_value';
  end if;
  if p_consent_version is null
     or not exists (select 1 from private.newsletter_wordings w where w.version = p_consent_version) then
    raise exception 'Bad consent version' using errcode = 'invalid_parameter_value';
  end if;
  if p_country is not null and p_country !~ '^[A-Z]{2}$' then
    raise exception 'Bad country' using errcode = 'invalid_parameter_value';
  end if;

  select status into v_status from public.subscribers where email = p_email for update;
  if not found then
    -- "on conflict do nothing": two signups at the same moment cannot fail.
    insert into public.subscribers (email, source, status, consent_version, consented_at, consent_ip,
                                    consent_prechecked, consent_country)
    values (p_email, p_source, 'subscribed', p_consent_version, now(), p_ip, p_prechecked, p_country)
    on conflict (email) do nothing;
  elsif v_status = 'unsubscribed' then
    -- Someone who left and signs up again gives a fresh consent record.
    -- Bounced and complained addresses stay off the list (a form must not
    -- undo them).
    update public.subscribers
       set status = 'subscribed', source = p_source, consent_version = p_consent_version,
           consented_at = now(), consent_ip = p_ip, consent_prechecked = p_prechecked,
           consent_country = p_country, unsubscribed_at = null
     where email = p_email;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Who may read the new tables (writing goes through functions only)
-- ---------------------------------------------------------------------
revoke all on public.tax_filings, public.subscriber_consents from public, anon, authenticated, service_role;
grant select on public.tax_filings, public.subscriber_consents to authenticated;
alter table public.tax_filings enable row level security;
alter table public.subscriber_consents enable row level security;
create policy "tax filings: read" on public.tax_filings for select to authenticated
  using ((select private.has_permission('retention.manage', null)));
create policy "subscriber consents: read" on public.subscriber_consents for select to authenticated
  using ((select private.has_permission('content.manage', null)));
do $$
declare t text;
begin
  foreach t in array array['tax_filings', 'subscriber_consents'] loop
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
    execute format('create policy "%1$s: read-only while viewing as (insert)" on public.%1$I
      as restrictive for insert to authenticated with check ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (update)" on public.%1$I
      as restrictive for update to authenticated using ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (delete)" on public.%1$I
      as restrictive for delete to authenticated using ((select private.viewing_org()) is null)', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 4. Periods: 5 years = 1827 days
-- ---------------------------------------------------------------------
create or replace function private.retention_classes() returns text[]
language sql immutable set search_path = ''
as $$ select array['project_data', 'lead_data', 'records', 'saved_logins', 'audit_trail', 'sms_consents',
                   'newsletter_consents', 'anonymous_chats', 'contact_chats', 'stripe_events', 'clicks', 'exports',
                   'referrer_records', 'referrer_inactive', 'partner_applications'] $$;
insert into public.retention_settings (class, days, effective_from) values
  ('newsletter_consents', 1827, '2026-01-01'), ('sms_consents', 1827, now());

-- ---------------------------------------------------------------------
-- 5. When things are due
-- ---------------------------------------------------------------------

-- Is a care plan running?
create function private.has_active_plan(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.subscriptions s where s.org_id = p_org
                  and s.status in ('trialing', 'active', 'past_due', 'unpaid', 'paused'))
$$;

-- When a company's work ended: the archive day or the end of its last care
-- plan, whichever is later. Empty while a care plan is active.
create function private.retention_work_end(p_org uuid) returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select greatest(o.work_ended_at, (select max(s.ended_at) from public.subscriptions s where s.org_id = o.id))
    from public.organizations o
   where o.id = p_org and o.work_ended_at is not null and not private.has_active_plan(o.id)
$$;

-- The day of a company's last payment, and the tax year it belongs to
-- (Eastern time). Any movement of money counts, refunds included, because
-- each one is on that year's return. No payment: the year the work ended.
create function private.retention_last_payment(p_org uuid) returns timestamptz
language sql stable security definer set search_path = ''
as $$ select max(p.created_at) from public.payments p where p.org_id = p_org and p.status <> 'failed' $$;
create function private.retention_tax_year(p_org uuid) returns integer
language sql stable security definer set search_path = ''
as $$
  select extract(year from coalesce(private.retention_last_payment(p_org), private.retention_work_end(p_org))
                           at time zone 'America/New_York')::integer
$$;

-- When each company's data in each class is due. Same as 20261213107000,
-- except: the end of work waits for the care plan, records also wait for the
-- tax filing date (no date entered = no row here = never deleted), and saved
-- logins have their own function below.
create or replace function private.retention_org_due() returns table (org_id uuid, org_name text, class text, due_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.name, 'project_data', w.ended + private.retention_period('project_data')
    from public.organizations o
    cross join lateral (select private.retention_work_end(o.id) as ended) w
   where o.status = 'past' and w.ended is not null
     and not private.retention_done_since(o.id, 'project_data', w.ended)
  union all
  select o.id, o.name, 'lead_data', o.last_activity_at + private.retention_period('lead_data')
    from public.organizations o
   where o.status = 'lead'
     and not private.retention_done_since(o.id, 'lead_data', o.last_activity_at)
  union all
  select o.id, o.name, 'records',
         greatest(w.ended, f.filed_on::timestamp at time zone 'America/New_York') + private.retention_period('records')
    from public.organizations o
    cross join lateral (select private.retention_work_end(o.id) as ended) w
    join public.tax_filings f on f.tax_year = private.retention_tax_year(o.id)
   where o.status in ('past', 'lead') and w.ended is not null
     and private.retention_has_records(o.id)
     and not private.retention_done_since(o.id, 'records', w.ended)
  union all
  select d.referrer_id, d.name, 'referrer_records', d.due_at
    from private.retention_referrer_due() d
$$;

-- When each saved login is due. No row = nothing has ended yet.
--   * its work: the login's own project, or every project of the company
--     when it names none. An open project of an archived client ended on the
--     archive day;
--   * no project at all: the client's last activity (or the day the login
--     was last saved, when that is later);
--   * a care plan that ended later moves the day; an active one stops it.
-- early: an early deletion the client asked for. It covers the logins that
-- were there when it was set, and its own warning is enough.
create function private.retention_login_due()
returns table (item_id uuid, org_id uuid, org_name text, system_name text, due_at timestamptz, early boolean)
language sql stable security definer set search_path = ''
as $$
  select v.id, o.id, o.name, v.system_name,
         coalesce(e.delete_after, greatest(w.ended, pl.ended) + private.retention_period('saved_logins')),
         e.delete_after is not null
    from public.vault_items v
    join public.organizations o on o.id = v.org_id
    cross join lateral (
      select case when count(*) = 0 then greatest(o.last_activity_at, v.last_replaced_at)
                  when o.status = 'past' and o.work_ended_at is not null then max(coalesce(p.done_at, o.work_ended_at))
                  when bool_or(p.done_at is null) then null
                  else max(p.done_at) end as ended
        from public.projects p
       where p.org_id = o.id and (v.project_id is null or p.id = v.project_id)) w
    cross join lateral (select max(s.ended_at) as ended from public.subscriptions s where s.org_id = o.id) pl
    left join lateral (
      select min(n.delete_after) as delete_after from public.retention_notices n
       where n.org_id = o.id and n.early and n.status in ('pending', 'done') and n.sent_at is not null
         and n.noticed_at >= v.last_replaced_at and o.status <> 'client') e on true
   where e.delete_after is not null or (w.ended is not null and not private.has_active_plan(o.id))
$$;

-- People who belong to a client on hold, and partners on hold themselves
-- (their own rows are held too).
create function private.retention_held_users() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.user_id from public.org_members m join public.retention_holds h on h.org_id = m.org_id
   where m.user_id is not null
  union
  select r.user_id from public.referrers r join public.retention_holds h on h.referrer_id = r.id
   where r.user_id is not null
$$;
revoke all on function private.has_active_plan(uuid), private.retention_work_end(uuid), private.retention_last_payment(uuid),
  private.retention_tax_year(uuid), private.retention_login_due(), private.retention_held_users()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. The daily job
-- ---------------------------------------------------------------------

-- A login's warning names its login: one warning per login.
alter table public.retention_notices
  add column item_id uuid,
  add column item_name text check (length(item_name) <= 120);
drop index public.retention_notices_one_pending;
create unique index retention_notices_one_pending on public.retention_notices
  (org_id, class, item_id) nulls not distinct where status = 'pending';
-- Warnings written under the old rule (one per company) start again.
update public.retention_notices set status = 'cancelled', cancelled_at = now()
 where class = 'saved_logins' and status = 'pending';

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
  -- The same for each saved login (also when the login is gone).
  update public.retention_notices n
     set status = 'cancelled', cancelled_at = v_now
   where n.status = 'pending' and n.class = 'saved_logins'
     and (private.retention_is_held(n.org_id, n.class)
          or not exists (select 1 from private.retention_login_due() d
                          where d.item_id = n.item_id and d.due_at <= v_now + interval '30 days'));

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
  insert into public.retention_notices (org_id, org_name, class, item_id, item_name, due_at, noticed_at, delete_after)
  select d.org_id, d.org_name, 'saved_logins', d.item_id, d.system_name, d.due_at, v_now,
         greatest(d.due_at, v_now + interval '30 days')
    from private.retention_login_due() d
   where d.due_at <= v_now + interval '30 days' and not d.early
     and not private.retention_is_held(d.org_id, 'saved_logins')
  on conflict do nothing;

  -- A warning that has not gone out yet (an email that failed, say) starts
  -- its 30 days again today, so a late warning never shortens them. An early
  -- deletion keeps the day the client asked for.
  update public.retention_notices n
     set delete_after = v_now + interval '30 days'
   where n.status = 'pending' and n.sent_at is null and not n.early
     and n.delete_after < v_now + interval '30 days';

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

-- Deletes the saved logins whose day has come. Every one of these must hold,
-- worked out again now: the login is still due, its warning was sent and has
-- run its full time, the client is not on hold, deletion is not paused.
create or replace function public.vault_purge_expired() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_org   record;
  v_total int := 0;
begin
  if private.retention_paused() then
    return 0;
  end if;
  for v_org in
    select d.org_id, array_agg(d.item_id) as items
      from private.retention_login_due() d
     where d.due_at <= now()
       and not private.retention_is_held(d.org_id, 'saved_logins')
       and (d.early or exists (
             select 1 from public.retention_notices n
              where n.item_id = d.item_id and n.class = 'saved_logins' and n.status = 'pending'
                and n.sent_at is not null and n.delete_after <= now()))
     group by d.org_id
  loop
    insert into public.vault_access_log (org_id, item_id, system_name, action)
    select i.org_id, i.id, i.system_name, 'expired' from public.vault_items i where i.id = any (v_org.items);
    delete from public.vault_items where id = any (v_org.items);   -- sealed rows go too
    update public.retention_notices set status = 'done', done_at = now(), counts = jsonb_build_object('vault_items', 1)
     where item_id = any (v_org.items) and class = 'saved_logins' and status = 'pending';
    perform private.write_audit('vault.expired', v_org.org_id, 'vault_items', null,
      'Saved logins deleted: their work and any care plan ended', jsonb_build_object('deleted', cardinality(v_org.items),
        'class', 'saved_logins', 'days', extract(day from private.retention_period('saved_logins'))));
    v_total := v_total + cardinality(v_org.items);
  end loop;
  return v_total;
end;
$$;

-- Early deletion at a client's request. Same as before, except that it no
-- longer moves the day the work ended: the 7 years of the records count from
-- the true day. The saved logins follow through retention_login_due().
create or replace function public.retention_request_early(p_org uuid, p_on date) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_org   public.organizations%rowtype;
  v_class text;
  v_id    uuid;
  v_at    timestamptz := p_on::timestamptz;
begin
  perform private.retention_gate();
  select * into v_org from public.organizations where id = p_org;
  if not found or v_org.status = 'client' then
    raise exception 'Only a past client or a lead can ask for early deletion' using errcode = 'check_violation';
  end if;
  if p_on is null or p_on < current_date or p_on > current_date + 30 then
    raise exception 'Pick a day within the next 30 days' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.retention_holds where org_id = p_org) then
    raise exception 'This client is on hold' using errcode = 'check_violation';
  end if;
  v_class := case when v_org.status = 'lead' then 'lead_data' else 'project_data' end;
  -- Replaces any open warning for the class with the early one.
  update public.retention_notices set status = 'cancelled', cancelled_at = now()
   where org_id = p_org and class = v_class and status = 'pending';
  insert into public.retention_notices (org_id, org_name, class, due_at, delete_after, early)
  values (p_org, v_org.name, v_class, v_at, v_at, true)
  returning id into v_id;
  perform private.write_audit('retention.early', p_org, 'retention_notices', v_id::text,
    'Early deletion requested', jsonb_build_object('class', v_class, 'on', p_on));
  return v_id;
end;
$$;

-- Old export files: a held client's stay.
create or replace function public.data_exports_to_expire(p_as_of timestamptz default now())
returns table (id uuid, storage_path text)
language sql stable security definer set search_path = ''
as $$
  select e.id, e.storage_path from public.data_exports e
   where e.status in ('ready', 'building', 'failed')
     and e.created_at < least(coalesce(p_as_of, now()), now()) - private.retention_period('exports')
     and not private.retention_is_held(e.org_id, 'exports')
$$;

-- Rows that belong to no company, and logs. Same as 20270102102000, except:
--   * rows of a client on hold (or of its people, or of a held referrer)
--     stay, whatever their age;
--   * the newsletter proofs go 5 years after the person left the list.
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
  v_chats  uuid[];
  v_held   uuid[] := array(select h.org_id from public.retention_holds h where h.org_id is not null);
  v_people uuid[] := array(select private.retention_held_users());
begin
  if private.retention_paused() then
    return jsonb_build_object('deleted', false, 'reason', 'paused');
  end if;
  perform set_config('app.retention_delete', 'on', true);

  -- Audit trail: each row 7 years (the audit log's own guard also
  -- refuses anything younger than 7 years, whatever the setting says).
  v_cut := v_now - private.retention_period('audit_trail');
  delete from public.audit_log where id in (select id from public.audit_log
    where at < v_cut and (org_id is null or org_id <> all (v_held)) limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('audit_log', v_n); v_more := v_more or v_n = v_batch;
  delete from public.vault_access_log where id in (select id from public.vault_access_log
    where at < v_cut and org_id <> all (v_held) limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('vault_access_log', v_n); v_more := v_more or v_n = v_batch;
  delete from public.impersonation_sessions where id in (select id from public.impersonation_sessions
    where started_at < v_cut and org_id <> all (v_held) limit v_batch);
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
          where l.event = 'opt_out' and l.created_at < v_cut
            and not exists (select 1 from public.sms_consents x where x.phone = l.phone and x.user_id = any (v_people))
          limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sms_consents', v_n);

  -- Newsletter proof: 5 years after the person left the list.
  v_cut := v_now - private.retention_period('newsletter_consents');
  delete from public.subscriber_consents where id in (
    select s.id from public.subscriber_consents s
     where s.ended_at < v_cut
       and not exists (select 1 from auth.users u where u.id = any (v_people) and lower(u.email) = s.email)
     limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('subscriber_consents', v_n); v_more := v_more or v_n = v_batch;

  -- Plans that belong to no chat, no account and no company (as before).
  v_cut := v_now - private.retention_period('anonymous_chats');
  delete from public.live_plans where id in (
    select p.id from public.live_plans p
     where p.user_id is null and p.org_id is null and p.intake_session_id is null and p.updated_at < v_cut
     limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('live_plans', v_n); v_more := v_more or v_n = v_batch;

  -- Site chats past their period, and everything written about them.
  -- Only once a superadmin has switched this on (20270102102000).
  if private.chat_cleanup_on() then
    select coalesce(array_agg(id), '{}') into v_chats from (
      select e.id from private.expired_chats(v_now) e limit v_batch) c;
    delete from public.lead_brief_notes where brief_id in (
      select b.id from public.lead_briefs b where b.intake_session_id = any (v_chats));
    delete from public.lead_briefs where intake_session_id = any (v_chats);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('lead_briefs', v_n);
    delete from public.live_plans where intake_session_id = any (v_chats);
    get diagnostics v_n = row_count;
    v_counts := v_counts || jsonb_build_object('live_plans', v_n + coalesce((v_counts ->> 'live_plans')::integer, 0));
    -- The cost rows (ai_conversations) hold no words of the chat and stay.
    delete from public.intake_sessions where id = any (v_chats);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('intake_sessions', v_n); v_more := v_more or v_n = v_batch;
  end if;

  -- Housekeeping.
  v_cut := v_now - private.retention_period('stripe_events');
  delete from private.stripe_events where id in (select id from private.stripe_events where received_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('stripe_events', v_n); v_more := v_more or v_n = v_batch;
  v_cut := v_now - private.retention_period('clicks');
  delete from public.referral_clicks where id in (select c.id from public.referral_clicks c
    where c.created_at < v_cut and not private.retention_is_held(c.referrer_id, 'referrer_records') limit v_batch);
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

-- ---------------------------------------------------------------------
-- 7. What the screens call
-- ---------------------------------------------------------------------

-- Enter, correct or (with an empty day) remove the filing day of a year.
create function public.retention_set_tax_filing(p_year integer, p_filed_on date) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.retention_gate();
  if p_year is null or p_filed_on > (now() at time zone 'America/New_York')::date then
    raise exception 'Pick the day the return was filed' using errcode = 'check_violation';
  end if;
  if p_filed_on is null then
    delete from public.tax_filings where tax_year = p_year;
  else
    insert into public.tax_filings (tax_year, filed_on, set_by) values (p_year, p_filed_on, (select auth.uid()))
    on conflict (tax_year) do update set filed_on = excluded.filed_on, set_by = excluded.set_by, set_at = now();
  end if;
  perform private.write_audit('retention.tax_filing', null, 'tax_filings', p_year::text,
    case when p_filed_on is null then 'Removed the tax filing date for ' || p_year
         else 'Set the tax filing date for ' || p_year end,
    jsonb_build_object('tax_year', p_year, 'filed_on', p_filed_on));
end;
$$;

-- Each finished client with records: the dates the 7 years are counted from.
-- due_at is empty while the filing day is missing (never deleted).
create function public.retention_records_overview()
returns table (org_id uuid, org_name text, work_ended_at timestamptz, last_payment_at timestamptz,
               tax_year integer, filed_on date, due_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.name, private.retention_work_end(o.id), private.retention_last_payment(o.id), y.tax_year, f.filed_on,
         (select d.due_at from private.retention_org_due() d where d.org_id = o.id and d.class = 'records')
    from public.organizations o
    cross join lateral (select private.retention_tax_year(o.id) as tax_year) y
    left join public.tax_filings f on f.tax_year = y.tax_year
   where private.has_permission('retention.manage', null) and (select private.is_aal2()) and (select private.viewing_org()) is null
     and private.retention_work_end(o.id) is not null and private.retention_has_records(o.id)
   order by 3 limit 200
$$;

-- The day each saved login of a company goes, for the people who see the
-- logins (the same rule as the vault_items policies). Empty = no day yet.
create function public.vault_item_dates(p_org uuid) returns table (item_id uuid, delete_on timestamptz)
language sql stable security definer set search_path = ''
as $$
  select v.id, greatest(d.due_at, n.delete_after)
    from public.vault_items v
    left join private.retention_login_due() d on d.item_id = v.id and not private.retention_is_held(v.org_id, 'saved_logins')
    left join public.retention_notices n on n.item_id = v.id and n.status = 'pending' and d.item_id is not null
   where v.org_id = p_org and (select private.viewing_org()) is null
     and (p_org in (select private.my_org_ids()) or (select private.is_admin()))
     and (not (select private.is_staff()) or (select private.is_aal2()))
$$;
revoke all on function public.retention_set_tax_filing(integer, date), public.retention_records_overview(),
  public.vault_item_dates(uuid) from public, anon;
grant execute on function public.retention_set_tax_filing(integer, date), public.retention_records_overview(),
  public.vault_item_dates(uuid) to authenticated;

-- Saving a login now says which project it is for. Same as 20261208000800
-- apart from p_project (a project of the same company, or empty).
drop function public.vault_save(uuid, uuid, text, text, text, text, jsonb);
create function public.vault_save(
  p_item uuid, p_org uuid, p_system_name text, p_username_hint text, p_type text,
  p_key text, p_sealed jsonb, p_project uuid default null
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_existing public.vault_items%rowtype;
  v_key_id   uuid;
  v_version  int;
  v_action   text;
begin
  if p_item is null or p_org is null
     or (select private.viewing_org()) is not null
     or not private.has_permission('vault.add', p_org) then
    raise exception 'Not allowed to save a login here' using errcode = 'insufficient_privilege';
  end if;

  if p_project is not null
     and not exists (select 1 from public.projects p where p.id = p_project and p.org_id = p_org) then
    raise exception 'Not a project of this company' using errcode = 'check_violation';
  end if;

  -- The key must be one the server registered and has not retired.
  select k.id into v_key_id from private.vault_keys k
   where k.fingerprint = p_key and k.retired_at is null;
  if v_key_id is null then
    raise exception 'Unknown or retired vault key' using errcode = 'check_violation';
  end if;

  if jsonb_typeof(p_sealed) <> 'object' or (p_sealed ->> 'v') is distinct from '1' then
    raise exception 'Not a sealed secret' using errcode = 'check_violation';
  end if;

  -- Lock the item (if it exists) so two saves cannot get the same version.
  select * into v_existing from public.vault_items where id = p_item for update;
  if found then
    -- Same answer as "not allowed" when the item belongs to someone else,
    -- so ids cannot be probed.
    if v_existing.org_id <> p_org then
      raise exception 'Not allowed to save a login here' using errcode = 'insufficient_privilege';
    end if;
    update public.vault_items
       set system_name = p_system_name, username_hint = p_username_hint,
           type = coalesce(p_type, v_existing.type), last_replaced_at = now(), project_id = p_project
     where id = p_item;
    v_action := 'replace';
  else
    insert into public.vault_items (id, org_id, system_name, username_hint, type, created_by, project_id)
    values (p_item, p_org, p_system_name, p_username_hint, coalesce(p_type, 'login'), (select auth.uid()), p_project);
    v_action := 'add';
  end if;

  select coalesce(max(version), 0) + 1 into v_version
    from private.vault_secrets where item_id = p_item;

  -- Wrong sizes or bad base64 (decoded to null) are refused by the table's checks.
  insert into private.vault_secrets
    (org_id, item_id, version, key_id, format, kem_ciphertext, wrapped_key, wrap_iv, iv, ciphertext, created_by)
  values
    (p_org, p_item, v_version, v_key_id, 1,
     private.from_base64(p_sealed ->> 'kemCiphertext'), private.from_base64(p_sealed ->> 'wrappedKey'),
     private.from_base64(p_sealed ->> 'wrapIv'), private.from_base64(p_sealed ->> 'iv'),
     private.from_base64(p_sealed ->> 'ciphertext'), (select auth.uid()));

  insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id, actor_name, actor_is_staff)
  values (p_org, p_item, p_system_name, v_action, (select auth.uid()), private.vault_actor_name(),
          (select private.is_staff()));
  -- The audit entry comes from the audit trigger on vault_items.
  return v_action;
end;
$$;

revoke all on function public.vault_save(uuid, uuid, text, text, text, text, jsonb, uuid) from public, anon;
grant execute on function public.vault_save(uuid, uuid, text, text, text, text, jsonb, uuid) to authenticated;

-- Archiving a client: only the audit words change (the clock waits for the
-- care plan, see retention_work_end and retention_login_due).
create or replace function public.archive_organization(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null
     or not private.has_permission('clients.manage', null) then
    raise exception 'Not allowed to archive a client' using errcode = 'insufficient_privilege';
  end if;
  update public.organizations
     set status = 'past', work_ended_at = coalesce(work_ended_at, now())
   where id = p_org;
  if not found then
    raise exception 'No such organization' using errcode = 'no_data_found';
  end if;
  perform private.write_audit('org.archive', p_org, 'organizations', p_org::text,
    'Archived a client. Saved logins go 30 days after their work and any care plan end.', '{}'::jsonb);
end;
$$;

