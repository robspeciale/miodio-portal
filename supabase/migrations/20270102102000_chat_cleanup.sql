-- The clean-up of website chats, corrected (answer A4 of the legal review and
-- Rob's answers of January 2, 2027). Internal notes go with their chat.
--   * No contact details: deleted 90 days after the last message.
--   * Contact details but no account: deleted 2 years after the last contact.
--     An email address or phone number counts as soon as it is typed,
--     confirmed or not.
--
-- What was wrong with the old rule:
--   * It only deleted chats with no user at all. But every website visitor gets
--     an anonymous sign-in, so their chats were never deleted.
--   * It looked only at whether an email was CONFIRMED. A chat where the
--     visitor typed an email address or phone number, or filled in the contact
--     form, could be deleted.
--
-- The new rule deletes nothing until a superadmin switches it on, on
-- Team > Settings > Data retention. That page first shows how many chats would
-- go, because a deletion cannot be undone. Until then no website chat is
-- deleted by the clock (the old rule is gone).

-- ---------------------------------------------------------------------
-- 1. What counts as contact details
-- ---------------------------------------------------------------------
-- An email address, or a phone number: 10 digits or more, 7 digits in a row,
-- "555-1234", pairs such as "06 12 34 56 78", or "+" and at least 8 digits. Digits may have
-- spaces, dots, dashes and brackets between them. When in doubt the answer is
-- yes, because then the chat is kept.
create function private.has_contact_details(p_text text) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(
    p_text ~* '[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}'
    or p_text ~ '\d([ ().\-/]*\d){9}'
    or p_text ~ '\d{7}'
    or p_text ~ '(^|\D)\d{3}[ .\-]\d{4}(\D|$)'
    or p_text ~ '(^|\D)\d{2}([ .]\d{2}){3}'
    or p_text ~ '\+[ (]*\d([ ().\-/]*\d){7}', false)
$$;

-- ---------------------------------------------------------------------
-- 2. Which chats have nobody to contact
-- ---------------------------------------------------------------------
-- Is this person an account with an email or phone? An anonymous website
-- visitor has neither. (Read through to_jsonb, so a column this database
-- does not have simply counts as empty.)
create function private.is_reachable_user(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
     where u.id = p_user
       and (nullif(to_jsonb(u) ->> 'email', '') is not null or nullif(to_jsonb(u) ->> 'phone', '') is not null))
$$;

-- Does this chat hold contact details? Its contact fields, its saved answers
-- and every word the VISITOR typed. The AI's own replies do not count: they
-- often give MioDio's address.
create function private.chat_has_contact(s public.intake_sessions) returns boolean
language sql stable set search_path = ''
as $$
  select s.email is not null or s.email_confirmed_at is not null
      or s.contact_name is not null or s.contact_email is not null or s.contact_phone is not null
      or s.contact_requested_at is not null
      or exists (select 1 from jsonb_array_elements(s.transcript) e
                  where e ->> 'role' is distinct from 'assistant' and private.has_contact_details(e ->> 'text'))
      or exists (select 1 from jsonb_each_text(s.answers) a where private.has_contact_details(a.value))
$$;

-- The new period: 2 years, next to the 90 days of "anonymous_chats".
create or replace function private.retention_classes() returns text[]
language sql immutable set search_path = ''
as $$ select array['project_data', 'lead_data', 'records', 'saved_logins', 'audit_trail', 'sms_consents',
                   'anonymous_chats', 'contact_chats', 'stripe_events', 'clicks', 'exports',
                   'referrer_records', 'referrer_inactive', 'partner_applications'] $$;
insert into public.retention_settings (class, days, effective_from) values ('contact_chats', 730, '2026-01-01');

-- The chats whose period has passed at p_at, and whether they hold contact
-- details. Only chats with no account and no company, and only where nothing
-- else (a booking, a deal, a quote) grew out of them. The last contact is the
-- last message, or the contact form when that came later.
create function private.expired_chats(p_at timestamptz) returns table (id uuid, has_contact boolean)
language sql stable security definer set search_path = ''
as $$
  select s.id, c.has_contact
    from public.intake_sessions s
    cross join lateral (select private.chat_has_contact(s) as has_contact) c
   -- Nothing younger than the shorter period: skips reading most chats.
   where s.last_activity_at < p_at - least(private.retention_period('anonymous_chats'), private.retention_period('contact_chats'))
     and greatest(s.last_activity_at, s.contact_requested_at)
         < p_at - private.retention_period(case when c.has_contact then 'contact_chats' else 'anonymous_chats' end)
     and s.org_id is null
     and not private.is_reachable_user(s.user_id)
     and not exists (select 1 from public.bookings b where b.intake_session_id = s.id)
     and not exists (select 1 from public.deals d where d.intake_session_id = s.id)
     and not exists (select 1 from public.quotes q where q.intake_session_id = s.id)
$$;

-- ---------------------------------------------------------------------
-- 3. The switch, and the count shown before it is pressed
-- ---------------------------------------------------------------------
-- Off until someone turns it on. It lives with the other retention settings.
create function private.chat_cleanup_on() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select (value ->> 'chat_cleanup')::boolean from public.settings where key = 'retention'), false) $$;

