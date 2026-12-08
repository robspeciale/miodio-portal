-- =====================================================================
-- Audit log privacy, and a client IP address we can stand behind
-- (docs/professional-review.md, items 4 and 5)
--
-- Part 1. What a row-change audit entry keeps.
--   Before: every insert, update or delete copied the WHOLE row, before and
--   after, into public.audit_log.details. The audit log is kept 7 years and
--   can never be edited, so emails, IP addresses, chat answers, message and
--   comment text and approval content ended up in a 7-year store, while the
--   plan keeps that data only 2 years (90 days for anonymous chats).
--   Now: details holds
--     "changed": the names of the columns that changed (for an insert or a
--                delete: every column that has a value),
--     "old" / "new": the values of those columns only, where a personal or
--                free-text column shows the word "[redacted]" instead.
--   Ids, org_id, statuses, dates, amounts and on/off flags stay readable, so
--   the log still answers "who changed what, when". The action and summary
--   ("projects.update", "Update on projects") are unchanged.
--
--   Which columns are hidden: every column listed in
--   private.audit_redacted_columns (seeded below with every personal or
--   free-text column of every current table), PLUS, as a safety net for
--   tables added later, any column whose name contains email, phone,
--   user_agent, transcript, body, content, note, answers or address, or has
--   "ip" as a whole word (ip, consent_ip, ip_address). On/off (boolean)
--   columns are never hidden: a yes/no cannot hold personal data.
--
-- Part 2. The client's IP address.
--   Before: the first entry of the "x-forwarded-for" header. A browser can
--   send its own x-forwarded-for, and Supabase's edge then ADDS the real
--   address after it, so the first entry is whatever the browser chose.
--   Now: one helper, private.client_address(), returns the address AND where
--   it came from. Every place that records an IP uses it (private.write_audit
--   for the audit log, public.decide_approval for approval evidence), and
--   the source is stored next to the address:
--     'portal_signed'  Our own Next.js server sent the address it saw in a
--                      signed header (x-portal-client-ip). Vercel overwrites
--                      x-forwarded-for with the real address and drops any
--                      address the browser sent, and the signature (a keyed
--                      hash only our server and this database know) proves
--                      the header came from our server, for this user, in
--                      the last 5 minutes. The strongest evidence we have.
--     'edge'           The "cf-connecting-ip" header: the address that
--                      connected to Supabase's Cloudflare edge. For a request
--                      made straight from the browser this is the browser's
--                      address and the browser cannot change it. For a
--                      request made by our server it is Vercel's address,
--                      not the client's. Supabase does not document this
--                      header as a promise, so treat it as "very likely".
--     'reported'       The first x-forwarded-for entry. The browser can type
--                      anything here. Kept only so local development and
--                      self-hosting still show something; never evidence.
--   Why not trust a plain "client IP" header from our server: the database
--   cannot tell our server's calls from a browser's by headers alone (both
--   use the same publishable key and the user's own sign-in token), so an
--   unsigned header could be sent by anyone. The signature closes that gap.
--
--   Setting it up (once per Supabase project, by an admin):
--     select vault.create_secret('<at least 32 random characters>', 'portal_client_ip_key');
--   and the same value in Vercel as PORTAL_CLIENT_IP_KEY (server only).
--   Without the key, signed headers are ignored and 'edge' or 'reported'
--   is recorded instead: nothing breaks.
--
--   Sources (checked December 2026):
--     https://supabase.com/docs/guides/api/securing-your-api  (Supabase's own
--       example takes the first x-forwarded-for entry)
--     https://github.com/orgs/supabase/discussions/34647  (a user shows the
--       first entry can be faked, and that cf-connecting-ip held only the
--       real address; unanswered by Supabase)
--     https://developers.cloudflare.com/fundamentals/reference/http-request-headers
--       (CF-Connecting-IP is the address connecting to Cloudflare; client
--       entries in X-Forwarded-For are not to be trusted)
--     https://vercel.com/docs/headers/request-headers  (Vercel overwrites
--       X-Forwarded-For and does not forward outside addresses; x-real-ip is
--       the same value)
--     https://supabase.com/docs/guides/auth/rate-limits  (Sb-Forwarded-For:
--       Supabase Auth only, needs a secret key; does not reach the database)
-- =====================================================================

