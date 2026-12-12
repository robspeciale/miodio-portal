-- =====================================================================
-- Who may change which column of a client company (public.organizations)
--
-- Before: anyone with "org.settings" (a client Owner, for example) could
-- change EVERY column of their own company through the data API, including
-- its status (lead, client, past) and last_activity_at, which drive billing
-- views and the data-retention clocks.
-- Now:
--   * signed-in people can only touch three columns at all: name,
--     require_two_factor and status (column-level grant);
--   * status changes also need "clients.manage" (admins and superadmins),
--     checked by a trigger, so an Owner can rename the company and switch
--     on required two-factor, nothing more;
--   * last_activity_at and work_ended_at are set only by the database's own
--     functions (which run as the owner and are not limited by this grant).
-- =====================================================================

-- 1. Column-level rights: drop the whole-row update, give back three columns.
revoke update on public.organizations from authenticated;
grant update (name, require_two_factor, status) on public.organizations to authenticated;

-- 2. Status needs clients.manage. Runs for every update made by a signed-in
--    person; the database's own functions run as the owner (current_user is
--    not "authenticated"), so archive_organization and the lead sign-up keep
--    working.
create function private.org_status_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and new.status is distinct from old.status
     and not private.has_permission('clients.manage', null) then
    raise exception 'Only the team can change a company''s status'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
revoke all on function private.org_status_guard() from public, anon, authenticated, service_role;

create trigger org_status_guard before update on public.organizations
  for each row execute function private.org_status_guard();
