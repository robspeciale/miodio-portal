-- =====================================================================
-- Stage 2: the free toolkit, the newsletter and the exit offer.
--
-- The tables toolkit_items, toolkit_clicks and subscribers already exist
-- (migration 20261208000500) and the public signup function too
-- (20261208001200). This migration adds what stage 2 needs on top:
--
--   1. toolkit_items.category       a short label the team groups items by
--   2. subscribers: what the visitor was SHOWN (was the consent box already
--      ticked? which country the site thought they were in), and the
--      retention rule "cut the row down when someone leaves the list",
--      enforced by a trigger so no code path can forget it
--   3. capture_subscribe            takes the two new consent details
--   4. newsletter_unsubscribe       the signed unsubscribe link's work
--   5. private.resend_events +      Resend's webhook: bounces, complaints
--      newsletter_resend_event      and unsubscribes, each processed once
--   6. newsletter_issues            each newsletter the team writes and sends
--   7. the "newsletter" settings row (from address, mailing address)
--
-- Retention (Build spec, "How long data is kept"):
--   subscribers     kept until the person unsubscribes; the row is then cut
--                   down to the address, the status and the date (a
--                   do-not-email list). Done at once by the trigger below.
--   toolkit_clicks  kept 2 years. The scheduled deletion job is stage 3;
--                   clicked_at is indexed through toolkit_clicks_item_idx's
--                   order, and the job will remove rows older than 2 years.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Toolkit: a category label ("Templates for sales", "AI tools"...).
--    Free text written by the team, shown as a heading on the toolkit page.
-- ---------------------------------------------------------------------
alter table public.toolkit_items
  add column category text check (length(category) between 1 and 60);

-- ---------------------------------------------------------------------
-- 2. Subscribers: the rest of the consent record, and the cut-down rule.
-- ---------------------------------------------------------------------
-- consent_prechecked: was the box already ticked when the visitor saw it?
--   (The site pre-ticks it for visitors in the United States only.)
-- consent_country:    the two-letter country the site based that on.
-- Both are null for signups saved before this migration, and for rows
-- that were cut down.
alter table public.subscribers
  add column consent_prechecked boolean,
  add column consent_country    text check (consent_country ~ '^[A-Z]{2}$');

-- The country sits next to the IP address in the consent proof: keep it
-- out of the audit log like the address and the IP.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('subscribers', 'consent_country');

-- The retention rule, in one place. Whenever a contact is (or becomes)
-- anything other than "subscribed", only the address, the status and the
-- date stay: the consent proof and Resend's id are wiped.
-- It also stops a team member from putting someone back on the list by
-- hand: only the server (a new signup through capture_subscribe, with a new
-- consent record) may do that.
create function private.subscribers_cut_down() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.status = 'subscribed' and old.status <> 'subscribed'
     and current_user = 'authenticated' then
    raise exception 'Only a new signup can put a contact back on the list'
      using errcode = 'insufficient_privilege';
  end if;
  if new.status <> 'subscribed' then
    new.consent_version    := null;
    new.consented_at       := null;
    new.consent_ip         := null;
    new.consent_prechecked := null;
    new.consent_country    := null;
    new.resend_contact_id  := null;
    new.unsubscribed_at    := coalesce(new.unsubscribed_at, now());
  end if;
  return new;
end;
$$;
revoke all on function private.subscribers_cut_down() from public, anon, authenticated, service_role;

create trigger cut_down before insert or update on public.subscribers
  for each row execute function private.subscribers_cut_down();

-- The team (content.manage, through the existing "subscribers: change"
-- policy) may only change the status and its date, for example to mark
-- someone who asked by email as unsubscribed. Before, every column could
-- be updated (consent proof included).
revoke update on public.subscribers from authenticated;
grant update (status, unsubscribed_at) on public.subscribers to authenticated;

-- ---------------------------------------------------------------------
-- 3. Signup: the same rules as before (see 20261208001200), plus the two
--    new consent details. They are optional so the calculator and plan
--    forms, and older site code, keep working.
-- ---------------------------------------------------------------------
drop function public.capture_subscribe(text, text, text, inet);