-- The same rights and the same fresh two-factor check as pausing deletion.
create function public.retention_set_chat_cleanup(p_on boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.retention_gate();
  update public.settings set value = jsonb_set(value, '{chat_cleanup}', to_jsonb(coalesce(p_on, false)))
   where key = 'retention';
  perform private.write_audit(case when p_on then 'retention.chat_cleanup_on' else 'retention.chat_cleanup_off' end, null,
    'settings', 'retention',
    case when p_on then 'Switched on the clean-up of website chats with no account'
         else 'Switched off the clean-up of website chats with no account' end, '{}'::jsonb);
end;
$$;

-- Numbers only, never a chat:
--   to_delete     chats the next run would delete
--   with_contact  how many of them hold contact details (past 2 years)
--   oldest        the last message of the oldest of them
--   kept_old      chats past the 90 days that stay for now, because they hold
--                 contact details
--   on            is the clean-up switched on?
create function public.retention_chat_cleanup_preview() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_cut timestamptz := now() - private.retention_period('anonymous_chats');
begin
  if (select private.viewing_org()) is not null or not private.has_permission('retention.manage', null)
     or not private.is_aal2() then
    raise exception 'Not allowed to manage data retention' using errcode = 'insufficient_privilege';
  end if;
  return (
    with gone as (select * from private.expired_chats(now()))
    select jsonb_build_object(
      'on', private.chat_cleanup_on(),
      'to_delete', (select count(*) from gone),
      'with_contact', (select count(*) from gone where has_contact),
      'oldest', (select min(s.last_activity_at) from public.intake_sessions s join gone g on g.id = s.id),
      'kept_old', (select count(*) from public.intake_sessions s
                    where s.last_activity_at < v_cut and s.org_id is null and not private.is_reachable_user(s.user_id)
                      and private.chat_has_contact(s)
                      and not exists (select 1 from gone g where g.id = s.id))));
end;
$$;

revoke all on function private.has_contact_details(text), private.is_reachable_user(uuid),
  private.chat_has_contact(public.intake_sessions), private.expired_chats(timestamptz), private.chat_cleanup_on()
  from public, anon, authenticated, service_role;
revoke all on function public.retention_set_chat_cleanup(boolean), public.retention_chat_cleanup_preview()
  from public, anon, service_role;
grant execute on function public.retention_set_chat_cleanup(boolean), public.retention_chat_cleanup_preview() to authenticated;

-- ---------------------------------------------------------------------
-- 4. The daily job
-- ---------------------------------------------------------------------
-- Same as 20261213107000, except for the two blocks about plans and chats.
create or replace function public.retention_purge(p_as_of timestamptz default now(), p_batch integer default 1000) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_now    timestamptz := least(coalesce(p_as_of, now()), now());
  v_batch  integer := greatest(1, least(coalesce(p_batch, 1000), 10000));
  v_counts jsonb := '{}'::jsonb;
  v_more   boolean := false;
  v_n      integer;
  v_cut    timestamptz;
  v_chats  uuid[];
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
  -- is an opt-out older than the period.
  v_cut := v_now - private.retention_period('sms_consents');
  delete from public.sms_consents c
   where c.phone in (select l.phone from (
           select distinct on (s.phone) s.phone, s.event, s.created_at
             from public.sms_consents s order by s.phone, s.created_at desc) l
          where l.event = 'opt_out' and l.created_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('sms_consents', v_n);

  -- Plans that belong to no chat, no account and no company (as before).
  v_cut := v_now - private.retention_period('anonymous_chats');
  delete from public.live_plans where id in (
    select p.id from public.live_plans p
     where p.user_id is null and p.org_id is null and p.intake_session_id is null and p.updated_at < v_cut
     limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('live_plans', v_n); v_more := v_more or v_n = v_batch;

  -- Site chats past their period, and everything written about them.
  -- Only once a superadmin has switched this on (see the top of this file).
  if private.chat_cleanup_on() then
    select coalesce(array_agg(id), '{}') into v_chats from (
      select e.id from private.expired_chats(v_now) e limit v_batch) c;
    delete from public.lead_brief_notes where brief_id in (
      select b.id from public.lead_briefs b where b.intake_session_id = any (v_chats));
    delete from public.lead_briefs where intake_session_id = any (v_chats);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('lead_briefs', v_n);
    delete from public.live_plans where intake_session_id = any (v_chats);
    get diagnostics v_n = row_count;
    v_counts := v_counts || jsonb_build_object('live_plans', v_n + coalesce((v_counts ->> 'live_plans')::integer, 0));
    -- The cost rows (ai_conversations) hold no words of the chat and stay.
    delete from public.intake_sessions where id = any (v_chats);
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('intake_sessions', v_n); v_more := v_more or v_n = v_batch;
  end if;

  -- Housekeeping.
  v_cut := v_now - private.retention_period('stripe_events');
  delete from private.stripe_events where id in (select id from private.stripe_events where received_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('stripe_events', v_n); v_more := v_more or v_n = v_batch;
  v_cut := v_now - private.retention_period('clicks');
  delete from public.referral_clicks where id in (select id from public.referral_clicks where created_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('referral_clicks', v_n); v_more := v_more or v_n = v_batch;
  delete from public.toolkit_clicks where id in (select id from public.toolkit_clicks where clicked_at < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('toolkit_clicks', v_n); v_more := v_more or v_n = v_batch;
  -- Declined partner applications (counted from the review).
  v_cut := v_now - private.retention_period('partner_applications');
  delete from public.partner_applications where id in (
    select a.id from public.partner_applications a
     where a.status = 'declined' and coalesce(a.reviewed_at, a.created_at) < v_cut limit v_batch);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('partner_applications', v_n); v_more := v_more or v_n = v_batch;

  -- Only the tables that lost rows, for a short audit entry.
  v_counts := coalesce((select jsonb_object_agg(key, value) from jsonb_each(v_counts) where value <> '0'::jsonb), '{}'::jsonb);
  if v_counts <> '{}'::jsonb then
    perform private.write_audit('retention.purge', null, null, null,
      'Scheduled deletion: rows past their period', jsonb_build_object('counts', v_counts));
  end if;
  return jsonb_build_object('deleted', true, 'counts', v_counts, 'more', v_more);
end;
$$;
