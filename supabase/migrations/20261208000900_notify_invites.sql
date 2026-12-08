-- =====================================================================
-- Invitations and notifications (stage 1)
--
-- What this file sets up, in plain words:
--   1. Invitations: a client Owner (or staff with org.manage_members) invites
--      someone into their company as Owner or Member; a superadmin
--      (roles.manage) invites someone onto the team. Each invite has a
--      one-time link that works for 7 days. Only a fingerprint (SHA-256
--      hash) of the link's secret is stored, so a copy of this table cannot
--      be used to accept anyone's invite.
--   2. Notifications: the in-app alerts each person sees, their choices of
--      how to hear about each kind of event (in the portal, email, text,
--      push, now or in a daily digest), a record of every send attempt,
--      browser push addresses, text-message consent records (kept as proof,
--      never edited) and each person's own settings (phone, time zone...).
--
-- The same rules as every earlier migration apply: row-level security on,
-- rights granted one by one, the two safety locks (staff need two-factor;
-- nothing changes while a superadmin is viewing as a client), and an audit
-- entry for changes that matter (invitations, text consent).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Invitations
--    Access (Build spec): Read: the inviting organization, staff.
--    Write: Server. Here "Server" is three database functions below that
--    check permission themselves; nobody can insert or change rows directly.
-- ---------------------------------------------------------------------
create table public.invitations (
  id           uuid primary key default gen_random_uuid(),
  -- The company the person is invited into. Empty for a team (staff) invite.
  org_id       uuid references public.organizations (id) on delete cascade,
  -- Always stored in lower case, so "Ann@X.com" and "ann@x.com" are one person.
  email        text not null check (email = lower(email) and length(email) <= 254
                                    and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  client_role  public.client_role,      -- owner or member, for a company invite
  staff_role   public.staff_role,       -- superadmin, admin or manager, for a team invite
  -- The person's name: needed for a team invite (the team list shows it),
  -- optional for a company invite (it becomes their display name).
  full_name    text check (length(full_name) between 1 and 120),
  -- SHA-256 of the secret in the link, as 64 hex characters. Never the secret.
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '7 days',
  -- How the email went out: Supabase's own invite (a new account), our own
  -- email through Resend (the person already has an account), or not sent
  -- because the email key is not set (local work and CI).
  sent_via     text check (sent_via in ('supabase_invite', 'resend', 'skipped_no_key', 'failed')),
  last_sent_at timestamptz,
  accepted_at  timestamptz,
  accepted_by  uuid references auth.users (id) on delete set null,
  revoked_at   timestamptz,
  revoked_by   uuid references auth.users (id) on delete set null,
  -- A company invite names a company and a client role; a team invite names
  -- a staff role and the person's name, and no company.
  check ((org_id is not null and client_role is not null and staff_role is null)
      or (org_id is null and staff_role is not null and client_role is null and full_name is not null)),
  -- An invite ends one way only: accepted or withdrawn.
  check (accepted_at is null or revoked_at is null)
);
create index invitations_org_idx   on public.invitations (org_id);
create index invitations_email_idx on public.invitations (email);
-- At most one open invite per person per company (or per team). Inviting
-- again withdraws the earlier one first (see public.create_invitation).
create unique index invitations_one_open_idx
  on public.invitations (coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), email)
  where accepted_at is null and revoked_at is null;

