-- =====================================================================
-- Permission and audit core (stage 0)
--
-- What this file sets up, in plain words:
--   1. Who people are: organizations (client or lead companies), the
--      client users in them, and the MioDio team (staff).
--   2. What each role may do: permission keys such as "billing.pay",
--      and which roles hold them.
--   3. One question asked everywhere: private.has_permission(key, org).
--   4. Row-level security (RLS): the database itself refuses any row a
--      user may not see, so a bug in a screen cannot leak data.
--   5. An audit log nobody can edit or delete, filled by triggers.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Schemas
-- ---------------------------------------------------------------------
-- "private" is never exposed through the API, so browsers cannot call
-- these helpers or read these tables directly.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1. Fixed lists the database enforces
-- ---------------------------------------------------------------------
create type public.org_status  as enum ('lead', 'client', 'past');
create type public.client_role as enum ('owner', 'member');
create type public.staff_role  as enum ('superadmin', 'admin', 'manager');
create type public.override_effect as enum ('grant', 'deny');

-- ---------------------------------------------------------------------
-- 2. Tables: people and access
-- ---------------------------------------------------------------------

-- One client or lead company. Its id (org_id) is the wall between clients.
create table public.organizations (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (length(name) between 1 and 200),
  status           public.org_status not null default 'lead',
  require_two_factor boolean not null default false,
  work_ended_at    timestamptz,               -- data retention counts from here
  last_activity_at timestamptz not null default now(),
  created_at       timestamptz not null default now()
);

-- Display details for each signed-in person.
create table public.profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text check (length(display_name) <= 120),
  job_title    text check (length(job_title) <= 120),
  updated_at   timestamptz not null default now()
);

