-- A website visitor leaves their name and email in the chat, so the team can
-- get in touch (Rob, 2026-12-24: the AI chat goes live before the booking
-- calendar is ready). Without this, a visitor who saw no open times could only
-- write an email themselves, and the lead was lost when they did not.
--
-- What this file sets up:
--   1. contact columns on intake_sessions
--   2. public.intake_contact_save   the server saves the details on the chat
--   3. public.intake_contact_team   who is alerted: every active team member
--      with the admins' settings.manage right, because a chat with no company
--      yet is visible to admins only (see "intake sessions: read")
-- Reading needs nothing new: the existing read policy covers the new columns.
-- Tests: tests/db/intake-contact.test.ts.

-- 1. -------------------------------------------------------------------
alter table public.intake_sessions
  add column contact_name         text check (length(contact_name) between 1 and 200),
  add column contact_email        text check (length(contact_email) <= 320),
  add column contact_phone        text check (length(contact_phone) between 7 and 30),
  add column contact_requested_at timestamptz;

-- contact_email is the address they typed in the form. It can differ from
-- "email", which ties the chat to an account and is never changed here once
-- the chat belongs to a company.
-- Names, emails and phone numbers never go in the audit log. (intake_sessions has no
-- audit trigger today; this keeps it so if one is ever added.)
insert into private.audit_redacted_columns (table_name, column_name) values
  ('intake_sessions', 'contact_name'), ('intake_sessions', 'contact_email'), ('intake_sessions', 'contact_phone')
on conflict do nothing;

-- 2. -------------------------------------------------------------------
--    Refuses when the chat is not that visitor's. A second save corrects the
--    details and keeps the first moment they asked. A chat that belongs to a
--    company keeps its own email; the details go in a note on its deal.
--    Returns {"org_id", "needs_account", "first"}.
create function public.intake_contact_save(p_session uuid, p_user uuid, p_name text, p_email text, p_phone text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_session public.intake_sessions;
  v_email   text := lower(p_email);
  v_deal    uuid;
begin
  select * into v_session from public.intake_sessions where id = p_session for update;
  if not found or p_user is null or v_session.user_id is distinct from p_user then
    raise exception 'Not this visitor''s chat' using errcode = 'insufficient_privilege';
  end if;
  if not private.capture_email_ok(v_email) or length(btrim(coalesce(p_name, ''))) = 0 then
    raise exception 'Bad contact details' using errcode = 'invalid_parameter_value';
  end if;

  update public.intake_sessions
     set contact_name = btrim(p_name), contact_email = v_email, contact_phone = p_phone,
         contact_requested_at = coalesce(contact_requested_at, now()),
         email = case when org_id is null then v_email else email end,
         status = case when status = 'in_progress' then 'finished' else status end,
         last_activity_at = now()
   where id = p_session;

  if v_session.org_id is not null then
    v_deal := private.capture_deal_for(v_session.org_id);
    if v_deal is not null then
      insert into public.crm_activities (deal_id, org_id, kind, body)
      values (v_deal, v_session.org_id, 'note', 'Asked in the website chat to be contacted: '
              || btrim(p_name) || ', ' || v_email || coalesce(', ' || p_phone, '') || '.');
    end if;
  end if;

  -- intake_sessions has no audit trigger (see 20261208000500): log the
  -- milestone, never the details themselves.
  if v_session.contact_requested_at is null then
    perform private.write_audit('intake_sessions.contact_left', v_session.org_id, 'intake_sessions', p_session::text,
      'A website visitor left their contact details in the chat', '{}'::jsonb);
  end if;
  return jsonb_build_object('org_id', v_session.org_id, 'needs_account', v_session.org_id is null,
                            'first', v_session.contact_requested_at is null);
end;
$$;

-- 3. -------------------------------------------------------------------
create function public.intake_contact_team() returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$
  select s.user_id from public.staff_members s
   where s.active and private.user_has_permission(s.user_id, 'settings.manage', null)
$$;

revoke all on function public.intake_contact_save(uuid, uuid, text, text, text), public.intake_contact_team()
  from public, anon, authenticated, service_role;
grant execute on function public.intake_contact_save(uuid, uuid, text, text, text), public.intake_contact_team()
  to service_role;