-- pgcrypto supplies hmac(). Supabase installs it in the "extensions" schema
-- already, so this line does nothing there.
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. Which columns the audit log hides
-- ---------------------------------------------------------------------

-- One row per (table, column) whose value must never be copied into the
-- audit log. Private: no browser or server key can read or change it; only
-- migrations add rows. The audit trigger (running as the owner) reads it.
create table private.audit_redacted_columns (
  table_name  text not null,
  column_name text not null,
  primary key (table_name, column_name)
);
revoke all on private.audit_redacted_columns from public, anon, authenticated, service_role;
alter table private.audit_redacted_columns enable row level security;  -- no policies: owner only

-- Every personal or free-text column of every table that exists today, in
-- the order the migrations created them. When in doubt, a column is listed.
-- (Columns the name rule already catches are listed too, so this list reads
-- as the full answer for each table.)
insert into private.audit_redacted_columns (table_name, column_name) values
  -- 20261208000100 permission core
  ('organizations', 'name'),                 -- a sole trader's company name can be a person's name
  ('profiles', 'display_name'),
  ('profiles', 'job_title'),
  ('staff_members', 'email'),
  ('staff_members', 'full_name'),
  -- 20261208000200 view as client (the reason is the staff member's own
  -- justification and is kept on purpose; the name is personal)
  ('impersonation_sessions', 'superadmin_name'),
  -- 20261208000400 work, approvals, messages, files
  ('projects', 'name'),
  ('projects', 'summary'),
  ('project_milestones', 'title'),
  ('project_updates', 'body'),
  ('files', 'name'),                         -- file names often name people ("Jane passport.pdf")
  ('files', 'storage_path'),                 -- contains the file name
  ('approval_items', 'title'),
  ('approval_versions', 'content'),
  ('approval_versions', 'change_note'),
  ('approval_comments', 'body'),
  ('approval_comments', 'anchor'),           -- can quote the text it is pinned to
  ('approval_decisions', 'note'),
  ('approval_decisions', 'decided_by_email'),
  ('approval_decisions', 'ip'),
  ('approval_decisions', 'user_agent'),
  ('threads', 'subject'),
  ('messages', 'body'),
  -- 20261208000500 leads, CRM, email capture
  ('intake_sessions', 'answers'),
  ('intake_sessions', 'transcript'),
  ('intake_sessions', 'budget_range'),
  ('intake_sessions', 'referral_code'),
  ('intake_sessions', 'traffic_source'),
  ('intake_sessions', 'email'),
  ('live_plans', 'recommendations'),         -- reasons written from the visitor's own words
  ('live_plans', 'alternatives'),
  ('lead_briefs', 'brief'),                  -- contact details and the AI's read of the person
  ('deals', 'title'),
  ('deals', 'next_step'),
  ('crm_activities', 'body'),
  ('subscribers', 'email'),
  ('subscribers', 'consent_ip'),
  ('calculator_results', 'email'),
  ('calculator_results', 'inputs'),          -- the visitor's own business figures
  ('toolkit_clicks', 'page'),
  ('bookings', 'attendee_name'),
  ('bookings', 'attendee_email'),
  ('bookings', 'host_name');

-- Is this column hidden in the audit log? Listed, or caught by the name rule.
create function private.audit_column_redacted(p_table text, p_column text) returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from private.audit_redacted_columns r
                  where r.table_name = p_table and r.column_name = p_column)
      or p_column ~ '(email|phone|user_agent|transcript|body|content|note|answers|address)'
      -- "ip" only as a whole word, so stripe_checkout_session_id or
      -- description are not caught by accident.
      or p_column ~ '(^|_)ips?(_|$)'