-- Which client user belongs to which organization, as Owner or Member.
create table public.org_members (
  org_id     uuid not null references public.organizations (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  role       public.client_role not null default 'member',
  status     text not null default 'active' check (status in ('active', 'removed')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index org_members_user_idx on public.org_members (user_id);

-- The MioDio team and their role.
create table public.staff_members (
  user_id    uuid primary key references auth.users (id) on delete restrict,
  role       public.staff_role not null,
  active     boolean not null default true,
  -- Kept as text so the audit trail still names the person if the account goes.
  email      text not null,
  full_name  text not null,
  created_at timestamptz not null default now()
);

-- Which manager handles which client.
create table public.org_assignments (
  org_id        uuid not null references public.organizations (id) on delete cascade,
  staff_user_id uuid not null references public.staff_members (user_id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (org_id, staff_user_id)
);
create index org_assignments_staff_idx on public.org_assignments (staff_user_id);

-- Every permission key and a plain description of what it allows.
create table public.permissions (
  key         text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  description text not null
);

-- Which role holds which key. Roles: owner, member, lead (client side)
-- and superadmin, admin, manager (team side).
create table public.role_permissions (
  role           text not null check (role in ('owner', 'member', 'lead', 'superadmin', 'admin', 'manager')),
  permission_key text not null references public.permissions (key) on delete cascade,
  primary key (role, permission_key)
);

-- Per-person exceptions: grant or deny one key, optionally for one organization.
-- Empty at launch; a future settings screen writes here.
create table public.permission_overrides (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users (id) on delete cascade,
  org_id         uuid references public.organizations (id) on delete cascade,
  permission_key text not null references public.permissions (key) on delete cascade,
  effect         public.override_effect not null,
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index permission_overrides_user_idx on public.permission_overrides (user_id, permission_key);

-- ---------------------------------------------------------------------
-- 3. Audit log: who did what, to what, when and from where.
--    Insert-only. Nobody can change or delete an entry, superadmins and
--    the server's secret key included. Only the retention job (stage 3)
--    may remove entries older than 7 years.
-- ---------------------------------------------------------------------
create table public.audit_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor_id     uuid references auth.users (id) on delete set null,
  actor_email  text,         -- kept as text so the entry survives the account
  actor_role   text,         -- e.g. "superadmin", "owner", "server"
  org_id       uuid,         -- no foreign key: the entry outlives the organization
  action       text not null check (length(action) between 1 and 100),
  target_table text,
  target_id    text,
  summary      text not null check (length(summary) <= 500),
  ip           inet,
  user_agent   text check (length(user_agent) <= 400),
  details      jsonb not null default '{}'::jsonb
);
create index audit_log_at_idx     on public.audit_log (at desc);
create index audit_log_org_idx    on public.audit_log (org_id, at desc);
create index audit_log_actor_idx  on public.audit_log (actor_id, at desc);
create index audit_log_action_idx on public.audit_log (action, at desc);

-- ---------------------------------------------------------------------
-- 4. Helper functions (all in private, all with an empty search_path so
--    every name must be spelled out in full: a classic safety rule for
--    "security definer" functions, which run with the owner's rights).
-- ---------------------------------------------------------------------

-- Has this session passed a second factor? ("aal2" in the sign-in token)
create function private.is_aal2() returns boolean
language sql stable set search_path = ''
as $$ select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2' $$;

-- The signed-in user's active staff role, or null for non-staff.
create function private.staff_role() returns public.staff_role
language sql stable security definer set search_path = ''
as $$
  select s.role from public.staff_members s
   where s.user_id = (select auth.uid()) and s.active
$$;

-- Is the signed-in user an active team member?
create function private.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$ select (select private.staff_role()) is not null $$;

-- Admins and superadmins reach every organization.
create function private.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select private.staff_role()) in ('superadmin', 'admin'), false) $$;

-- The organizations this user may see: the ones they belong to as a client,
-- plus the ones assigned to them as a manager.
create function private.my_org_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.org_id
    from public.org_members m
   where m.user_id = (select auth.uid()) and m.status = 'active'
  union
  select a.org_id
    from public.org_assignments a
    join public.staff_members s on s.user_id = a.staff_user_id and s.active
   where a.staff_user_id = (select auth.uid());
$$;

-- Every role this user holds that applies to target_org
-- (target_org null = a team-wide action such as roles.manage).
create function private.my_roles(target_org uuid) returns setof text
language sql stable security definer set search_path = ''
as $$
  -- Client side: Owner or Member of this organization. While the organization
  -- is still a lead, its people hold the small "lead" set instead.
  select case when o.status = 'lead' then 'lead' else m.role::text end
    from public.org_members m
    join public.organizations o on o.id = m.org_id
   where target_org is not null
     and m.org_id = target_org
     and m.user_id = (select auth.uid())
     and m.status = 'active'
  union
  -- Team side: counts only after two-factor. Admins and superadmins reach every
  -- organization; managers only the ones assigned to them.
  select s.role::text
    from public.staff_members s
   where s.user_id = (select auth.uid())
     and s.active
     and (select private.is_aal2())
     and (
       target_org is null
       or s.role in ('superadmin', 'admin')
       or exists (select 1 from public.org_assignments a
                   where a.staff_user_id = s.user_id and a.org_id = target_org)
     );
$$;

-- The one question asked everywhere: may this user do perm for target_org?
--   1. A personal denial always wins.
--   2. A personal grant counts only where the user already holds a role.
--   3. Otherwise: does any of the user's roles hold the key?
create function private.has_permission(perm text, target_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  with roles as (select r from private.my_roles(target_org) as r),
  overrides as (
    select o.effect
      from public.permission_overrides o
     where o.user_id = (select auth.uid())
       and o.permission_key = perm
       and (o.org_id is null or o.org_id is not distinct from target_org)
  )
  select
    not exists (select 1 from overrides where effect = 'deny')
    and (
      (exists (select 1 from overrides where effect = 'grant') and exists (select 1 from roles))
      or exists (select 1 from public.role_permissions rp
                  join roles on roles.r = rp.role
                 where rp.permission_key = perm)
    );
$$;

-- Lets the server ask the same question for a page or action (via RPC).
-- It answers only about the signed-in user making the call.
create function public.can(perm text, target_org uuid default null) returns boolean
language sql stable set search_path = ''
as $$ select private.has_permission(perm, target_org) $$;

grant execute on function private.is_aal2(), private.staff_role(), private.is_staff(),
  private.is_admin(), private.my_org_ids(), private.my_roles(uuid),
  private.has_permission(text, uuid) to authenticated;
revoke all on function public.can(text, uuid) from public, anon;
grant execute on function public.can(text, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 5. Audit writing
-- ---------------------------------------------------------------------

-- The request's IP and device, from the headers the Supabase API passes in.
create function private.request_header(name text) returns text
language sql stable set search_path = ''
as $$
  select nullif(current_setting('request.headers', true), '')::jsonb ->> name
$$;

-- Writes one audit entry. Used by triggers and by the server function below.
create function private.write_audit(
  p_action text, p_org uuid, p_table text, p_target text, p_summary text, p_details jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_role text;
  v_ip   text := split_part(coalesce(private.request_header('x-forwarded-for'), ''), ',', 1);
begin
  -- Name the actor's role: staff role, client role in this org, or "server".
  select coalesce(
           (select s.role::text from public.staff_members s where s.user_id = v_uid),
           (select m.role::text from public.org_members m where m.user_id = v_uid and m.org_id = p_org),
           case when v_uid is null then 'server' else 'user' end)
    into v_role;

  insert into public.audit_log
    (actor_id, actor_email, actor_role, org_id, action, target_table, target_id,
     summary, ip, user_agent, details)
  values
    (v_uid, (select auth.jwt() ->> 'email'), v_role, p_org, p_action, p_table, p_target,
     left(p_summary, 500),
     case when v_ip ~ '^[0-9a-fA-F.:]+$' then v_ip::inet end,
     left(private.request_header('user-agent'), 400),
     coalesce(p_details, '{}'::jsonb));
end;
$$;

-- Trigger: every insert, update or delete on an audited table writes an entry
-- with the changed columns (before and after).
create function private.audit_row_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_org uuid;
  v_id  text;
begin
  -- organizations use "id" as their org; every other table carries org_id.
  v_org := case when tg_table_name = 'organizations' then (v_row ->> 'id')::uuid
                else (v_row ->> 'org_id')::uuid end;
  v_id  := coalesce(v_row ->> 'id', v_row ->> 'user_id', v_row ->> 'key');
  perform private.write_audit(
    tg_table_name || '.' || lower(tg_op),
    v_org, tg_table_name, v_id,
    initcap(lower(tg_op)) || ' on ' || tg_table_name,
    jsonb_build_object('old', v_old, 'new', v_new));
  return null;   -- after-trigger: the return value is ignored
end;
$$;

-- Server-only: record events that are not row changes (sign-ins, failed
-- sign-ins, Stripe webhooks, exports). Only the secret key may call it.
create function public.log_audit_event(
  p_action text, p_org uuid, p_target_table text, p_target_id text,
  p_summary text, p_details jsonb default '{}'::jsonb
) returns void
language sql security definer set search_path = ''
as $$ select private.write_audit(p_action, p_org, p_target_table, p_target_id, p_summary, p_details) $$;
revoke all on function public.log_audit_event(text, uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.log_audit_event(text, uuid, text, text, text, jsonb) to service_role;

-- Blocks any change or removal of an audit entry. The retention job will
-- set "app.retention_delete" for its own transaction only (stage 3).
create function private.audit_log_immutable() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.retention_delete', true) = 'on'
     and old.at < now() - interval '7 years' then
    return old;
  end if;
  raise exception 'audit_log entries can never be changed or deleted'
    using errcode = 'insufficient_privilege';
end;
$$;
create trigger audit_log_no_update before update on public.audit_log
  for each row execute function private.audit_log_immutable();
create trigger audit_log_no_delete before delete on public.audit_log
  for each row execute function private.audit_log_immutable();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function private.audit_log_immutable();

-- Attach the change trigger to every table in this file that holds access data.
create trigger audit after insert or update or delete on public.organizations
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.org_members
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.staff_members
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.org_assignments
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.permission_overrides
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------
-- 6. Safety rules enforced by the database
-- ---------------------------------------------------------------------

-- At least two active superadmins, so one can always reset the other.
-- (While the team is being set up, with fewer than two, this does not block.)
create function private.keep_two_superadmins() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  before_count int;
  after_count  int;
begin
  select count(*) into after_count from public.staff_members
   where role = 'superadmin' and active;
  -- Rows as they were before this statement: add back what was removed or changed.
  before_count := after_count
    + case when tg_op in ('UPDATE', 'DELETE') and old.role = 'superadmin' and old.active then 1 else 0 end
    - case when tg_op = 'UPDATE' and new.role = 'superadmin' and new.active then 1 else 0 end;
  if before_count >= 2 and after_count < 2 then
    raise exception 'The portal must always keep at least two active superadmins'
      using errcode = 'check_violation';
  end if;
  return null;
end;
$$;
create trigger keep_two_superadmins after update or delete on public.staff_members
  for each row execute function private.keep_two_superadmins();

-- An organization always keeps at least one active Owner.
create function private.keep_an_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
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
create trigger keep_an_owner after update or delete on public.org_members
  for each row execute function private.keep_an_owner();

-- ---------------------------------------------------------------------
-- 7. Rights: grant only what each table needs. Nothing relies on defaults.
-- ---------------------------------------------------------------------
revoke all on public.organizations, public.profiles, public.org_members,
  public.staff_members, public.org_assignments, public.permissions,
  public.role_permissions, public.permission_overrides, public.audit_log
  from public, anon, authenticated, service_role;

grant select, insert, update on public.organizations        to authenticated;
grant select, insert, update on public.profiles             to authenticated;
grant select, insert, update, delete on public.org_members  to authenticated;
grant select, insert, update on public.staff_members        to authenticated;
grant select, insert, delete on public.org_assignments      to authenticated;
grant select on public.permissions, public.role_permissions to authenticated;
grant select, insert, delete on public.permission_overrides to authenticated;
grant select on public.audit_log                            to authenticated;

-- The server's secret key (service_role) skips RLS, so it gets only the rights
-- it needs, and none at all to change the audit log.
grant select, insert, update on public.organizations, public.profiles,
  public.org_members, public.staff_members to service_role;
grant select, insert, delete on public.org_assignments, public.permission_overrides to service_role;
grant select on public.permissions, public.role_permissions, public.audit_log to service_role;

-- ---------------------------------------------------------------------
-- 8. Row-level security policies
-- ---------------------------------------------------------------------
alter table public.organizations        enable row level security;
alter table public.profiles             enable row level security;
alter table public.org_members          enable row level security;
alter table public.staff_members        enable row level security;
alter table public.org_assignments      enable row level security;
alter table public.permissions          enable row level security;
alter table public.role_permissions     enable row level security;
alter table public.permission_overrides enable row level security;
alter table public.audit_log            enable row level security;

-- organizations: read your own (or all, for admins); change needs org.settings;
-- creating a client needs clients.manage.
create policy "organizations: read" on public.organizations for select to authenticated
  using (id in (select private.my_org_ids()) or (select private.is_admin()));
create policy "organizations: edit" on public.organizations for update to authenticated
  using (private.has_permission('org.settings', id))
  with check (private.has_permission('org.settings', id));
create policy "organizations: create" on public.organizations for insert to authenticated
  with check ((select private.has_permission('clients.manage', null)));

-- profiles: your own, people who share an organization with you, and staff.
create policy "profiles: read" on public.profiles for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.is_staff())
    or exists (select 1 from public.org_members m
                where m.user_id = profiles.user_id and m.status = 'active'
                  and m.org_id in (select private.my_org_ids()))
  );
create policy "profiles: write own" on public.profiles for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "profiles: edit own" on public.profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- org_members: read within your organizations; changes need org.manage_members.
create policy "org members: read" on public.org_members for select to authenticated
  using (org_id in (select private.my_org_ids()) or (select private.is_admin()));
create policy "org members: add" on public.org_members for insert to authenticated
  with check (private.has_permission('org.manage_members', org_id));
create policy "org members: change" on public.org_members for update to authenticated
  using (private.has_permission('org.manage_members', org_id))
  with check (private.has_permission('org.manage_members', org_id));
create policy "org members: remove" on public.org_members for delete to authenticated
  using (private.has_permission('org.manage_members', org_id));

-- staff_members: staff read; only roles.manage (superadmins) change.
create policy "staff: read" on public.staff_members for select to authenticated
  using ((select private.is_staff()));
create policy "staff: add" on public.staff_members for insert to authenticated
  with check ((select private.has_permission('roles.manage', null)));
create policy "staff: change" on public.staff_members for update to authenticated
  using ((select private.has_permission('roles.manage', null)))
  with check ((select private.has_permission('roles.manage', null)));

-- org_assignments: staff read; clients.manage changes.
create policy "assignments: read" on public.org_assignments for select to authenticated
  using ((select private.is_staff()));
create policy "assignments: add" on public.org_assignments for insert to authenticated
  with check ((select private.has_permission('clients.manage', null)));
create policy "assignments: remove" on public.org_assignments for delete to authenticated
  using ((select private.has_permission('clients.manage', null)));

-- permissions and role_permissions: any signed-in user reads; migrations write.
create policy "permissions: read" on public.permissions for select to authenticated using (true);
create policy "role permissions: read" on public.role_permissions for select to authenticated using (true);

-- permission_overrides: staff read; roles.manage changes.
create policy "overrides: read" on public.permission_overrides for select to authenticated
  using ((select private.is_staff()));
create policy "overrides: add" on public.permission_overrides for insert to authenticated
  with check ((select private.has_permission('roles.manage', null)));
create policy "overrides: remove" on public.permission_overrides for delete to authenticated
  using ((select private.has_permission('roles.manage', null)));

-- audit_log: audit.view reads. No insert, update or delete policy at all.
create policy "audit: read" on public.audit_log for select to authenticated
  using ((select private.has_permission('audit.view', null)));

-- Extra lock on every table: staff see and change nothing until this session
-- has passed two-factor. "Restrictive" means it is added on top of the rest.
do $$
declare t text;
begin
  foreach t in array array['organizations', 'profiles', 'org_members', 'staff_members',
    'org_assignments', 'permissions', 'role_permissions', 'permission_overrides', 'audit_log']
  loop
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 9. Permission keys at launch (from the plan's Build spec)
-- ---------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('org.view', 'See the organization, its projects and status'),
  ('org.manage_members', 'Invite or remove teammates, switch Owner and Member'),
  ('org.settings', 'Edit the company profile, require two-factor'),
  ('approvals.view', 'Read approval items'),
  ('approvals.comment', 'Comment on approval items'),
  ('approvals.decide', 'Approve or request changes'),
  ('approvals.request', 'Send an item for approval, post a new version'),
  ('messages.use', 'Read and send messages'),
  ('messages.internal_notes', 'Write and read staff-only notes in a thread'),
  ('files.use', 'See and upload files'),
  ('files.delete', 'Delete any file'),
  ('vault.add', 'Add or replace a credential'),
  ('vault.reveal', 'See a stored secret, with a reason and fresh two-factor'),
  ('vault.delete', 'Delete a credential'),
  ('vault.view_log', 'See who opened which credential and why'),
  ('billing.view', 'See invoices, receipts and the care plan'),
  ('billing.pay', 'Pay an invoice'),
  ('billing.manage_methods', 'Add or remove cards and bank accounts'),
  ('billing.manage_plan', 'Start, change or cancel a care plan'),
  ('quotes.accept', 'Accept a quote'),
  ('contracts.sign', 'Sign a contract for the company'),
  ('newwork.request', 'Start a new work request'),
  ('results.view', 'See run logs, value reports and dashboards'),
  ('referrals.share', 'Get and share the client referral link, register a lead'),
  ('referrals.payout_choice', 'Choose credit or cash for the company''s referral rewards'),
  ('projects.manage', 'Create and edit projects, milestones, automations'),
  ('clients.manage', 'Create clients, assign managers, archive'),
  ('crm.manage', 'Work the lead pipeline, approve or decline a held Clarity Session'),
  ('quotes.draft', 'Edit a quote before it is sent'),
  ('quotes.approve_send', 'Approve an AI-drafted quote and send it'),
  ('invoices.manage', 'Create, send or void invoices, record an offline payment'),
  ('refunds.issue', 'Refund a payment'),
  ('content.manage', 'Help center, toolkit, contract templates, newsletter'),
  ('affiliates.manage', 'Approve, pause and remove partners, set who referred a lead'),
  ('rewards.manage', 'Set default and custom referral rewards'),
  ('payouts.approve', 'Approve or hold a referral payout'),
  ('settings.manage', 'Reminder timing, branding, feature switches'),
  ('ops.view', 'Ops dashboard with revenue'),
  ('audit.view', 'Search the audit log'),
  ('offers.manage', 'Edit the offer catalog and prices'),
  ('billing.settings', 'Stripe connection, tax and payout rules'),
  ('roles.manage', 'Invite staff, change staff roles, set per-person permissions'),
  ('llm.manage', 'Add AI providers and keys, pick models, set the spending cap'),
  ('impersonate.view_as', 'View the portal as a client, read-only and logged'),
  ('retention.manage', 'Change how long data is kept, set or lift a deletion hold'),
  ('data.export', 'Build and download an export of one company''s data'),
  -- Lead set: see their saved plan and the toolkit, message the team, book and buy.
  ('plan.view', 'See the saved Live plan'),
  ('toolkit.view', 'See the toolkit'),
  ('sessions.book', 'Book a Clarity Session'),
  ('offers.buy', 'Buy an offer online');

-- Who holds what. Each line: a key and the roles that hold it.
insert into public.role_permissions (role, permission_key)
select r, k from (values
  ('org.view',               '{owner,member,manager,admin,superadmin,lead}'),
  ('org.manage_members',     '{owner,manager,admin,superadmin}'),
  ('org.settings',           '{owner,admin,superadmin}'),
  ('approvals.view',         '{owner,member,manager,admin,superadmin}'),
  ('approvals.comment',      '{owner,member,manager,admin,superadmin}'),
  ('approvals.decide',       '{owner,member}'),           -- staff never approve for a client
  ('approvals.request',      '{manager,admin,superadmin}'),
  ('messages.use',           '{owner,member,manager,admin,superadmin,lead}'),
  ('messages.internal_notes','{manager,admin,superadmin}'),
  ('files.use',              '{owner,member,manager,admin,superadmin}'),
  ('files.delete',           '{owner,manager,admin,superadmin}'),
  ('vault.add',              '{owner,member,manager,admin,superadmin}'),
  ('vault.reveal',           '{manager,admin,superadmin}'), -- never shown back to a client
  ('vault.delete',           '{owner,admin,superadmin}'),
  ('vault.view_log',         '{owner,manager,admin,superadmin}'),
  ('billing.view',           '{owner,member,manager,admin,superadmin}'),
  ('billing.pay',            '{owner}'),
  ('billing.manage_methods', '{owner}'),
  ('billing.manage_plan',    '{owner,admin,superadmin}'),
  ('quotes.accept',          '{owner}'),
  ('contracts.sign',         '{owner}'),
  ('newwork.request',        '{owner,member}'),
  ('results.view',           '{owner,member,manager,admin,superadmin}'),
  ('referrals.share',        '{owner,member}'),
  ('referrals.payout_choice','{owner}'),
  ('projects.manage',        '{manager,admin,superadmin}'),
  ('clients.manage',         '{admin,superadmin}'),
  ('crm.manage',             '{manager,admin,superadmin}'),
  ('quotes.draft',           '{manager,admin,superadmin}'),
  ('quotes.approve_send',    '{admin,superadmin}'),
  ('invoices.manage',        '{admin,superadmin}'),
  ('refunds.issue',          '{admin,superadmin}'),
  ('content.manage',         '{admin,superadmin}'),
  ('affiliates.manage',      '{admin,superadmin}'),
  ('rewards.manage',         '{superadmin}'),
  ('payouts.approve',        '{superadmin}'),
  ('settings.manage',        '{admin,superadmin}'),
  ('ops.view',               '{admin,superadmin}'),
  ('audit.view',             '{admin,superadmin}'),
  ('offers.manage',          '{superadmin}'),
  ('billing.settings',       '{superadmin}'),
  ('roles.manage',           '{superadmin}'),
  ('llm.manage',             '{superadmin}'),
  ('impersonate.view_as',    '{superadmin}'),
  ('retention.manage',       '{superadmin}'),
  ('data.export',            '{owner,admin,superadmin}'),
  ('plan.view',              '{lead,owner,member}'),
  ('toolkit.view',           '{lead,owner,member,manager,admin,superadmin}'),
  ('sessions.book',          '{lead,owner,member}'),
  ('offers.buy',             '{lead,owner}')
) as v(k, roles), unnest(roles::text[]) as r;
