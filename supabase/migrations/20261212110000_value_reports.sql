-- =====================================================================
-- The monthly value report (Build spec, flow 7, steps 4 and 5)
--
-- On the 1st of each month a job adds up last month's automation runs per
-- client company, values the time saved at the company's hourly rate, saves
-- the numbers here and emails them to the company's people who hold
-- results.view (src/lib/reports, src/app/api/jobs/value-report).
--
-- What this migration adds:
--   1. organizations.hourly_rate_cents: what one hour of the client's time
--      is worth, in US cents. Starts at $75 (7500), the same default as the
--      site's cost calculator. Whoever holds org.settings (the client Owner,
--      admins, superadmins) may change it; the organizations audit trigger
--      records every change.
--   2. public.value_reports: one row per company per month, holding the
--      numbers exactly as they were computed and sent, so a report goes out
--      once, can be sent again, and the stage 3 Results dashboard can read
--      them. Read: results.view. Write: Server.
--   3. public.value_report_totals(): last month's runs added up per
--      automation, used by the job and by the team's preview.
--   4. public.value_report_record_resend(): writes the audit entry, in the
--      staff member's own name, when the team sends a report again.
--
-- Minutes saved: each run already stores minutes_saved = tasks done x the
-- automation's agreed minutes per task (automations.minutes_per_task,
-- migration 20261208000800), so no new per-automation field is needed.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The company's hourly rate
-- ---------------------------------------------------------------------

-- Whole cents, never fractions. The upper limit ($10,000 an hour) only
-- stops typing mistakes from producing absurd reports.
alter table public.organizations
  add column hourly_rate_cents integer not null default 7500
    check (hourly_rate_cents between 0 and 1000000);

-- Signed-in people may change only the columns listed in 20261208001300.
-- Add this one. The "organizations: edit" policy still requires
-- org.settings, and the existing audit trigger logs the old and new value.
grant update (hourly_rate_cents) on public.organizations to authenticated;

-- ---------------------------------------------------------------------
-- 2. The saved reports
-- ---------------------------------------------------------------------