-- May the signed-in user send (or withdraw) this kind of invite?
--   * Into a company: org.manage_members for that company (its Owners, its
--     assigned manager, admins and superadmins). Members cannot.
--   * Onto the team: roles.manage (superadmins only: "Staff accounts are
--     invite-only, by a superadmin").
--   * Never while viewing as a client (read-only).
create function private.may_invite(p_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select private.viewing_org()) is null
     and case when p_org is null then private.has_permission('roles.manage', null)
              else private.has_permission('org.manage_members', p_org) end
$$;

-- Creates an invite and returns its id. The portal's server makes the
-- secret, passes in only its SHA-256 hash, then sends the email.
-- Inviting the same person again replaces the earlier open invite.
create function public.create_invitation(
  p_org uuid, p_email text, p_client_role public.client_role, p_staff_role public.staff_role,
  p_full_name text, p_token_hash text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(trim(p_email));
  v_id    uuid;
begin
  if not private.may_invite(p_org) then
    raise exception 'Not allowed to send this invitation' using errcode = 'insufficient_privilege';
  end if;
  -- Already in? Then there is nothing to invite them to.
  if p_org is not null and exists (
       select 1 from public.org_members m join auth.users u on u.id = m.user_id
        where m.org_id = p_org and m.status = 'active' and lower(u.email) = v_email) then
    raise exception 'This person is already in the company' using errcode = 'unique_violation';
  end if;
  if p_org is null and exists (
       select 1 from public.staff_members s where s.active and lower(s.email) = v_email) then
    raise exception 'This person is already on the team' using errcode = 'unique_violation';
  end if;

  update public.invitations
     set revoked_at = now(), revoked_by = (select auth.uid())
   where org_id is not distinct from p_org and email = v_email
     and accepted_at is null and revoked_at is null;

  insert into public.invitations (org_id, email, client_role, staff_role, full_name, token_hash, invited_by)
  values (p_org, v_email, p_client_role, p_staff_role, nullif(trim(p_full_name), ''), p_token_hash,
          (select auth.uid()))
  returning id into v_id;
  return v_id;
end;
$$;

-- Withdraws an open invite. Same rights as sending it.
create function public.revoke_invitation(p_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_inv public.invitations%rowtype;
begin
  select * into v_inv from public.invitations where id = p_id for update;
  -- Same answer for "no such invite" and "not yours", so ids cannot be probed.
  if not found or not private.may_invite(v_inv.org_id) then
    raise exception 'Not allowed to withdraw this invitation' using errcode = 'insufficient_privilege';
  end if;
  if v_inv.accepted_at is not null or v_inv.revoked_at is not null then
    raise exception 'This invitation is already closed' using errcode = 'check_violation';
  end if;
  update public.invitations set revoked_at = now(), revoked_by = (select auth.uid()) where id = p_id;
end;
$$;

-- The invited person accepts. They must be signed in with the SAME email
-- address the invite was sent to, and that address must be confirmed (they
-- proved they read that inbox). The link works once and for 7 days.
-- Adds them to the company with the role, or to the team, and returns the
-- invite's id.
create function public.accept_invitation(p_token_hash text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_email text;
  v_inv   public.invitations%rowtype;
begin
  select lower(u.email) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;

  select * into v_inv from public.invitations where token_hash = p_token_hash for update;
  -- One message for "unknown", "used", "withdrawn" and "expired": the
  -- invite page explains which, from the server side.
  if v_uid is null or (select private.viewing_org()) is not null or not found
     or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now() then
    raise exception 'This invitation is no longer valid' using errcode = 'insufficient_privilege';
  end if;
  if v_email is null or v_email <> v_inv.email then
    raise exception 'This invitation is for a different email address' using errcode = 'insufficient_privilege';
  end if;

  if v_inv.org_id is not null then
    -- Join the company. Someone who was removed comes back; an existing
    -- Owner is never lowered to Member by an invite.
    insert into public.org_members as m (org_id, user_id, role)
    values (v_inv.org_id, v_uid, v_inv.client_role)
    on conflict (org_id, user_id) do update
      set status = 'active',
          role = case when m.status = 'active' and m.role = 'owner'
                      then 'owner'::public.client_role else excluded.role end;
  else
    -- Join the team (the token's "staff role" claim updates at the next refresh).
    insert into public.staff_members (user_id, role, email, full_name)
    values (v_uid, v_inv.staff_role, v_email, v_inv.full_name)
    on conflict (user_id) do update set role = excluded.role, active = true;
  end if;

  -- Their display name, if the inviter gave one and they have none yet.
  if v_inv.full_name is not null then
    insert into public.profiles (user_id, display_name) values (v_uid, v_inv.full_name)
    on conflict (user_id) do nothing;
  end if;

  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = v_inv.id;
  return v_inv.id;
end;
$$;

revoke all on function private.may_invite(uuid) from public, anon;
grant execute on function private.may_invite(uuid) to authenticated;
revoke all on function public.create_invitation(uuid, text, public.client_role, public.staff_role, text, text),
  public.revoke_invitation(uuid), public.accept_invitation(text) from public, anon, service_role;
grant execute on function public.create_invitation(uuid, text, public.client_role, public.staff_role, text, text),
  public.revoke_invitation(uuid), public.accept_invitation(text) to authenticated;

-- ---------------------------------------------------------------------
-- 2. Notifications
-- ---------------------------------------------------------------------

-- The kinds of event a person can choose how to hear about (the rows of the
-- "Alerts" table on the settings screen). Security alerts cannot be
-- switched off. Adding a kind later is a migration that changes this list.
create domain public.notification_kind as text
  check (value in ('approvals', 'messages', 'billing', 'projects', 'results', 'security'));

-- In-app alerts, one per person per event. Access: Self. Insert: Server.
-- A row is also kept when the person chose no in-app alert for this kind
-- (in_app = false): it is what the email, text and push records point to.
create table public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  org_id     uuid references public.organizations (id) on delete cascade,   -- empty for team-wide alerts
  kind       public.notification_kind not null,
  title      text not null check (length(title) between 1 and 200),
  body       text check (length(body) <= 1000),
  -- A page inside the portal ("/approvals/..."), never another site.
  link       text check (link ~ '^/([^/\\]|$)' and length(link) <= 500),
  in_app     boolean not null default true,   -- shown in the person's alert list
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_org_idx  on public.notifications (org_id);

-- How each person wants to hear about each kind. No row = the defaults in
-- src/lib/notifications/routing.ts. Access: Self.
create table public.notification_preferences (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       public.notification_kind not null,
  in_app     boolean not null default true,
  email      boolean not null default true,
  sms        boolean not null default false,
  push       boolean not null default false,
  digest     boolean not null default false,   -- email once a day instead of right away
  updated_at timestamptz not null default now(),
  primary key (user_id, kind),
  -- Security alerts always go in the portal and by email (Build spec, flow 9).
  check (kind <> 'security' or (in_app and email)),
  -- Approvals and security always send right away (settings mockup).
  check (not digest or kind not in ('approvals', 'security'))
);

-- Every send attempt and its result. Access: Read: staff. Write: Server.
-- Status list:
--   queued          about to be sent
--   waiting_digest  held for the person's daily digest email
--   sent            handed to the provider (Resend, later Twilio or web push)
--   delivered, bounced, complained   reported back by the provider later
--   failed          the provider refused it (detail says why)
--   skipped         not sent on purpose (detail says why, e.g. "skipped: no key")
--   not_sent        the channel is not set up yet (texts and push today)
create table public.notification_deliveries (
  id                  uuid primary key default gen_random_uuid(),
  notification_id     uuid not null references public.notifications (id) on delete cascade,
  user_id             uuid not null references auth.users (id) on delete cascade,
  org_id              uuid references public.organizations (id) on delete cascade,  -- copied from the notification
  channel             text not null check (channel in ('email', 'sms', 'push')),
  status              text not null default 'queued'
                      check (status in ('queued', 'waiting_digest', 'sent', 'delivered', 'bounced',
                                        'complained', 'failed', 'skipped', 'not_sent')),
  detail              text check (length(detail) <= 500),
  provider            text check (provider in ('resend', 'twilio', 'web_push')),
  provider_message_id text check (length(provider_message_id) <= 200),
  attempts            int not null default 0 check (attempts >= 0),
  sent_at             timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index notification_deliveries_notification_idx on public.notification_deliveries (notification_id);
create index notification_deliveries_org_idx          on public.notification_deliveries (org_id);
-- Finds the emails waiting for each person's daily digest.
create index notification_deliveries_digest_idx       on public.notification_deliveries (user_id)
  where status = 'waiting_digest';

-- Browser push addresses, one per device. Access: Self.
-- (Push arrives with the phone app; the table is ready for it.)
create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint     text not null check (endpoint ~ '^https://' and length(endpoint) <= 2048),
  p256dh       text not null check (length(p256dh) between 1 and 200),   -- the device's public key
  auth         text not null check (length(auth) between 1 and 100),     -- the device's push secret
  user_agent   text check (length(user_agent) <= 400),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  unique (user_id, endpoint)
);

-- Text-message consent: the proof of permission. Access: Read: Self.
-- Write: Server. NEVER edited: an opt-out is a new row, not a change, so
-- the original consent (wording, time, address, device) stays as it was.
-- Kept 7 years after the consent ends (the retention job removes older
-- rows; it is the only thing that may), so the person's link is cleared,
-- not the row, if the account is deleted.
create table public.sms_consents (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid references auth.users (id) on delete set null,
  phone           text not null check (phone ~ '^\+[1-9][0-9]{6,14}$'),   -- international format
  event           text not null check (event in ('opt_in', 'opt_out')),
  -- Which version of the consent wording the person saw (opt-ins only).
  wording_version text check (length(wording_version) between 1 and 50),
  -- Where it came from: the portal's settings, a STOP reply, the carrier
  -- (number gone), or the account's deletion.
  source          text not null check (source in ('portal', 'stop_reply', 'carrier', 'account_deleted')),
  ip              inet,
  user_agent      text check (length(user_agent) <= 400),
  created_at      timestamptz not null default now(),
  check (event <> 'opt_in' or wording_version is not null)
);
create index sms_consents_user_idx  on public.sms_consents (user_id, created_at desc);
create index sms_consents_phone_idx on public.sms_consents (phone, created_at desc);
create trigger never_edited_update before update or delete on public.sms_consents
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.sms_consents
  for each statement execute function private.never_edited();

-- Each person's own settings. Access: Self.
create table public.user_settings (
  user_id          uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  phone            text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  -- A time zone name such as "America/New_York". The server checks it is a
  -- real one before saving.
  time_zone        text not null default 'America/New_York'
                   check (time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' and length(time_zone) <= 64),
  language         text not null default 'en' check (language in ('en')),
  theme            text not null default 'dark' check (theme in ('dark', 'light', 'system')),
  marketing_opt_in boolean not null default false,
  digest_hour      smallint not null default 8 check (digest_hour between 0 and 23),  -- local hour of the daily digest
  quiet_start      time not null default '21:00',   -- no texts from...
  quiet_end        time not null default '08:00',   -- ...until (Build spec: 9 PM to 8 AM)
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 3. Audit
--    Invitations and text consent changes are recorded. The audit entry
--    keeps column names, not personal data (migration 20261208000700);
--    these columns are hidden on top of the name rule there.
-- ---------------------------------------------------------------------
create trigger audit after insert or update or delete on public.invitations
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.sms_consents
  for each row execute function private.audit_row_change();

insert into private.audit_redacted_columns (table_name, column_name) values
  ('invitations', 'email'),
  ('invitations', 'full_name'),
  ('invitations', 'token_hash'),            -- not secret, but no reason to copy it
  ('notifications', 'title'),
  ('notifications', 'body'),
  ('notifications', 'link'),
  ('notification_deliveries', 'detail'),    -- provider errors can quote the address
  ('push_subscriptions', 'endpoint'),
  ('push_subscriptions', 'p256dh'),
  ('push_subscriptions', 'auth'),
  ('push_subscriptions', 'user_agent'),
  ('sms_consents', 'phone'),
  ('sms_consents', 'ip'),
  ('sms_consents', 'user_agent'),
  ('user_settings', 'phone'),
  ('user_settings', 'time_zone');           -- says roughly where the person lives

-- ---------------------------------------------------------------------
-- 4. Rights: grant only what each table needs.
-- ---------------------------------------------------------------------
revoke all on public.invitations, public.notifications, public.notification_preferences,
  public.notification_deliveries, public.push_subscriptions, public.sms_consents, public.user_settings
  from public, anon, authenticated, service_role;

-- invitations: read every column except the hash; all writes go through the
-- functions above. The server key records how the email went out.
grant select (id, org_id, email, client_role, staff_role, full_name, invited_by, created_at, expires_at,
              sent_via, last_sent_at, accepted_at, accepted_by, revoked_at, revoked_by)
  on public.invitations to authenticated;
grant select on public.invitations to service_role;
grant update (sent_via, last_sent_at) on public.invitations to service_role;

-- notifications: read your own, and mark them read. Only the server creates them.
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant select, insert on public.notifications to service_role;

-- preferences and settings: your own, freely.
grant select, insert, update, delete on public.notification_preferences, public.user_settings to authenticated;
grant select on public.notification_preferences, public.user_settings to service_role;

-- deliveries: staff read; the server writes and records results.
grant select on public.notification_deliveries to authenticated;
grant select, insert on public.notification_deliveries to service_role;
grant update (status, detail, provider, provider_message_id, attempts, sent_at, updated_at)
  on public.notification_deliveries to service_role;

-- push addresses: your own, add and remove. The server reads them to send,
-- notes when one was used, and removes ones the browser has dropped.
grant select, insert, delete on public.push_subscriptions to authenticated;
grant select, delete on public.push_subscriptions to service_role;
grant update (last_used_at) on public.push_subscriptions to service_role;

-- text consent: read your own. Only the server adds rows; nobody changes them.
grant select on public.sms_consents to authenticated;
grant select, insert on public.sms_consents to service_role;

-- ---------------------------------------------------------------------
-- 5. Row-level security policies
-- ---------------------------------------------------------------------
alter table public.invitations              enable row level security;
alter table public.notifications            enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.notification_deliveries  enable row level security;
alter table public.push_subscriptions       enable row level security;
alter table public.sms_consents             enable row level security;
alter table public.user_settings            enable row level security;

-- invitations: a company's invites are read like its other rows ("Org": its
-- people, its assigned manager, admins, superadmins). Team invites are read
-- by holders of roles.manage. No insert, update or delete policy at all.
create policy "invitations: read" on public.invitations for select to authenticated
  using (
    (org_id is not null and (org_id in (select private.my_org_ids()) or (select private.is_admin())))
    or (org_id is null and (select private.has_permission('roles.manage', null)))
  );

-- notifications: yourself only. Marking read is the only change (column grant).
create policy "notifications: read own" on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));
create policy "notifications: mark own read" on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Self tables: preferences, push addresses and settings.
do $$
declare t text;
begin
  foreach t in array array['notification_preferences', 'push_subscriptions', 'user_settings']
  loop
    execute format('create policy "%1$s: read own" on public.%1$I for select to authenticated
      using (user_id = (select auth.uid()))', t);
    execute format('create policy "%1$s: add own" on public.%1$I for insert to authenticated
      with check (user_id = (select auth.uid()))', t);
    execute format('create policy "%1$s: remove own" on public.%1$I for delete to authenticated
      using (user_id = (select auth.uid()))', t);
  end loop;
end $$;
create policy "notification_preferences: change own" on public.notification_preferences for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "user_settings: change own" on public.user_settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- deliveries: staff who reach the client; team-wide ones (no company) only
-- admins and superadmins.
create policy "notification_deliveries: staff read" on public.notification_deliveries for select to authenticated
  using (
    (select private.is_admin())
    or ((select private.is_staff()) and org_id in (select private.my_org_ids()))
  );

-- text consent: read your own record.
create policy "sms_consents: read own" on public.sms_consents for select to authenticated
  using (user_id = (select auth.uid()));

-- The two safety locks on every new table: staff need two-factor, and
-- nothing changes while a superadmin is viewing as a client.
do $$
declare t text;
begin
  foreach t in array array['invitations', 'notifications', 'notification_preferences',
    'notification_deliveries', 'push_subscriptions', 'sms_consents', 'user_settings']
  loop
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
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
