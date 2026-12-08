-- =====================================================================
-- Alerts: who hears about an event
--
-- The portal now tells people when something happens (a new item to
-- approve, a reply, a held Clarity Session, a saved login opened by the
-- team...). The server's notify() writes the alert (migration
-- 20261208000900); THIS file answers the question before it: who should get
-- it? The rule (Build spec, flow 9, and the plan's access table): never alert
-- someone who could not open the thing the alert points to.
--
-- What this file adds (functions only, no new tables):
--   1. private.user_has_permission(user, key, org)
--        The same question as private.has_permission, asked about ANOTHER
--        person (has_permission always asks about the signed-in one). Same
--        roles, same per-person grants and denials. It leaves out the two
--        things that belong to a live sign-in (two-factor and "viewing as"),
--        because an alert waits in the list until the person signs in.
--   2. public.alert_audience(org, audience, keys)
--        The people of one company who should hear about an event there:
--        "client"   its active people (Owners and Members, or the lead set),
--        "owners"   only its active Owners,
--        "managers" the active team members assigned to it,
--        each kept only if they hold at least one of the permission keys
--        for that company.
--   3. public.alert_booking_recipient(booking)
--        The team member who hears about a held Clarity Session: the owner
--        of the lead's deal, or else the session's host (flow 1 and
--        "stage 1: a held booking alerts the deal's owner").
--   4. public.alert_invite_recipient(invitation)
--        The person who sent an invitation that was just accepted, if they
--        may still invite people there.
--
-- Only the server (service_role) may call 2 to 4: they say who belongs to
-- which company, which signed-in people must not learn this way. The server
-- code that uses them is src/lib/alerts/recipients.ts; the tests are
-- tests/db/alerts.test.ts.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Does this person hold this permission for this company?
-- ---------------------------------------------------------------------
-- Mirrors private.my_roles + private.has_permission (20261208000100 and
-- 20261208000200). tests/db/alerts.test.ts checks that both give the same
-- answer for every sample account, so the two cannot drift apart unnoticed.
create function private.user_has_permission(p_user uuid, p_perm text, p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  with roles as (
    -- Client side: Owner or Member of this company (the "lead" set while it is a lead).
    select case when o.status = 'lead' then 'lead' else m.role::text end as r
      from public.org_members m
      join public.organizations o on o.id = m.org_id
     where p_org is not null and m.org_id = p_org and m.user_id = p_user and m.status = 'active'
    union
    -- Team side: admins and superadmins reach every company; managers only
    -- the ones assigned to them.
    select s.role::text
      from public.staff_members s
     where s.user_id = p_user and s.active
       and (p_org is null
            or s.role in ('superadmin', 'admin')
            or exists (select 1 from public.org_assignments a
                        where a.staff_user_id = s.user_id and a.org_id = p_org))
  ),
  overrides as (
    select o.effect from public.permission_overrides o
     where o.user_id = p_user and o.permission_key = p_perm
       and (o.org_id is null or o.org_id is not distinct from p_org)
  )
  select p_user is not null
     and not exists (select 1 from overrides where effect = 'deny')
     and ((exists (select 1 from overrides where effect = 'grant') and exists (select 1 from roles))
          or exists (select 1 from public.role_permissions rp join roles on roles.r = rp.role
                      where rp.permission_key = p_perm));
$$;

-- ---------------------------------------------------------------------
-- 2. The people of one company who should hear about an event there
-- ---------------------------------------------------------------------
create function public.alert_audience(p_org uuid, p_audience text, p_perms text[])
returns table (user_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_org is null or p_audience not in ('client', 'owners', 'managers')
     or coalesce(cardinality(p_perms), 0) = 0 then
    raise exception 'Bad alert audience' using errcode = 'invalid_parameter_value';
  end if;
  return query
    select distinct people.uid
      from (
        -- The company's own people: these are exactly the rows the "Org"
        -- read rule (private.my_org_ids) lets them read.
        select m.user_id as uid
          from public.org_members m
         where m.org_id = p_org and m.status = 'active'
           and (p_audience = 'client' or (p_audience = 'owners' and m.role = 'owner'))
        union
        -- Its assigned managers (only active team members count).
        select a.staff_user_id
          from public.org_assignments a
          join public.staff_members s on s.user_id = a.staff_user_id and s.active
         where a.org_id = p_org and p_audience = 'managers'
      ) people
     where exists (select 1 from unnest(p_perms) k
                    where private.user_has_permission(people.uid, k, p_org));
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Who hears about a held Clarity Session
-- ---------------------------------------------------------------------
-- The owner of the lead's deal, when they can still read the deal (the
-- "deals: read" rule: crm.manage for that company, or for the whole team as
-- its owner). Otherwise the session's host, when still on the team (the
-- "bookings: read" rule lets a host read their own sessions). Otherwise
-- nobody: the note on the deal (capture_record_booking) still records it.
create function public.alert_booking_recipient(p_booking uuid) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_booking public.bookings%rowtype;
  v_owner   uuid;
begin
  select * into v_booking from public.bookings where id = p_booking;
  if not found or v_booking.status <> 'held' then
    return null;
  end if;
  if v_booking.org_id is not null then
    select d.owner_id into v_owner from public.deals d where d.id = private.capture_deal_for(v_booking.org_id);
    if v_owner is not null and (private.user_has_permission(v_owner, 'crm.manage', v_booking.org_id)
                                or private.user_has_permission(v_owner, 'crm.manage', null)) then
      return v_owner;
    end if;
  end if;
  if exists (select 1 from public.staff_members s where s.user_id = v_booking.host_id and s.active) then
    return v_booking.host_id;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Who hears that an invitation was accepted
-- ---------------------------------------------------------------------
-- The person who sent it, once it is accepted, and only while they may
-- still invite people there (org.manage_members for a company invite,
-- roles.manage for a team invite): someone who has since left the company
-- or the team hears nothing. is_staff tells the server which page to link.
create function public.alert_invite_recipient(p_invitation uuid)
returns table (user_id uuid, org_id uuid, is_staff boolean)
language sql stable security definer set search_path = ''
as $$
  select i.invited_by, i.org_id,
         exists (select 1 from public.staff_members s where s.user_id = i.invited_by and s.active)
    from public.invitations i
   where i.id = p_invitation
     and i.accepted_at is not null
     and i.invited_by is not null
     and i.invited_by is distinct from i.accepted_by
     and case when i.org_id is null then private.user_has_permission(i.invited_by, 'roles.manage', null)
              else private.user_has_permission(i.invited_by, 'org.manage_members', i.org_id) end
$$;

-- ---------------------------------------------------------------------
-- 5. Rights: only the server. The private helper is for these functions
--    alone (they run as the owner), so nobody else may call it.
-- ---------------------------------------------------------------------
revoke all on function private.user_has_permission(uuid, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.alert_audience(uuid, text, text[]),
  public.alert_booking_recipient(uuid), public.alert_invite_recipient(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.alert_audience(uuid, text, text[]),
  public.alert_booking_recipient(uuid), public.alert_invite_recipient(uuid)
  to service_role;