create function public.capture_subscribe(
  p_email text, p_source text, p_consent_version text, p_ip inet,
  p_prechecked boolean default null, p_country text default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
begin
  if not private.capture_email_ok(p_email) then
    raise exception 'Bad email' using errcode = 'invalid_parameter_value';
  end if;
  if p_consent_version is null or p_consent_version !~ '^[A-Za-z0-9._-]{1,50}$' then
    raise exception 'Bad consent version' using errcode = 'invalid_parameter_value';
  end if;
  if p_country is not null and p_country !~ '^[A-Z]{2}$' then
    raise exception 'Bad country' using errcode = 'invalid_parameter_value';
  end if;

  select status into v_status from public.subscribers where email = p_email for update;
  if not found then
    -- "on conflict do nothing": two signups at the same moment cannot fail.
    insert into public.subscribers (email, source, status, consent_version, consented_at, consent_ip,
                                    consent_prechecked, consent_country)
    values (p_email, p_source, 'subscribed', p_consent_version, now(), p_ip, p_prechecked, p_country)
    on conflict (email) do nothing;
  elsif v_status = 'unsubscribed' then
    -- Someone who left and signs up again gives a fresh consent record.
    -- Bounced and complained addresses stay off the list (a form must not
    -- undo them).
    update public.subscribers
       set status = 'subscribed', source = p_source, consent_version = p_consent_version,
           consented_at = now(), consent_ip = p_ip, consent_prechecked = p_prechecked,
           consent_country = p_country, unsubscribed_at = null
     where email = p_email;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Unsubscribe (the link in every newsletter). The server checks the
--    link's signature first, then calls this with the contact's id.
--    Answers: 'done', 'already' (not on the list any more) or 'not_found'.
-- ---------------------------------------------------------------------
create function public.newsletter_unsubscribe(p_id uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
begin
  select status into v_status from public.subscribers where id = p_id for update;
  if not found then
    return 'not_found';
  end if;
  if v_status <> 'subscribed' then
    return 'already';
  end if;
  -- The trigger above cuts the row down.
  update public.subscribers set status = 'unsubscribed', unsubscribed_at = now() where id = p_id;
  return 'done';
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Resend's webhook. Every event id (Resend's "svix-id" header) is saved,
--    so a repeated delivery changes nothing. Kept in the private schema:
--    nobody reads it through the data API. Holds no personal data.
-- ---------------------------------------------------------------------
create table private.resend_events (
  id          text primary key check (id ~ '^[A-Za-z0-9_-]{1,100}$'),
  type        text not null check (length(type) <= 60),
  received_at timestamptz not null default now()
);
revoke all on private.resend_events from public, anon, authenticated, service_role;

-- Records the event and, the first time only, takes the address off the
-- list with the given status ('bounced', 'complained' or 'unsubscribed').
-- p_status null = an event we only record. Answers 'applied', 'no_change'
-- or 'duplicate'.
create function public.newsletter_resend_event(p_id text, p_type text, p_email text, p_status text)
returns text
language plpgsql security definer set search_path = ''
as $$
begin
  if p_status is not null and p_status not in ('bounced', 'complained', 'unsubscribed') then
    raise exception 'Bad status' using errcode = 'invalid_parameter_value';
  end if;
  insert into private.resend_events (id, type) values (p_id, left(p_type, 60))
  on conflict (id) do nothing;
  if not found then
    return 'duplicate';
  end if;
  if p_status is null or p_email is null then
    return 'no_change';
  end if;
  -- Only a contact still on the list changes (a complaint never turns
  -- back into a plain unsubscribe, and so on). The trigger cuts it down.
  update public.subscribers set status = p_status
   where email = lower(p_email) and status = 'subscribed';
  return case when found then 'applied' else 'no_change' end;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Newsletters the team writes and sends (Content > Newsletter).
--    A draft can be edited and deleted by content.manage. Sending is the
--    server's job: it moves the row from draft to "sending" (only once),
--    then to "sent" or "failed" with the counts. A sent issue is kept as
--    the record of what went out.
-- ---------------------------------------------------------------------
create table public.newsletter_issues (
  id              uuid primary key default gen_random_uuid(),
  subject         text not null check (length(subject) between 1 and 200),
  body            text not null check (length(body) between 1 and 50000),  -- plain text with light markdown
  status          text not null default 'draft' check (status in ('draft', 'sending', 'sent', 'failed')),
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  sent_by         uuid references auth.users (id) on delete set null,
  sent_at         timestamptz,
  recipient_count integer check (recipient_count >= 0),
  sent_count      integer check (sent_count >= 0),
  failed_count    integer check (failed_count >= 0)
);
create index newsletter_issues_created_idx on public.newsletter_issues (created_at desc);

-- Keeps updated_at current on every edit.
create function private.newsletter_issues_touch() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.newsletter_issues_touch() from public, anon, authenticated, service_role;
create trigger touch before update on public.newsletter_issues
  for each row execute function private.newsletter_issues_touch();

revoke all on public.newsletter_issues from public, anon, authenticated, service_role;
-- The team writes drafts: subject and body only.
grant select, delete on public.newsletter_issues to authenticated;
grant insert (subject, body), update (subject, body) on public.newsletter_issues to authenticated;
-- The server reads the issue and records the sending.
grant select on public.newsletter_issues to service_role;
grant update (status, sent_by, sent_at, recipient_count, sent_count, failed_count)
  on public.newsletter_issues to service_role;

alter table public.newsletter_issues enable row level security;

create policy "newsletter issues: read" on public.newsletter_issues for select to authenticated
  using ((select private.has_permission('content.manage', null)));
create policy "newsletter issues: add" on public.newsletter_issues for insert to authenticated
  with check ((select private.has_permission('content.manage', null)) and status = 'draft');
-- Only drafts change or go away; a sent newsletter is the record.
create policy "newsletter issues: change" on public.newsletter_issues for update to authenticated
  using ((select private.has_permission('content.manage', null)) and status = 'draft')
  with check ((select private.has_permission('content.manage', null)) and status = 'draft');
create policy "newsletter issues: remove" on public.newsletter_issues for delete to authenticated
  using ((select private.has_permission('content.manage', null)) and status = 'draft');

-- The two safety locks every table has.
create policy "newsletter_issues: staff need two-factor" on public.newsletter_issues as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "newsletter_issues: read-only while viewing as (insert)" on public.newsletter_issues
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "newsletter_issues: read-only while viewing as (update)" on public.newsletter_issues
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "newsletter_issues: read-only while viewing as (delete)" on public.newsletter_issues
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- Every draft, edit and send is in the audit log. The subject and body are
-- the team's own newsletter text (no client data), so they are kept.
create trigger audit after insert or update or delete on public.newsletter_issues
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------
-- 7. Settings row "newsletter".
--    from_address:    the sender, on the newsletter's own subdomain (not
--                     e.miodiollc.com, which sends alerts and receipts), so
--                     a newsletter complaint cannot hurt receipt delivery.
--    reply_to:        where replies go.
--    mailing_address: MioDio's postal address, printed in every newsletter
--                     (CAN-SPAM). EMPTY ON PURPOSE: the owner must enter
--                     the real address; sending is refused until then.
-- settings.manage changes it (Team > Content > Newsletter has the form).
-- ---------------------------------------------------------------------
insert into public.settings (key, value, description) values
  ('newsletter',
   '{"from_address": "MioDio <news@news.miodiollc.com>", "reply_to": "sales@miodiollc.com", "mailing_address": ""}'::jsonb,
   'Newsletter sender (its own subdomain), reply-to address, and the mailing address printed in every newsletter');

-- ---------------------------------------------------------------------
-- 8. Rights for the new functions: the server only.
-- ---------------------------------------------------------------------
revoke all on function
  public.capture_subscribe(text, text, text, inet, boolean, text),
  public.newsletter_unsubscribe(uuid),
  public.newsletter_resend_event(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.capture_subscribe(text, text, text, inet, boolean, text),
  public.newsletter_unsubscribe(uuid),
  public.newsletter_resend_event(text, text, text, text)
  to service_role;
