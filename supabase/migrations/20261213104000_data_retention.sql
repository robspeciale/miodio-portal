-- =====================================================================
-- Data retention: scheduled deletion with its warnings (stage 3)
--
-- Build spec, "Data retention". In plain words:
--   * Each kind of data ("class") is kept for a set number of days. The
--     periods live in public.retention_settings, one row per change, never
--     edited (a change adds a row with the day it takes effect).
--   * A daily job (src/app/api/jobs/retention/route.ts) asks
--     public.retention_due() what is coming up. 30 days before a company's
--     project data (or a lead's data) is due, a notice row is written and
--     the Owner gets an email and an alert with a link to the export.
--   * On the day, public.retention_delete() checks everything again (the
--     clock still stands, the notice ran its full 30 days, no hold, not
--     paused) and deletes the class's rows in dependency order, in batches
--     for the big tables. It reads the dates itself, so an early call
--     deletes nothing.
--   * public.retention_purge() removes the rows that belong to no company:
--     the audit trail after 7 years, anonymous site chats after 90 days,
--     Stripe events, clicks and old consent records.
--   * A superadmin (retention.manage) changes a period, puts a client on
--     hold, pauses all deletion or asks for an early deletion, each after a
--     fresh two-factor check and with an audit entry.
--   * data.export (an Owner for their own company, admins, superadmins)
--     builds an export of one company's data, kept 7 days.
--
-- This file also fixes a stage 1 gap: deleting a user failed when a
-- never-edited row (an approval decision, a signature, the audit log...)
-- pointed at them, because "on delete set null" is an UPDATE and those
-- tables refuse every update. Section 1.
--
-- The 30-day rule for saved logins stays in public.vault_purge_expired
-- (stage 1, its own daily job). Section 9 only teaches it about holds and
-- about the saved-logins period setting.
--
-- Not built here (no tables yet on main): the referrer-records class
-- (payouts arrive with the partner program) and "finished jobs" (there is
-- no jobs table). The second storage location for file copies does not
-- exist yet either; the job clears the one bucket.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Deleting a user: let "on delete set null" through never-edited rows
-- ---------------------------------------------------------------------

-- True when an UPDATE does nothing but empty user-id columns whose user no
-- longer exists. That is exactly what Postgres does for "on delete set
-- null" when an account is deleted. Nobody can fake it: the user must
-- really be gone, and every other column must be unchanged.
create function private.is_user_unlink(p_table regclass, p_old jsonb, p_new jsonb) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  k     text;
  v_any boolean := false;
begin
  for k in select jsonb_object_keys(p_old) loop
    if (p_old -> k) is not distinct from (p_new -> k) then
      continue;
    end if;
    -- A changed column: it must go from a user id to empty ...
    if jsonb_typeof(p_new -> k) is distinct from 'null' or jsonb_typeof(p_old -> k) is distinct from 'string' then
      return false;
    end if;
    -- ... be a link to auth.users on this table ...
    if not exists (
      select 1 from pg_catalog.pg_constraint c
        join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
       where c.conrelid = p_table and c.contype = 'f'
         and c.confrelid = 'auth.users'::regclass and a.attname = k) then
      return false;
    end if;
    -- ... and the user it named must be gone.
    if exists (select 1 from auth.users u where u.id::text = p_old ->> k) then
      return false;
    end if;
    v_any := true;
  end loop;
  return v_any;
end;
$$;
-- Anyone whose update reaches these tables evaluates it (it answers only
-- true or false about the row in hand).
revoke all on function private.is_user_unlink(regclass, jsonb, jsonb) from public, anon;
grant execute on function private.is_user_unlink(regclass, jsonb, jsonb) to authenticated, service_role;

-- The tables a client's account can be named on that refuse updates. Each
-- "refuse every update" trigger gets a WHEN clause that lets the unlink
-- through; deletes keep their own trigger, unchanged.
-- (Staff accounts are never deleted, so tables only staff write are left.)
drop trigger audit_log_no_update on public.audit_log;
create trigger audit_log_no_update before update on public.audit_log
  for each row when (not private.is_user_unlink('public.audit_log', to_jsonb(old), to_jsonb(new)))
  execute function private.audit_log_immutable();

do $$
declare t text;
begin
  foreach t in array array['approval_versions', 'approval_decisions', 'sms_consents', 'signatures', 'signature_events']
  loop
    execute format('drop trigger never_edited_update on public.%I', t);
    execute format('create trigger never_edited_delete before delete on public.%1$I
      for each row execute function private.never_edited()', t);
    execute format('create trigger never_edited_update before update on public.%1$I
      for each row when (not private.is_user_unlink(%2$L, to_jsonb(old), to_jsonb(new)))
      execute function private.never_edited()', t, 'public.' || t);
  end loop;
end $$;

drop trigger never_edited_update on public.payments;
create trigger never_edited_delete before delete on public.payments
  for each row execute function private.payments_never_edited();
create trigger never_edited_update before update on public.payments
  for each row when (not private.is_user_unlink('public.payments', to_jsonb(old), to_jsonb(new)))
  execute function private.payments_never_edited();

-- quotes.accepted_by names the client Owner who accepted.
drop trigger quote_guard on public.quotes;
create trigger quote_guard before insert on public.quotes
  for each row execute function private.quote_guard();
create trigger quote_guard_update before update on public.quotes
  for each row when (not private.is_user_unlink('public.quotes', to_jsonb(old), to_jsonb(new)))
  execute function private.quote_guard();

-- ---------------------------------------------------------------------
-- 2. Small changes to shared rules while the retention job deletes
-- ---------------------------------------------------------------------

-- The retention job switches on "app.retention_delete" for its own
-- transaction only. While it is on, deleted rows do not each get an audit
-- entry: that entry would keep a copy of the very data being deleted. The
-- job writes one audit entry with the counts instead.
-- Also skipped: the daily "last activity" date on organizations, which
-- would otherwise write an entry per company per day.
-- (Same body as migration 20261208000700 apart from the first two checks.)
create or replace function private.audit_row_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old     jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new     jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row     jsonb := coalesce(v_new, v_old);
  v_org     uuid;
  v_id      text;
  v_col     record;
  v_hide    boolean;
  v_changed text[] := '{}';
  v_old_out jsonb := case when tg_op <> 'INSERT' then '{}'::jsonb end;
  v_new_out jsonb := case when tg_op <> 'DELETE' then '{}'::jsonb end;
begin
  -- The retention job's own deletions (one summary entry instead).
  if tg_op = 'DELETE' and current_setting('app.retention_delete', true) = 'on' then
    return null;
  end if;
  -- Only the activity date moved: not worth an entry.
  if tg_op = 'UPDATE' and tg_table_name = 'organizations'
     and (v_old - 'last_activity_at') = (v_new - 'last_activity_at') then
    return null;
  end if;

  -- organizations use "id" as their org; every other table carries org_id.
  v_org := case when tg_table_name = 'organizations' then (v_row ->> 'id')::uuid
                else (v_row ->> 'org_id')::uuid end;
  v_id  := coalesce(v_row ->> 'id', v_row ->> 'user_id', v_row ->> 'key');

  -- Walk the table's columns in their own order.
  for v_col in
    select a.attname::text as name, a.atttypid = 'boolean'::regtype as is_flag
      from pg_catalog.pg_attribute a
     where a.attrelid = tg_relid and a.attnum > 0 and not a.attisdropped
     order by a.attnum
  loop
    -- Which columns count as changed: for an update, those whose value
    -- differs; for an insert or a delete, those that hold a value.
    if tg_op = 'UPDATE' and (v_old -> v_col.name) is not distinct from (v_new -> v_col.name) then
      continue;
    elsif tg_op = 'INSERT' and coalesce(jsonb_typeof(v_new -> v_col.name), 'null') = 'null' then
      continue;
    elsif tg_op = 'DELETE' and coalesce(jsonb_typeof(v_old -> v_col.name), 'null') = 'null' then
      continue;
    end if;

    v_changed := v_changed || v_col.name;
    v_hide := not v_col.is_flag and private.audit_column_redacted(tg_table_name, v_col.name);

    -- An empty (null) value hides nothing, so it stays null.
    if v_old is not null then
      v_old_out := v_old_out || jsonb_build_object(v_col.name,
        case when v_hide and jsonb_typeof(v_old -> v_col.name) <> 'null'
             then to_jsonb('[redacted]'::text) else v_old -> v_col.name end);
    end if;
    if v_new is not null then
      v_new_out := v_new_out || jsonb_build_object(v_col.name,
        case when v_hide and jsonb_typeof(v_new -> v_col.name) <> 'null'
             then to_jsonb('[redacted]'::text) else v_new -> v_col.name end);
    end if;
  end loop;

  perform private.write_audit(
    tg_table_name || '.' || lower(tg_op),
    v_org, tg_table_name, v_id,
    initcap(lower(tg_op)) || ' on ' || tg_table_name,
    jsonb_build_object('changed', to_jsonb(v_changed), 'old', v_old_out, 'new', v_new_out));
  return null;   -- after-trigger: the return value is ignored
end;
$$;

-- "An organization keeps at least one Owner" does not apply while the
-- retention job removes a company's people (its records may keep the
-- company row itself for years). Otherwise unchanged.
create or replace function private.keep_an_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if current_setting('app.retention_delete', true) = 'on' then
    return null;
  end if;
  if old.role = 'owner' and old.status = 'active'
     and exists (select 1 from public.organizations o where o.id = old.org_id)
     and not exists (select 1 from public.org_members m
                      where m.org_id = old.org_id and m.role = 'owner' and m.status = 'active') then
    raise exception 'An organization must keep at least one Owner'
      using errcode = 'check_violation';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------

-- The kinds of data, with what each covers (the screen shows the words
-- from messages/en.json, "retention.classes"):
--   project_data     a past client's files, approvals, messages, results,
--                    run logs, bookings, people and accounts
--   lead_data        a lead who never became a client: the same, counted
--                    from their last activity
--   records          agreements, quotes, invoices, payments, credits, and
--                    last of all the company row
--   saved_logins     the vault (public.vault_purge_expired, stage 1)
--   audit_trail      audit_log, vault_access_log, impersonation_sessions,
--                    ai_cap_events, counted per row
--   sms_consents     text-message consent, counted from the opt-out
--   anonymous_chats  site chats and plans with no confirmed email
--   stripe_events    Stripe's webhook log
--   clicks           referral and toolkit clicks
--   exports          a built export file
create function private.retention_classes() returns text[]
language sql immutable set search_path = ''
as $$ select array['project_data', 'lead_data', 'records', 'saved_logins', 'audit_trail', 'sms_consents',
                   'anonymous_chats', 'stripe_events', 'clicks', 'exports'] $$;

-- How long each class is kept. Never edited: a change adds a row with the
-- day it takes effect (at once for a longer period, 30 days later for a
-- shorter one, so a shorter period never deletes without a fresh warning).
-- Read: retention.manage. Write: public.retention_set_period only.
create table public.retention_settings (
  id             uuid primary key default gen_random_uuid(),
  class          text not null check (class = any (private.retention_classes())),
  days           integer not null check (days between 1 and 36500),
  effective_from timestamptz not null,
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index retention_settings_class_idx on public.retention_settings (class, effective_from desc);

-- Clients on hold: no notices and no deletions in any class while a row
-- exists. Lifting the hold deletes the row (the audit log keeps both).
-- Read: retention.manage. Write: public.retention_set_hold / _lift_hold.
create table public.retention_holds (
  org_id     uuid primary key references public.organizations (id) on delete cascade,
  reason     text not null check (length(reason) between 5 and 500),
  set_by     uuid references auth.users (id) on delete set null,
  set_at     timestamptz not null default now()
);

-- One warning per company and class. "pending" while it counts down,
-- then "done" (deleted, with the counts) or "cancelled" (the clock moved:
-- the lead signed in, new work started, a hold was set).
--   noticed_at    the day the warning was written
--   sent_at       the day the Owner (or the superadmins) were told
--   delete_after  the first day the data may go: the due day, and never
--                 sooner than 30 days after the warning
--   early         a superadmin's early deletion at the company's request
--   pending_user_ids  accounts to remove once the rows are gone (the
--                 server removes them through Supabase Auth)
-- org_id has no foreign key: the notice is the proof and outlives the company.
-- Read: retention.manage. Write: server only (the functions below).
create table public.retention_notices (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null,
  org_name         text,
  class            text not null check (class in ('project_data', 'lead_data', 'records', 'saved_logins')),
  status           text not null default 'pending' check (status in ('pending', 'done', 'cancelled')),
  due_at           timestamptz not null,
  noticed_at       timestamptz not null default now(),
  delete_after     timestamptz not null,
  early            boolean not null default false,
  sent_at          timestamptz,
  done_at          timestamptz,
  cancelled_at     timestamptz,
  counts           jsonb not null default '{}'::jsonb,
  pending_user_ids uuid[] not null default '{}'
);
-- "Warnings fire once": at most one open warning per company and class.
create unique index retention_notices_one_pending on public.retention_notices (org_id, class) where status = 'pending';
create index retention_notices_status_idx on public.retention_notices (status, delete_after);

-- What each daily (or hand-started) run did: counts per table and errors.
-- Read: retention.manage. Write: server only.
create table public.retention_runs (
  id          uuid primary key default gen_random_uuid(),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  trigger     text not null check (trigger in ('cron', 'manual')),
  started_by  uuid references auth.users (id) on delete set null,
  status      text not null default 'running' check (status in ('running', 'ok', 'failed', 'paused')),
  notices     integer not null default 0,   -- warnings sent this run
  counts      jsonb not null default '{}'::jsonb,   -- {"messages": 12, ...}
  errors      jsonb not null default '[]'::jsonb    -- short codes only, never data
);
create index retention_runs_started_idx on public.retention_runs (started_at desc);

-- A built export of one company's data, in the private "org-exports"
-- bucket. Downloaded through a 60-second link; the file is deleted after 7
-- days (the "exports" class) and the row then says "expired".
-- Read: data.export for the company. Write: the functions below and the server.
create table public.data_exports (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  requested_by uuid references auth.users (id) on delete set null,
  status       text not null default 'building' check (status in ('building', 'ready', 'failed', 'expired')),
  storage_path text,
  size_bytes   bigint,
  created_at   timestamptz not null default now(),
  ready_at     timestamptz,
  expires_at   timestamptz not null default now() + interval '7 days'
);
create index data_exports_org_idx on public.data_exports (org_id, created_at desc);

-- The private bucket for exports. No storage policies at all: only the
-- server's secret key reads or writes it, after checking data.export.
insert into storage.buckets (id, name, public) values ('org-exports', 'org-exports', false)
  on conflict (id) do nothing;

-- Pause switch (superadmins): while paused, warnings still go out but
-- nothing is deleted. batch_size: rows per delete in the big tables.
insert into public.settings (key, value, description) values
  ('retention', '{"paused": false, "batch_size": 1000}'::jsonb,
   'Data retention: pause all deletion, rows per delete batch (superadmins only)');

-- Only retention.manage changes the "retention" settings row.
create function private.settings_retention_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.key = 'retention'
     and (select auth.uid()) is not null
     and not (select private.has_permission('retention.manage', null)) then
    raise exception 'Only a superadmin can change data retention' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger settings_retention_guard before update on public.settings
  for each row execute function private.settings_retention_guard();

-- The periods at launch (Build spec table). 7 years = 2557 days.
insert into public.retention_settings (class, days, effective_from) values
  ('project_data', 730, '2026-01-01'), ('lead_data', 730, '2026-01-01'), ('records', 2557, '2026-01-01'),
  ('saved_logins', 30, '2026-01-01'), ('audit_trail', 2557, '2026-01-01'), ('sms_consents', 2557, '2026-01-01'),
  ('anonymous_chats', 90, '2026-01-01'), ('stripe_events', 90, '2026-01-01'), ('clicks', 730, '2026-01-01'),
  ('exports', 7, '2026-01-01');

-- Rights, row-level security and the two safety locks.
revoke all on public.retention_settings, public.retention_holds, public.retention_notices,
  public.retention_runs, public.data_exports from public, anon, authenticated, service_role;
grant select on public.retention_settings, public.retention_holds, public.retention_notices,
  public.retention_runs, public.data_exports to authenticated;
grant select on public.retention_settings, public.retention_holds to service_role;
grant select, insert, update on public.retention_notices, public.retention_runs to service_role;
grant select, update on public.data_exports to service_role;

alter table public.retention_settings enable row level security;
alter table public.retention_holds    enable row level security;
alter table public.retention_notices  enable row level security;
alter table public.retention_runs     enable row level security;
alter table public.data_exports       enable row level security;

create policy "retention settings: read" on public.retention_settings for select to authenticated
  using ((select private.has_permission('retention.manage', null)));
create policy "retention holds: read" on public.retention_holds for select to authenticated
  using ((select private.has_permission('retention.manage', null)));
create policy "retention notices: read" on public.retention_notices for select to authenticated
  using ((select private.has_permission('retention.manage', null)));
create policy "retention runs: read" on public.retention_runs for select to authenticated
  using ((select private.has_permission('retention.manage', null)));
create policy "data exports: read" on public.data_exports for select to authenticated
  using (private.has_permission('data.export', org_id));

do $$
declare t text;
begin
  foreach t in array array['retention_settings', 'retention_holds', 'retention_notices', 'retention_runs', 'data_exports']
  loop
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
    execute format('create policy "%1$s: read-only while viewing as (insert)" on public.%1$I
      as restrictive for insert to authenticated
      with check ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (update)" on public.%1$I
      as restrictive for update to authenticated
      using ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (delete)" on public.%1$I
      as restrictive for delete to authenticated
      using ((select private.viewing_org()) is null)', t);
  end loop;
end $$;

-- Business data: the periods and the holds are audited row by row.
-- (Notices, runs and exports write their own summary entries.)
create trigger audit after insert or update or delete on public.retention_settings
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.retention_holds
  for each row execute function private.audit_row_change();

-- A notice's company name is a company name (can be a person's name).
insert into private.audit_redacted_columns (table_name, column_name) values
  ('retention_notices', 'org_name');

-- ---------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------

-- The period in force for a class at a moment, as an interval.
create function private.retention_period(p_class text, p_at timestamptz default now()) returns interval
language sql stable security definer set search_path = ''
as $$
  select make_interval(days => s.days)
    from public.retention_settings s
   where s.class = p_class and s.effective_from <= p_at
   order by s.effective_from desc, s.created_at desc
   limit 1
$$;

-- Is deletion paused (settings row "retention")?
create function private.retention_paused() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select (value ->> 'paused')::boolean from public.settings where key = 'retention'), false) $$;

-- Does the company keep 7-year records (or referral rewards)? Then its
-- company row stays when its project data goes.
create function private.retention_has_records(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.quotes where org_id = p_org)
      or exists (select 1 from public.contracts where org_id = p_org)
      or exists (select 1 from public.invoices where org_id = p_org)
      or exists (select 1 from public.payments where org_id = p_org)
      or exists (select 1 from public.subscriptions where org_id = p_org)
      or exists (select 1 from public.credits where org_id = p_org)
      or exists (select 1 from public.reward_earnings where org_id = p_org)
      or exists (select 1 from public.referrers where org_id = p_org)
$$;

-- Was this class already deleted for the company since that date? (A past
-- client whose records keep the company row would otherwise be warned
-- again every day after its project data went.)
create function private.retention_done_since(p_org uuid, p_class text, p_since timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.retention_notices n
                  where n.org_id = p_org and n.class = p_class and n.status = 'done' and n.done_at >= p_since)
$$;

-- When each company's data in each class is due, from the two dates on
-- organizations. Held companies are left out. Classes:
--   project_data  a past client: work_ended_at + period
--   lead_data     a lead: last_activity_at + period
--   records       work ended (past, or a lead's paid session) + 7 years,
--                 while the company still keeps records
--   saved_logins  work ended + 30 days, while it has saved logins
create function private.retention_org_due() returns table (org_id uuid, org_name text, class text, due_at timestamptz)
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
  union all
  select o.id, o.name, 'saved_logins', o.work_ended_at + private.retention_period('saved_logins')
    from public.organizations o
   where o.work_ended_at is not null
     and exists (select 1 from public.vault_items v where v.org_id = o.id)
$$;

-- Keeps the two dates current (Build spec, "Two dates drive everything").
--   * last_activity_at: the latest sign-in or client message of the
--     company's people (the job runs once a day, so it is written at most
--     once a day).
--   * A client whose work is over (it had projects, all done, no active
--     care plan, no quote waiting for an answer, no confirmed session
--     ahead) becomes "past" with work_ended_at = now.
--   * A past client with new work (an open project, an active care plan,
--     a quote waiting or a session ahead, started after work ended) turns
--     back into a client and the date is cleared.
--   * A lead whose paid Clarity Session has happened gets the session's
--     date as work_ended_at (its 7-year records count from there).
create function private.retention_refresh_dates(p_now timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  -- Activity.
  update public.organizations o
     set last_activity_at = a.at
    from (select m.org_id, greatest(max(u.last_sign_in_at), max(msg.created_at)) as at
            from public.org_members m
            left join auth.users u on u.id = m.user_id
            left join public.messages msg on msg.org_id = m.org_id and msg.author_id = m.user_id
           where m.status = 'active'
           group by m.org_id) a
   where a.org_id = o.id and a.at is not null and a.at <= p_now and a.at > o.last_activity_at;

  -- Work over.
  update public.organizations o
     set status = 'past', work_ended_at = p_now
   where o.status = 'client'
     and exists (select 1 from public.projects p where p.org_id = o.id)
     and not exists (select 1 from public.projects p where p.org_id = o.id and p.status <> 'done')
     and not exists (select 1 from public.subscriptions s where s.org_id = o.id
                      and s.status in ('trialing', 'active', 'past_due', 'unpaid', 'paused'))
     and not exists (select 1 from public.quotes q where q.org_id = o.id and q.status in ('approved', 'sent'))
     and not exists (select 1 from public.bookings b where b.org_id = o.id and b.status = 'confirmed' and b.ends_at > p_now);

  -- New work for a past client.
  update public.organizations o
     set status = 'client', work_ended_at = null
   where o.status = 'past' and o.work_ended_at is not null
     and (exists (select 1 from public.projects p where p.org_id = o.id and p.status <> 'done' and p.created_at > o.work_ended_at)
       or exists (select 1 from public.subscriptions s where s.org_id = o.id and s.created_at > o.work_ended_at
                   and s.status in ('trialing', 'active', 'past_due', 'unpaid', 'paused'))
       or exists (select 1 from public.quotes q where q.org_id = o.id and q.status = 'sent' and q.created_at > o.work_ended_at)
       or exists (select 1 from public.bookings b where b.org_id = o.id and b.status = 'confirmed'
                   and b.ends_at > p_now and b.created_at > o.work_ended_at));

  -- A lead's paid session that has taken place.
  update public.organizations o
     set work_ended_at = b.ends_at
    from (select org_id, max(ends_at) as ends_at from public.bookings
           where paid_at is not null and status = 'confirmed' and ends_at <= p_now and org_id is not null
           group by org_id) b
   where b.org_id = o.id and o.status = 'lead' and o.work_ended_at is null;
end;
$$;

-- Why a deletion may not run now, or null when it may. The same check is
-- used before files are removed and before rows are deleted, so a company
-- put on hold in between loses nothing.
create function private.retention_block_reason(p_org uuid, p_class text, p_now timestamptz) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_notice public.retention_notices%rowtype;
  v_due    timestamptz;
begin
  if p_class not in ('project_data', 'lead_data', 'records') then return 'class'; end if;
  if private.retention_paused() then return 'paused'; end if;
  if exists (select 1 from public.retention_holds h where h.org_id = p_org) then return 'hold'; end if;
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

-- The accounts that go with a company's data: its people who belong to no
-- other company, are not staff, and are not a partner with kept rows.
create function private.retention_users_to_delete(p_org uuid) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(m.user_id), '{}')
    from public.org_members m
   where m.org_id = p_org
     and not exists (select 1 from public.org_members x where x.user_id = m.user_id and x.org_id <> p_org)
     and not exists (select 1 from public.staff_members s where s.user_id = m.user_id)
     and not exists (select 1 from public.referrers r where r.user_id = m.user_id)
$$;

revoke all on function private.retention_classes(), private.retention_period(text, timestamptz),
  private.retention_paused(), private.retention_has_records(uuid), private.retention_done_since(uuid, text, timestamptz), private.retention_org_due(),
  private.retention_refresh_dates(timestamptz), private.retention_block_reason(uuid, text, timestamptz),
  private.retention_users_to_delete(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. The daily job's database steps (server only: the secret key)
-- ---------------------------------------------------------------------

-- Step 1. What is coming up. Refreshes the two dates, cancels warnings
-- whose clock moved, writes new warnings 30 days ahead (once each), marks
-- saved-logins warnings done once the vault job emptied the vault, and
-- returns what the server must do:
--   action 'notice'  tell the Owner (or, for records, the superadmins)
--   action 'delete'  the warning has run its time: delete now
--   action 'users'   rows are gone, the accounts still need removing
-- p_as_of: the moment to count from; it can never be later than now, so
-- a wrong date cannot bring a deletion forward.
create function public.retention_due(p_as_of timestamptz default now())
returns table (notice_id uuid, org_id uuid, org_name text, class text, due_at timestamptz,
               delete_after timestamptz, action text, user_ids uuid[])
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := least(coalesce(p_as_of, now()), now());
begin
  perform private.retention_refresh_dates(v_now);

  -- Cancel: the company is on hold, or (for a normal warning) the data is
  -- no longer due within 30 days, or no longer due at all.
  update public.retention_notices n
     set status = 'cancelled', cancelled_at = v_now
   where n.status = 'pending' and n.class <> 'saved_logins'
     and (exists (select 1 from public.retention_holds h where h.org_id = n.org_id)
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

  -- New warnings, 30 days ahead (saved logins: the day work ends, as their
  -- period is 30 days). Records have no client left to tell: they count as
  -- sent at once, and the superadmins get the monthly list instead.
  insert into public.retention_notices (org_id, org_name, class, due_at, noticed_at, delete_after, sent_at)
  select d.org_id, d.org_name, d.class, d.due_at, v_now,
         greatest(d.due_at, v_now + interval '30 days'),
         case when d.class = 'records' then v_now end
    from private.retention_org_due() d
   where d.due_at <= v_now + interval '30 days'
     and not exists (select 1 from public.retention_holds h where h.org_id = d.org_id)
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

-- Step 2. The server sent the warning (email and alert to the Owners).
create function public.retention_notice_sent(p_notice uuid) returns void
language sql security definer set search_path = ''
as $$
  update public.retention_notices set sent_at = coalesce(sent_at, now())
   where id = p_notice and status = 'pending'
$$;

-- Step 3. What must leave storage and Stripe before the rows go: file
-- paths (bucket "org-files"), export paths (bucket "org-exports") and saved
-- cards and bank accounts to detach in Stripe. Empty unless the deletion
-- may run now. Project data keeps the signed agreements' PDFs (records).
create function public.retention_assets(p_org uuid, p_class text, p_as_of timestamptz default now())
returns table (bucket text, path text, stripe_payment_method_id text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_now timestamptz := least(coalesce(p_as_of, now()), now());
begin
  if private.retention_block_reason(p_org, p_class, v_now) is not null then
    return;
  end if;
  return query
    select 'org-files'::text, f.storage_path, null::text
      from public.files f
     where f.org_id = p_org
       and (p_class = 'records'
            or not exists (select 1 from public.contracts c where c.signed_pdf_file_id = f.id))
    union all
    select 'org-exports', e.storage_path, null
      from public.data_exports e
     where e.org_id = p_org and e.storage_path is not null and e.status <> 'expired'
    union all
    select null, null, pm.stripe_payment_method_id
      from public.payment_methods pm
     where pm.org_id = p_org;
end;
$$;

-- Step 4. Deletes one class of one company's rows, in dependency order.
-- Big tables go in batches of p_batch rows: the answer says done=false
-- while more is left, and the server calls again. Checks every rule
-- itself (hold, pause, a warning that ran its full time, the clock), so
-- an early or wrong call deletes nothing: it answers {"deleted": false,
-- "reason": "..."}. When done: the warning is marked done with the counts,
-- one audit entry records it, and the accounts to remove are on the
-- warning (pending_user_ids) for the server.
create function public.retention_delete(p_org uuid, p_class text, p_as_of timestamptz default now(),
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

begin
  -- One deletion of one company at a time (a second caller waits).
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
    -- Referral rows whose partner company this is go with it; so does
    -- anything else still attached to the company.
    delete from public.files where org_id = p_org;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('files', v_n);
    delete from public.organizations where id = p_org;
    v_org_gone := true;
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

-- Step 5. The server removed these accounts through Supabase Auth.
create function public.retention_users_removed(p_notice uuid, p_user_ids uuid[]) returns void
language sql security definer set search_path = ''
as $$
  update public.retention_notices
     set pending_user_ids = array(select u from unnest(pending_user_ids) u where u <> all (coalesce(p_user_ids, '{}')))
   where id = p_notice
$$;

-- Step 6. Rows that belong to no company. Each table in batches of p_batch;
-- "more" is true while a table had a full batch (the server calls again).
-- Writes one audit entry with the counts when anything went.
create function public.retention_purge(p_as_of timestamptz default now(), p_batch integer default 1000) returns jsonb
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
  -- is an opt-out older than the period (the proof of permission is kept
  -- 7 years after the permission ended).
  v_cut := v_now - private.retention_period('sms_consents');
  delete from public.sms_consents c
   where c.phone in (select l.phone from (
           select distinct on (s.phone) s.phone, s.event, s.created_at
             from public.sms_consents s order by s.phone, s.created_at desc) l
          where l.event = 'opt_out' and l.created_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sms_consents', v_n);

  -- Anonymous site chats: no confirmed email, no account, no company.
  -- The cost numbers stay (ai_conversations keep their row, unlinked).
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

  -- Only the tables that lost rows, for a short audit entry.
  v_counts := coalesce((select jsonb_object_agg(key, value) from jsonb_each(v_counts) where value <> '0'::jsonb), '{}'::jsonb);
  if v_counts <> '{}'::jsonb then
    perform private.write_audit('retention.purge', null, null, null,
      'Scheduled deletion: rows past their period', jsonb_build_object('counts', v_counts));
  end if;
  return jsonb_build_object('deleted', true, 'counts', v_counts, 'more', v_more);
end;
$$;

-- Export files past their 7 days (the server removes the bytes, then
-- calls data_exports_expired with the ids).
create function public.data_exports_to_expire(p_as_of timestamptz default now())
returns table (id uuid, storage_path text)
language sql stable security definer set search_path = ''
as $$
  select e.id, e.storage_path from public.data_exports e
   where e.status in ('ready', 'building', 'failed')
     and e.created_at < least(coalesce(p_as_of, now()), now()) - private.retention_period('exports')
$$;
create function public.data_exports_expired(p_ids uuid[]) returns void
language sql security definer set search_path = ''
as $$ update public.data_exports set status = 'expired', storage_path = null where id = any (p_ids) $$;

-- The monthly list for superadmins: records and companies coming up in
-- the next 31 days (there is no client left to warn about records).
create function public.retention_upcoming_records(p_as_of timestamptz default now())
returns table (org_id uuid, org_name text, class text, due_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select d.org_id, d.org_name, d.class, d.due_at from private.retention_org_due() d
   where d.class = 'records' and d.due_at <= least(coalesce(p_as_of, now()), now()) + interval '31 days'
     and not exists (select 1 from public.retention_holds h where h.org_id = d.org_id)
   order by d.due_at
$$;

-- Who hears about a run (three failures in a row, a period change): every
-- active superadmin.
create function public.retention_alert_recipients() returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$ select s.user_id from public.staff_members s where s.role = 'superadmin' and s.active $$;

-- Who gets a company's warning: its active Owners (a lead's owner is the lead).
create function public.retention_notice_recipients(p_org uuid) returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$ select m.user_id from public.org_members m where m.org_id = p_org and m.role = 'owner' and m.status = 'active' $$;

revoke all on function public.retention_due(timestamptz), public.retention_notice_sent(uuid),
  public.retention_assets(uuid, text, timestamptz), public.retention_delete(uuid, text, timestamptz, integer),
  public.retention_users_removed(uuid, uuid[]), public.retention_purge(timestamptz, integer),
  public.data_exports_to_expire(timestamptz), public.data_exports_expired(uuid[]),
  public.retention_upcoming_records(timestamptz), public.retention_alert_recipients(),
  public.retention_notice_recipients(uuid)
  from public, anon, authenticated;
grant execute on function public.retention_due(timestamptz), public.retention_notice_sent(uuid),
  public.retention_assets(uuid, text, timestamptz), public.retention_delete(uuid, text, timestamptz, integer),
  public.retention_users_removed(uuid, uuid[]), public.retention_purge(timestamptz, integer),
  public.data_exports_to_expire(timestamptz), public.data_exports_expired(uuid[]),
  public.retention_upcoming_records(timestamptz), public.retention_alert_recipients(),
  public.retention_notice_recipients(uuid)
  to service_role;

-- ---------------------------------------------------------------------
-- 6. Superadmin actions (retention.manage, fresh two-factor, audited)
-- ---------------------------------------------------------------------

-- The common gate: retention.manage, not viewing as a client, and an
-- authenticator code from the last 5 minutes.
create function private.retention_gate() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null or not private.has_permission('retention.manage', null) then
    raise exception 'Not allowed to manage data retention' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(private.two_factor_age_seconds(), 1e9) > 300 then
    raise exception 'A fresh two-factor check is needed' using errcode = 'insufficient_privilege';
  end if;
end;
$$;
revoke all on function private.retention_gate() from public, anon, authenticated, service_role;

-- Change a period. Longer: from now. Shorter: from 30 days on, so every
-- deletion it brings forward still gets its full warning. Returns the day
-- it takes effect.
create function public.retention_set_period(p_class text, p_days integer) returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  v_old  interval;
  v_from timestamptz;
begin
  perform private.retention_gate();
  if p_class is null or not (p_class = any (private.retention_classes())) or p_days is null or p_days not between 1 and 36500 then
    raise exception 'Unknown class or period' using errcode = 'check_violation';
  end if;
  v_old := private.retention_period(p_class);
  v_from := case when make_interval(days => p_days) >= coalesce(v_old, interval '0') then now() else now() + interval '30 days' end;
  insert into public.retention_settings (class, days, effective_from, created_by)
  values (p_class, p_days, v_from, (select auth.uid()));
  perform private.write_audit('retention.period', null, 'retention_settings', p_class,
    'Changed how long ' || p_class || ' is kept', jsonb_build_object('class', p_class, 'days', p_days, 'effective_from', v_from));
  return v_from;
end;
$$;

-- Put a client on hold (for example during a dispute), with a reason.
-- Open warnings are cancelled; when the hold is lifted, anything overdue
-- gets a fresh 30-day warning.
create function public.retention_set_hold(p_org uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason text := trim(coalesce(p_reason, ''));
begin
  perform private.retention_gate();
  if length(v_reason) not between 5 and 500 then
    raise exception 'A reason of 5 to 500 characters is needed' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'No such organization' using errcode = 'no_data_found';
  end if;
  insert into public.retention_holds (org_id, reason, set_by) values (p_org, v_reason, (select auth.uid()))
  on conflict (org_id) do update set reason = excluded.reason, set_by = excluded.set_by, set_at = now();
  update public.retention_notices set status = 'cancelled', cancelled_at = now()
   where org_id = p_org and status = 'pending' and class <> 'saved_logins';
  perform private.write_audit('retention.hold', p_org, 'retention_holds', p_org::text,
    'Put a client on hold: nothing of theirs is deleted', jsonb_build_object('reason', v_reason));
end;
$$;

create function public.retention_lift_hold(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.retention_gate();
  delete from public.retention_holds where org_id = p_org;
  if not found then
    raise exception 'This client is not on hold' using errcode = 'no_data_found';
  end if;
  perform private.write_audit('retention.hold_lifted', p_org, 'retention_holds', p_org::text,
    'Lifted a hold: overdue data gets a fresh 30-day warning', '{}'::jsonb);
end;
$$;

-- Pause or resume all deletion. Warnings still go out while paused.
create function public.retention_set_paused(p_paused boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.retention_gate();
  update public.settings set value = jsonb_set(value, '{paused}', to_jsonb(coalesce(p_paused, false)))
   where key = 'retention';
  perform private.write_audit(case when p_paused then 'retention.paused' else 'retention.resumed' end, null,
    'settings', 'retention', case when p_paused then 'Paused all scheduled deletion' else 'Resumed scheduled deletion' end,
    '{}'::jsonb);
end;
$$;

-- Early deletion at a past client's or a lead's request: their project
-- data (and, through the vault job, saved logins) goes on the chosen day,
-- at most 30 days ahead. The Owner gets the warning with the export link
-- first. Records stay until their own time.
create function public.retention_request_early(p_org uuid, p_on date) returns uuid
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
  -- Saved logins go on the same day: the vault job counts from work_ended_at.
  if v_org.work_ended_at is null or v_org.work_ended_at > v_at - private.retention_period('saved_logins') then
    update public.organizations set work_ended_at = v_at - private.retention_period('saved_logins')
     where id = p_org and status = 'past';
  end if;
  perform private.write_audit('retention.early', p_org, 'retention_notices', v_id::text,
    'Early deletion requested', jsonb_build_object('class', v_class, 'on', p_on));
  return v_id;
end;
$$;

-- Starting a run by hand needs the same gate; the server then runs the
-- job with its own key. Returns nothing: the gate is the point.
create function public.retention_check_manage() returns void
language plpgsql security definer set search_path = ''
as $$ begin perform private.retention_gate(); end; $$;

revoke all on function public.retention_set_period(text, integer), public.retention_set_hold(uuid, text),
  public.retention_lift_hold(uuid), public.retention_set_paused(boolean), public.retention_request_early(uuid, date),
  public.retention_check_manage()
  from public, anon;
grant execute on function public.retention_set_period(text, integer), public.retention_set_hold(uuid, text),
  public.retention_lift_hold(uuid), public.retention_set_paused(boolean), public.retention_request_early(uuid, date),
  public.retention_check_manage()
  to authenticated;

-- ---------------------------------------------------------------------
-- 7. Company data export (data.export)
-- ---------------------------------------------------------------------

-- Starts an export: needs data.export for the company (its Owner, admins,
-- superadmins), never while viewing as a client, and at most 3 a day per
-- company (rate limit). Writes the audit entry. The server builds the file.
create function public.data_export_start(p_org uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (select private.viewing_org()) is not null or not private.has_permission('data.export', p_org) then
    raise exception 'Not allowed to export this company''s data' using errcode = 'insufficient_privilege';
  end if;
  if (select count(*) from public.data_exports
       where org_id = p_org and created_at > now() - interval '1 day') >= 3 then
    raise exception 'Too many exports today: try again tomorrow' using errcode = 'P0001', hint = 'rate_limited';
  end if;
  insert into public.data_exports (org_id, requested_by) values (p_org, (select auth.uid()))
  returning id into v_id;
  perform private.write_audit('export.start', p_org, 'data_exports', v_id::text,
    'Started an export of the company''s data', '{}'::jsonb);
  return v_id;
end;
$$;

-- Asks for a download: the same permission; the export must be ready and
-- within its 7 days. Returns the path for the server's 60-second link,
-- and writes the audit entry.
create function public.data_export_download(p_export uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_export public.data_exports%rowtype;
begin
  select * into v_export from public.data_exports where id = p_export;
  if not found or (select private.viewing_org()) is not null
     or not private.has_permission('data.export', v_export.org_id) then
    raise exception 'Not allowed to download this export' using errcode = 'insufficient_privilege';
  end if;
  if v_export.status <> 'ready' or v_export.expires_at <= now() or v_export.storage_path is null then
    raise exception 'This export is not available' using errcode = 'no_data_found';
  end if;
  perform private.write_audit('export.download', v_export.org_id, 'data_exports', p_export::text,
    'Downloaded an export of the company''s data', '{}'::jsonb);
  return v_export.storage_path;
end;
$$;

revoke all on function public.data_export_start(uuid), public.data_export_download(uuid) from public, anon;
grant execute on function public.data_export_start(uuid), public.data_export_download(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 8. The 30-day rule for saved logins, now with holds and the setting
-- ---------------------------------------------------------------------
-- Same as migration 20261208000800, except: a company on hold keeps its
-- saved logins, and the period is read from retention_settings (30 days).
create or replace function public.vault_purge_expired() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_org   record;
  v_n     int;
  v_total int := 0;
begin
  for v_org in
    select o.id from public.organizations o
     where o.work_ended_at is not null
       and o.work_ended_at <= now() - coalesce(private.retention_period('saved_logins'), interval '30 days')
       and exists (select 1 from public.vault_items i where i.org_id = o.id)
       and not exists (select 1 from public.retention_holds h where h.org_id = o.id)
  loop
    insert into public.vault_access_log (org_id, item_id, system_name, action)
    select i.org_id, i.id, i.system_name, 'expired' from public.vault_items i where i.org_id = v_org.id;
    delete from public.vault_items where org_id = v_org.id;   -- sealed rows go too
    get diagnostics v_n = row_count;
    perform private.write_audit('vault.expired', v_org.id, 'vault_items', null,
      'Saved logins deleted 30 days after work ended', jsonb_build_object('deleted', v_n));
    v_total := v_total + v_n;
  end loop;
  return v_total;
end;
$$;
