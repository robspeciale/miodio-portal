-- =====================================================================
-- Stage 3 security review fixes (docs/security-review.md)
--
-- Two database holes found in the review, both closed here. Older
-- migrations are deployed and are never edited, so the fixes come as new
-- rules on top.
--
-- 1. A team member could make themselves a client's Owner (finding H-1).
--    Managers hold "org.manage_members" for the clients they are assigned
--    to, and admins hold it for every client. That right lets them add rows
--    to public.org_members directly (and an invitation they send to their
--    own address does the same when they accept it). A staff user with an
--    org_members row gets the CLIENT's role as well as their team role
--    (private.my_roles adds both), so a manager could add themselves as
--    "owner" and then sign the client's agreements, accept quotes, pay
--    invoices and choose cash payouts in the client's name, and keep seeing
--    the client after being unassigned. An Owner could also re-point an
--    existing membership row at another person or company, because every
--    column of org_members could be updated.
--    Fix: (a) a trigger refuses an active membership for anyone who is an
--    active team member, whoever writes it (a person, an invitation, the
--    server); (b) signed-in people may update only a membership's role and
--    status, never which person or company it is for.
--
-- 2. An admin could undo superadmin-only settings (finding M-1).
--    Admins hold "settings.manage", which lets them update public.settings.
--    The guards on the rows only superadmins may change ("referrals",
--    "retention", "billing", "sales_tax_enabled") look at the NEW key only,
--    so an admin could RENAME such a row (update ... set key = 'x'). The
--    portal then falls back to its built-in defaults: for example a payout
--    approval limit the superadmins had lowered would silently go back to
--    $500. Fix: signed-in people may update only a setting's value; the key
--    (and the description) never change from outside a migration.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1a. No client membership for an active team member
-- ---------------------------------------------------------------------

-- Runs before a membership is added or changed. "Active" memberships only:
-- a removed row (status 'removed') may stay as history.
create function private.org_members_no_staff() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'active'
     and exists (select 1 from public.staff_members s where s.user_id = new.user_id and s.active) then
    raise exception 'A team member cannot be a member of a client company'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
-- Only the trigger calls it.
revoke all on function private.org_members_no_staff() from public, anon, authenticated, service_role;

create trigger org_members_no_staff before insert or update on public.org_members
  for each row execute function private.org_members_no_staff();


-- ---------------------------------------------------------------------
-- 1b. A membership's person and company never change from the API
-- ---------------------------------------------------------------------

-- Before: update on every column. After: role and status only (making
-- someone an Owner or a Member, or removing them). The server's key keeps
-- its rights; the database functions run as the owner and are not affected.
revoke update on public.org_members from authenticated;
grant update (role, status) on public.org_members to authenticated;


-- ---------------------------------------------------------------------
-- 2. A setting's key never changes from the API
-- ---------------------------------------------------------------------

-- Before: update on every column. After: the value only. The guards on the
-- superadmin-only rows then always see the row's real key.
revoke update on public.settings from authenticated;
grant update (value) on public.settings to authenticated;