$$;
revoke all on function private.audit_column_redacted(text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. The client's address, with where it came from
-- ---------------------------------------------------------------------

-- Turns text into an IP address, or null if it is not one. (A bad value
-- must never make the user's action fail.)
create function private.to_inet(v text) returns inet
language plpgsql immutable set search_path = ''
as $$
begin
  v := trim(v);
  if v is null or v = '' or length(v) > 45 or v !~ '^[0-9a-fA-F.:]+$' then
    return null;
  end if;
  return v::inet;
exception when others then
  return null;
end;
$$;

-- The address of the person making this request, and its source
-- ('portal_signed', 'edge' or 'reported'; see the top of this file).
-- Both are null when no address is known (for example a database job).
--
-- The signed header our server sends looks like
--   x-portal-client-ip: v1|<unix seconds>|<ip>|<signature>
-- where <signature> is the hex HMAC-SHA256, under the key stored in
-- Supabase Vault as 'portal_client_ip_key', of
--   v1|<unix seconds>|<ip>|<signed-in user id, or empty>
-- src/lib/supabase/client-ip.ts builds it; tests/db/audit-privacy.test.ts
-- proves the two sides agree.
create function private.client_address(out ip inet, out source text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_signed text := private.request_header('x-portal-client-ip');
  v_parts  text[];
  v_key    text;
  v_age    numeric;
begin
  -- 1. Signed by our own server?
  if v_signed is not null and length(v_signed) <= 200 then
    v_parts := string_to_array(v_signed, '|');
    if array_length(v_parts, 1) = 4 and v_parts[1] = 'v1'
       and v_parts[2] ~ '^[0-9]{1,12}$' and v_parts[4] ~ '^[0-9a-f]{64}$' then
      -- Signed in the last 5 minutes (a minute of clock drift allowed).
      v_age := extract(epoch from now()) - v_parts[2]::numeric;
      if v_age between -60 and 300 then
        select s.decrypted_secret into v_key
          from vault.decrypted_secrets s
         where s.name = 'portal_client_ip_key'
         limit 1;
        if length(v_key) >= 32
           and encode(extensions.hmac(
                 'v1|' || v_parts[2] || '|' || v_parts[3] || '|' || coalesce((select auth.uid())::text, ''),
                 v_key, 'sha256'), 'hex') = v_parts[4] then
          ip := private.to_inet(v_parts[3]);
          if ip is not null then
            source := 'portal_signed';
            return;
          end if;
        end if;
      end if;
    end if;
  end if;

  -- 2. The address that connected to Supabase's edge.
  ip := private.to_inet(private.request_header('cf-connecting-ip'));
  if ip is not null then
    source := 'edge';
    return;
  end if;

  -- 3. Whatever the client said (first x-forwarded-for entry).
  ip := private.to_inet(split_part(coalesce(private.request_header('x-forwarded-for'), ''), ',', 1));
  source := case when ip is not null then 'reported' end;
end;
$$;
revoke all on function private.client_address() from public, anon;
grant execute on function private.client_address() to authenticated, service_role;

-- Kept for anything that only needs the address: now the same answer.
create or replace function private.request_ip() returns inet
language sql stable set search_path = ''
as $$ select (private.client_address()).ip $$;

-- Where each recorded address came from. Existing rows keep null (unknown).
alter table public.audit_log add column ip_source text
  check (ip_source in ('portal_signed', 'edge', 'reported'));
alter table public.approval_decisions add column ip_source text
  check (ip_source in ('portal_signed', 'edge', 'reported'));

-- ---------------------------------------------------------------------
-- 3. Audit writing, using the new address helper
-- ---------------------------------------------------------------------
create or replace function private.write_audit(
  p_action text, p_org uuid, p_table text, p_target text, p_summary text, p_details jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_role text;
  v_addr record;
begin
  -- Name the actor's role: staff role, client role in this org, or "server".
  select coalesce(
           (select s.role::text from public.staff_members s where s.user_id = v_uid),
           (select m.role::text from public.org_members m where m.user_id = v_uid and m.org_id = p_org),
           case when v_uid is null then 'server' else 'user' end)
    into v_role;

  select * into v_addr from private.client_address();

  insert into public.audit_log
    (actor_id, actor_email, actor_role, org_id, action, target_table, target_id,
     summary, ip, ip_source, user_agent, details)
  values
    (v_uid, (select auth.jwt() ->> 'email'), v_role, p_org, p_action, p_table, p_target,
     left(p_summary, 500), v_addr.ip, v_addr.source,
     left(private.request_header('user-agent'), 400),
     coalesce(p_details, '{}'::jsonb));
end;
$$;

-- Trigger: every insert, update or delete on an audited table writes an entry
-- with the names of the changed columns, and their before and after values
-- except personal or free-text ones, which show "[redacted]".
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

-- Server events (sign-ins, Stripe webhooks, exports...): the server chooses
-- the details. As a safety net, any top-level detail whose name matches the
-- personal-data name rule (email, ip, phone, note, body...) is replaced by
-- "[redacted]" before it reaches the 7-year log. Put such facts in the
-- summary only if they are truly needed, and never contact details.
create or replace function public.log_audit_event(
  p_action text, p_org uuid, p_target_table text, p_target_id text,
  p_summary text, p_details jsonb default '{}'::jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_details jsonb := '{}'::jsonb;
  v_item    record;
begin
  if jsonb_typeof(p_details) = 'object' then
    for v_item in select key, value from jsonb_each(p_details) loop
      v_details := v_details || jsonb_build_object(v_item.key,
        case when private.audit_column_redacted('', v_item.key) and jsonb_typeof(v_item.value) <> 'null'
             then to_jsonb('[redacted]'::text) else v_item.value end);
    end loop;
  end if;
  perform private.write_audit(p_action, p_org, p_target_table, p_target_id, p_summary, v_details);
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Approval decisions record the address and its source
--    (same function as in 20261208000400; only the address lines changed)
-- ---------------------------------------------------------------------
create or replace function public.decide_approval(p_item uuid, p_decision text, p_note text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_item    public.approval_items%rowtype;
  v_version uuid;
  v_id      uuid;
  v_addr    record;
begin
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'A decision is either approved or changes_requested' using errcode = 'check_violation';
  end if;

  -- Lock the item so two decisions cannot race each other.
  select * into v_item from public.approval_items where id = p_item for update;
  if not found
     or (select private.viewing_org()) is not null
     or not private.has_permission('approvals.decide', v_item.org_id) then
    raise exception 'Not allowed to decide on this item' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'waiting' or v_item.current_version < 1 then
    raise exception 'This item is not waiting for a decision' using errcode = 'check_violation';
  end if;

  select id into v_version from public.approval_versions
   where item_id = p_item and version = v_item.current_version;

  -- The person's address and how far we can trust it (see the top of this file).
  select * into v_addr from private.client_address();

  insert into public.approval_decisions
    (org_id, item_id, version_id, decision, note, decided_by, decided_by_email, ip, ip_source, user_agent)
  values
    (v_item.org_id, p_item, v_version, p_decision, p_note,
     (select auth.uid()), (select auth.jwt() ->> 'email'),
     v_addr.ip, v_addr.source, left(private.request_header('user-agent'), 400))
  returning id into v_id;

  update public.approval_items set status = p_decision where id = p_item;

  -- The client's note is NOT copied here: it lives in approval_decisions
  -- (kept with the client's data), not in the 7-year audit log.
  perform private.write_audit(
    'approvals.decide', v_item.org_id, 'approval_items', p_item::text,
    case when p_decision = 'approved' then 'Approved: ' else 'Requested changes: ' end || v_item.title,
    jsonb_build_object('decision', p_decision, 'version', v_item.current_version, 'decision_id', v_id));
  return v_id;
end;
$$;

-- New private helpers start locked (20261208000600); the trigger and the
-- functions above run as the owner, so they need no grant.
revoke all on function private.to_inet(text) from public, anon;
