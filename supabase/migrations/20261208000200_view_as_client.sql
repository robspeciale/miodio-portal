-- =====================================================================
-- View as client (stage 0 proof 3)
--
-- A superadmin can see the portal exactly as one client's Owner sees it,
-- to help with a problem. The DATABASE enforces the rules:
--   * Only holders of impersonate.view_as (superadmins) can start one,
--     after two-factor, and they must give a reason.
--   * A session lasts 30 minutes at most.
--   * While it is active, the superadmin sees only that one client, sees it
--     the way the client does (no staff-only notes), and cannot change
--     anything anywhere: every insert, update and delete is refused.
--   * Each session is recorded, and the client's Owner can see it.
--
-- How a request says "I am viewing as": the portal sends the session id in
-- an "x-view-as" header. The database checks that the session belongs to the
-- signed-in user, has not ended or expired, and that the user still passed
-- two-factor. A made-up or someone else's id simply does nothing.
-- =====================================================================

create table public.impersonation_sessions (
  id            uuid primary key default gen_random_uuid(),
  superadmin_id uuid references auth.users (id) on delete set null,
  superadmin_name text not null,      -- kept as text so the record outlives the account
  org_id        uuid not null,        -- no foreign key: the record outlives the company
  reason        text not null check (length(reason) between 10 and 500),
  started_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 minutes',
  ended_at      timestamptz
);
create index impersonation_sessions_org_idx on public.impersonation_sessions (org_id, started_at desc);

-- The organization the current request is viewing as, or null.
create function private.viewing_org() returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.org_id
    from public.impersonation_sessions s
    join public.staff_members m on m.user_id = s.superadmin_id and m.active
   where s.id = (
           case when coalesce(private.request_header('x-view-as'), '')
                     ~ '^[0-9a-fA-F-]{36}$'
                then private.request_header('x-view-as')::uuid end)
     and s.superadmin_id = (select auth.uid())
     and s.ended_at is null
     and s.expires_at > now()
     and (select private.is_aal2())
$$;
grant execute on function private.viewing_org() to authenticated;

-- While viewing, the user is treated as that client's Owner and nothing else.
create or replace function private.staff_role() returns public.staff_role
language sql stable security definer set search_path = ''
as $$
  select s.role from public.staff_members s
   where s.user_id = (select auth.uid()) and s.active
     and (select private.viewing_org()) is null
$$;

create or replace function private.my_org_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select v from (select private.viewing_org() as v) x where v is not null
  union
  select m.org_id
    from public.org_members m
   where (select private.viewing_org()) is null
     and m.user_id = (select auth.uid()) and m.status = 'active'
  union
  select a.org_id
    from public.org_assignments a
    join public.staff_members s on s.user_id = a.staff_user_id and s.active
   where (select private.viewing_org()) is null
     and a.staff_user_id = (select auth.uid());
$$;

create or replace function private.my_roles(target_org uuid) returns setof text
language sql stable security definer set search_path = ''
as $$
  -- Viewing as a client: the Owner's view of that one organization.
  select 'owner'::text
   where (select private.viewing_org()) is not null
     and target_org = (select private.viewing_org())
  union
  select case when o.status = 'lead' then 'lead' else m.role::text end
    from public.org_members m
    join public.organizations o on o.id = m.org_id
   where (select private.viewing_org()) is null
     and target_org is not null
     and m.org_id = target_org
     and m.user_id = (select auth.uid())
     and m.status = 'active'
  union
  select s.role::text
    from public.staff_members s
   where (select private.viewing_org()) is null
     and s.user_id = (select auth.uid())
     and s.active
     and (select private.is_aal2())
     and (
       target_org is null
       or s.role in ('superadmin', 'admin')
       or exists (select 1 from public.org_assignments a
                   where a.staff_user_id = s.user_id and a.org_id = target_org)
     );
$$;

-- Starts a session. Returns its id, which the portal sends as "x-view-as".
create function public.start_view_as(p_org uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.has_permission('impersonate.view_as', null) then
    raise exception 'Not allowed to view as a client' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'No such organization' using errcode = 'no_data_found';
  end if;
  insert into public.impersonation_sessions (superadmin_id, superadmin_name, org_id, reason)
  values ((select auth.uid()),
          (select full_name from public.staff_members where user_id = (select auth.uid())),
          p_org, p_reason)
  returning id into v_id;
  perform private.write_audit('view_as.start', p_org, 'impersonation_sessions', v_id::text,
                              'Started viewing as client', jsonb_build_object('reason', p_reason));
  return v_id;
end;
$$;

-- Ends a session early (it also ends by itself after 30 minutes).
create function public.end_view_as(p_session uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid;
begin
  update public.impersonation_sessions
     set ended_at = now()
   where id = p_session and superadmin_id = (select auth.uid()) and ended_at is null
  returning org_id into v_org;
  if v_org is not null then
    perform private.write_audit('view_as.end', v_org, 'impersonation_sessions', p_session::text,
                                'Stopped viewing as client', '{}'::jsonb);
  end if;
end;
$$;

revoke all on function public.start_view_as(uuid, text), public.end_view_as(uuid) from public, anon;
grant execute on function public.start_view_as(uuid, text), public.end_view_as(uuid) to authenticated;

-- Rights and policies for the session record.
revoke all on public.impersonation_sessions from public, anon, authenticated, service_role;
grant select on public.impersonation_sessions to authenticated, service_role;
alter table public.impersonation_sessions enable row level security;

-- Read: audit.view, and the client's Owner for their own company.
create policy "view-as sessions: read" on public.impersonation_sessions for select to authenticated
  using (
    (select private.has_permission('audit.view', null))
    or private.has_permission('org.settings', org_id) and exists (
      select 1 from public.org_members m
       where m.org_id = impersonation_sessions.org_id and m.user_id = (select auth.uid())
         and m.role = 'owner' and m.status = 'active')
  );

-- Read-only while viewing: every insert, update and delete on every table is
-- refused when the request carries an active view-as session.
do $$
declare t text;
begin
  foreach t in array array['organizations', 'profiles', 'org_members', 'staff_members',
    'org_assignments', 'permissions', 'role_permissions', 'permission_overrides', 'audit_log',
    'impersonation_sessions']
  loop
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

-- The two-factor lock also covers the session record.
create policy "impersonation_sessions: staff need two-factor" on public.impersonation_sessions
  as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
