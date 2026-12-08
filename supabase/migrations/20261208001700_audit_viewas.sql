-- =====================================================================
-- Audit log screen and view as client: three small server functions
--
-- The tables already exist (audit_log in 20261208000100 and 000700,
-- impersonation_sessions in 20261208000200). This file adds only what the
-- new screens need and the database must check itself:
--
--   1. public.view_as_current()      "Which view-as session is this request
--                                     in?" The banner and the portal's page
--                                     guard ask this on every page while a
--                                     superadmin views as a client.
--   2. public.log_view_as_page(path) The plan says every page opened while
--                                     viewing as a client is logged. Writes
--                                     an audit entry "view_as.page".
--   3. public.record_audit_export()  Writes the audit entry "audit.export"
--                                     when someone downloads the audit log
--                                     as a CSV file, in that person's name.
--
-- No new tables, so no new row-level security policies. The client Owner's
-- transparency page (/account/access) needs no change either: the Owner can
-- already read their company's view-as sessions (policy "view-as sessions:
-- read", 000200) and who opened their saved logins (policy
-- "vault_access_log: read", 000800). tests/db/audit-viewas.test.ts checks
-- both for every sample role.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The live view-as session of this request
-- ---------------------------------------------------------------------
-- Returns one row when the request carries an "x-view-as" header naming a
-- session that private.viewing_org() accepts (the caller's own session,
-- not ended, not past its 30 minutes, and the caller passed two-factor).
-- Returns no row in every other case, for everyone. It shows only what the
-- superadmin typed or chose themselves (company, reason, times).
create function public.view_as_current()
returns table (
  session_id      uuid,
  org_id          uuid,
  org_name        text,
  superadmin_name text,
  reason          text,
  started_at      timestamptz,
  expires_at      timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select s.id, s.org_id, o.name, s.superadmin_name, s.reason, s.started_at, s.expires_at
    from public.impersonation_sessions s
    left join public.organizations o on o.id = s.org_id
   -- viewing_org() is null unless the header names a live session of this
   -- user, so this matches nothing for anyone else.
   where s.org_id = (select private.viewing_org())
     and s.id = (case when coalesce(private.request_header('x-view-as'), '') ~ '^[0-9a-fA-F-]{36}$'
                      then private.request_header('x-view-as')::uuid end)
$$;

-- ---------------------------------------------------------------------
-- 2. A page opened while viewing as a client
-- ---------------------------------------------------------------------
-- Only works inside a live view-as session; anyone else is refused. The
-- path is the page address without the query string ("/projects/<id>").
-- It holds no personal data: only fixed section names and ids.
create function public.log_view_as_page(p_path text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid := (select private.viewing_org());
begin
  if v_org is null then
    raise exception 'Not viewing as a client' using errcode = 'insufficient_privilege';
  end if;
  -- Letters, digits, slashes, dashes and underscores only, at most 200.
  if p_path is null or p_path !~ '^/[A-Za-z0-9/_-]{0,199}$' then
    raise exception 'Not a page address' using errcode = 'check_violation';
  end if;
  perform private.write_audit(
    'view_as.page', v_org, 'impersonation_sessions', private.request_header('x-view-as'),
    'Opened ' || p_path || ' while viewing as client',
    jsonb_build_object('path', p_path));
end;
$$;

-- ---------------------------------------------------------------------
-- 3. "Someone exported the audit log"
-- ---------------------------------------------------------------------
-- The export itself is a normal read (audit.view decides which rows come
-- back). This records it, in the exporter's own name, with the filters used
-- and the number of rows. Filters whose name matches the personal-data rule
-- of 20261208000700 (for example "person_email") are stored as
-- "[redacted]", so a client's email typed into the filter never reaches the
-- 7-year log.
create function public.record_audit_export(p_filters jsonb, p_rows integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_filters jsonb := '{}'::jsonb;
  v_item    record;
begin
  -- audit.view: admins and superadmins, after two-factor, not while viewing
  -- as a client (has_permission already says no then).
  if not private.has_permission('audit.view', null) then
    raise exception 'Not allowed to export the audit log' using errcode = 'insufficient_privilege';
  end if;
  if p_rows is null or p_rows < 0 then
    raise exception 'Row count must be zero or more' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_filters) = 'object' then
    for v_item in select key, value from jsonb_each(p_filters) loop
      v_filters := v_filters || jsonb_build_object(v_item.key,
        case when private.audit_column_redacted('', v_item.key) and jsonb_typeof(v_item.value) <> 'null'
             then to_jsonb('[redacted]'::text) else v_item.value end);
    end loop;
  end if;
  perform private.write_audit(
    'audit.export', null, 'audit_log', null,
    'Exported ' || p_rows || ' audit log entries to CSV',
    jsonb_build_object('filters', v_filters, 'rows', p_rows));
end;
$$;

-- Who may call them: signed-in people only (each function checks the rest).
revoke all on function public.view_as_current(), public.log_view_as_page(text),
  public.record_audit_export(jsonb, integer) from public, anon;
grant execute on function public.view_as_current(), public.log_view_as_page(text),
  public.record_audit_export(jsonb, integer) to authenticated;