-- month:            the first day of the month the report covers.
-- time_zone:        the zone the month's start and end were counted in
--                   (America/New_York until companies have their own).
-- hourly_rate_cents: the rate used, copied so later rate changes do not
--                   rewrite what a client was already told.
-- runs, tasks_done, minutes_saved, value_cents: the month's totals.
-- prev_*:           the month before, valued at the same rate, for the
--                   "compared with last month" line.
-- by_automation:    one entry per automation that ran:
--                   [{"automation_id", "name", "runs", "tasks_done",
--                     "minutes_saved", "value_cents"}]. value_cents is the
--                   sum of these entries, so the email's table adds up.
-- sent_at:          the first time the report was emailed (the job's
--                   "already sent" mark). last_sent_at and send_count
--                   follow later sends by the team. last_recipients: how
--                   many people the last send went to.
create table public.value_reports (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.organizations (id) on delete cascade,
  month               date not null check (month = date_trunc('month', month)::date),
  time_zone           text not null check (time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' and length(time_zone) <= 64),
  hourly_rate_cents   integer not null check (hourly_rate_cents >= 0),
  runs                integer not null default 0 check (runs >= 0),
  tasks_done          bigint not null default 0 check (tasks_done >= 0),
  minutes_saved       numeric(16, 2) not null default 0 check (minutes_saved >= 0),
  value_cents         bigint not null default 0 check (value_cents >= 0),
  prev_runs           integer not null default 0 check (prev_runs >= 0),
  prev_tasks_done     bigint not null default 0 check (prev_tasks_done >= 0),
  prev_minutes_saved  numeric(16, 2) not null default 0 check (prev_minutes_saved >= 0),
  prev_value_cents    bigint not null default 0 check (prev_value_cents >= 0),
  by_automation       jsonb not null default '[]'::jsonb check (jsonb_typeof(by_automation) = 'array'),
  computed_at         timestamptz not null default now(),
  sent_at             timestamptz,
  last_sent_at        timestamptz,
  send_count          integer not null default 0 check (send_count >= 0),
  last_recipients     integer not null default 0 check (last_recipients >= 0),
  unique (org_id, month)
);
create index value_reports_month_idx on public.value_reports (month);

-- ---------------------------------------------------------------------
-- 3. Last month's runs, added up per automation
-- ---------------------------------------------------------------------

-- Runs the caller's own rights (security invoker): a signed-in person only
-- adds up runs that row-level security lets them read (results.view), so
-- the team's preview cannot see another client's runs. The job calls it
-- with the server's key. Runs count by the time they finished, in
-- [p_from, p_to).
create function public.value_report_totals(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (automation_id uuid, name text, runs bigint, tasks_done bigint, minutes_saved numeric)
language sql stable security invoker set search_path = ''
as $$
  select a.id, a.name, count(*)::bigint, coalesce(sum(r.tasks_done), 0)::bigint, coalesce(sum(r.minutes_saved), 0)
    from public.automation_runs r
    join public.automations a on a.id = r.automation_id
   where r.org_id = p_org and r.finished_at >= p_from and r.finished_at < p_to
   group by a.id, a.name
   order by a.name, a.id
$$;

-- ---------------------------------------------------------------------
-- 4. The audit entry for a report sent again by the team
-- ---------------------------------------------------------------------

-- The send itself happens on the server (it needs the email key); this
-- records who asked for it, under their own name. Staff only, after
-- two-factor, with results.view for the company, and never while viewing
-- the portal as a client.
create function public.value_report_record_resend(p_org uuid, p_month date)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null
     or not (select private.is_staff())
     or not (select private.is_aal2())
     or not private.has_permission('results.view', p_org) then
    raise exception 'Not allowed to send this report' using errcode = 'insufficient_privilege';
  end if;
  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception 'Bad report month' using errcode = 'invalid_parameter_value';
  end if;
  perform private.write_audit('value_reports.resend', p_org, 'value_reports',
    p_org::text || '/' || to_char(p_month, 'YYYY-MM'), 'Sent a monthly value report again',
    jsonb_build_object('month', to_char(p_month, 'YYYY-MM')));
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Who may call which function
-- ---------------------------------------------------------------------
revoke all on function public.value_report_totals(uuid, timestamptz, timestamptz),
  public.value_report_record_resend(uuid, date) from public, anon;
grant execute on function public.value_report_totals(uuid, timestamptz, timestamptz)
  to authenticated, service_role;
-- Only a signed-in staff member can be "the person who asked".
revoke all on function public.value_report_record_resend(uuid, date) from service_role;
grant execute on function public.value_report_record_resend(uuid, date) to authenticated;

-- ---------------------------------------------------------------------
-- 6. Rights on the table. Nothing relies on defaults.
-- ---------------------------------------------------------------------
revoke all on public.value_reports from public, anon, authenticated, service_role;
-- People read (row-level security below decides which rows).
grant select on public.value_reports to authenticated;
-- The server writes: the monthly job and the team's "send again".
grant select, insert, update on public.value_reports to service_role;

-- ---------------------------------------------------------------------
-- 7. Row-level security
-- ---------------------------------------------------------------------
alter table public.value_reports enable row level security;

-- results.view reads: client Owners and Members, the assigned manager,
-- admins and superadmins.
create policy "value_reports: read" on public.value_reports for select to authenticated
  using (private.has_permission('results.view', org_id));

-- The two safety locks every table carries.
create policy "value_reports: staff need two-factor" on public.value_reports as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "value_reports: read-only while viewing as (insert)" on public.value_reports
  as restrictive for insert to authenticated
  with check ((select private.viewing_org()) is null);
create policy "value_reports: read-only while viewing as (update)" on public.value_reports
  as restrictive for update to authenticated
  using ((select private.viewing_org()) is null);
create policy "value_reports: read-only while viewing as (delete)" on public.value_reports
  as restrictive for delete to authenticated
  using ((select private.viewing_org()) is null);

-- ---------------------------------------------------------------------
-- 8. Audit entries
-- ---------------------------------------------------------------------
-- The report holds business numbers (dollar values told to a client), so
-- every write is logged. Automation names can name a person ("Jane's
-- inbox bot"), so the per-automation list is hidden in the audit log, like
-- automations.name. (time_zone is a zone name such as America/New_York.)
create trigger audit after insert or update or delete on public.value_reports
  for each row execute function private.audit_row_change();

insert into private.audit_redacted_columns (table_name, column_name) values
  ('value_reports', 'by_automation');
