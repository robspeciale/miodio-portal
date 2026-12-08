-- =====================================================================
-- Vault (saved logins) and run logging (stage 1)
--
-- What this file sets up, in plain words:
--
--   PART A. The vault: logins and keys a client shares with the team.
--     * public.vault_items       the label of each saved login (system name,
--                                a hint of the username, type, when it was
--                                last replaced). Never the secret itself.
--     * private.vault_secrets    the SEALED secret, one row per version. Only
--                                sealed bytes: the plain value is never stored.
--     * private.vault_keys       the PUBLIC half of each vault key pair. The
--                                private half lives only in a server
--                                environment variable (VAULT_SECRET_KEY),
--                                never in the database or the code.
--     * public.vault_access_log  every add, replace, reveal and delete, with
--                                the person, the reason and the time. Never
--                                edited. The client's Owner reads it, so they
--                                see who opened their saved logins and when.
--     How sealing works: src/lib/crypto/seal.ts (hybrid ML-KEM-768 + X25519
--     wraps a fresh AES-256-GCM key per secret). The portal's server seals a
--     secret BEFORE it reaches the database, and opens one only on the server,
--     inside the reveal step (src/lib/vault/service.ts).
--
--   PART B. The 30-day rule: saved logins are deleted 30 days after the work
--     ends (organizations.work_ended_at). In stage 1 only an admin's
--     "archive client" action sets that date. The deletion is a function a
--     scheduled job calls (public.vault_purge_expired); nothing schedules it
--     here.
--
--   PART C. Run logging: each automation the team builds for a client, its
--     secret key (stored only as a hash), and one row per run. Automations
--     report runs to POST /api/runs (src/app/api/runs/route.ts).
--
-- The same rules as the earlier migrations apply to every table in public:
-- row-level security on, rights granted one by one, both safety locks (staff
-- need two-factor; nothing changes while viewing as a client), audit entries.
-- =====================================================================

-- ---------------------------------------------------------------------
-- A1. Vault tables
-- ---------------------------------------------------------------------

-- The public halves of the vault key pairs. The server registers its key the
-- first time it seals something (public.vault_register_key below).
-- "fingerprint" is the hex SHA-256 of the public key: a short name for it.
-- retired_at: set when a key pair is replaced (yearly, or when a staff member
-- with reveal rights leaves). A retired key seals nothing new.
create table private.vault_keys (
  id          uuid primary key default gen_random_uuid(),
  public_key  bytea not null check (octet_length(public_key) = 1216),  -- ML-KEM-768 + X25519
  fingerprint text not null unique check (fingerprint ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now(),
  retired_at  timestamptz
);

-- One saved login. Labels only, so the screens can list them safely.
-- Type list: login (a username and password), api_key, other.
create table public.vault_items (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations (id) on delete cascade,
  system_name      text not null check (length(system_name) between 1 and 120),  -- e.g. "Stripe"
  username_hint    text check (length(username_hint) <= 120),                     -- e.g. "ro***@miodio.com"
  type             text not null default 'login' check (type in ('login', 'api_key', 'other')),
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  last_replaced_at timestamptz not null default now(),
  unique (id, org_id)   -- lets the sealed rows point to (item, org) together
);
create index vault_items_org_idx on public.vault_items (org_id);
create index vault_items_creator_idx on public.vault_items (created_by);

-- The sealed secret of each version of a saved login. These columns are the
-- parts of src/lib/crypto/seal.ts's SealedSecret, stored as raw bytes, with
-- their exact sizes checked so nothing but sealed data fits:
--   kem_ciphertext  1120 bytes  lets the private key recover the wrapping key
--   wrapped_key       48 bytes  the 32-byte data key, encrypted (+16-byte tag)
--   wrap_iv, iv       12 bytes  random starting values for AES-GCM
--   ciphertext      the secret, encrypted with the data key (+16-byte tag)
-- The org id and item id are bound into the encryption, so a sealed row
-- copied onto another item or client refuses to open.
-- Deleting the item deletes every version (on delete cascade).
create table private.vault_secrets (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null,
  item_id        uuid not null,
  version        int not null check (version >= 1),
  key_id         uuid not null references private.vault_keys (id) on delete restrict,
  format         smallint not null check (format = 1),   -- seal.ts format version
  kem_ciphertext bytea not null check (octet_length(kem_ciphertext) = 1120),
  wrapped_key    bytea not null check (octet_length(wrapped_key) = 48),
  wrap_iv        bytea not null check (octet_length(wrap_iv) = 12),
  iv             bytea not null check (octet_length(iv) = 12),
  ciphertext     bytea not null check (octet_length(ciphertext) between 17 and 32768),
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (item_id, version),
  foreign key (item_id, org_id) references public.vault_items (id, org_id) on delete cascade
);
create index vault_secrets_org_idx on private.vault_secrets (org_id);
create index vault_secrets_key_idx on private.vault_secrets (key_id);

-- Every add, replace, reveal and delete. Never edited. Kept 7 years (the
-- audit trail class), so it has no foreign keys to rows that are deleted
-- sooner, and it keeps the names as text from the time of the event.
-- Action list: add, replace, reveal, delete, expired (deleted by the 30-day
-- rule; no person).
create table public.vault_access_log (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),
  org_id         uuid not null,
  item_id        uuid not null,
  system_name    text not null,                    -- the label at the time
  action         text not null check (action in ('add', 'replace', 'reveal', 'delete', 'expired')),
  -- No foreign key: a never-edited row cannot be "set null" when an account
  -- is deleted (the update would be refused). The name stays as text.
  actor_id       uuid,
  actor_name     text check (length(actor_name) <= 200),
  actor_is_staff boolean not null default false,
  reason         text check (length(reason) between 10 and 500),
  check (action <> 'reveal' or reason is not null),          -- a reveal always has a reason
  check (action = 'expired' or actor_id is not null)         -- only the 30-day rule has no person
);
create index vault_access_log_org_idx  on public.vault_access_log (org_id, at desc);
create index vault_access_log_item_idx on public.vault_access_log (item_id);
create index vault_access_log_actor_idx on public.vault_access_log (actor_id);

-- ---------------------------------------------------------------------
-- A2. Vault helpers
-- ---------------------------------------------------------------------

-- How many seconds ago this session entered an authenticator-app code.
-- Supabase puts each sign-in step in the token's "amr" list, for example
--   "amr": [{"method": "password", "timestamp": 1765200000},
--           {"method": "totp", "timestamp": 1765200300}]
-- Returns null when there is no such step (no code entered in this sign-in).
create function private.two_factor_age_seconds() returns numeric
language sql stable set search_path = ''
as $$
  select extract(epoch from now()) - max((m ->> 'timestamp')::numeric)
    from jsonb_array_elements(
           case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr'
                else '[]'::jsonb end) as m
   where m ->> 'method' = 'totp'
     and (m ->> 'timestamp') ~ '^[0-9]{1,12}$'
$$;

-- The name to write in the access log for the signed-in person: the team
-- member's full name, else the client's display name, else their email.
create function private.vault_actor_name() returns text
language sql stable security definer set search_path = ''
as $$
  select left(coalesce(
    (select s.full_name from public.staff_members s where s.user_id = (select auth.uid())),
    (select nullif(p.display_name, '') from public.profiles p where p.user_id = (select auth.uid())),
    (select auth.jwt() ->> 'email'),
    'Unknown'), 200)
$$;

-- Turns base64 text into bytes, or null if it is not valid base64.
create function private.from_base64(v text) returns bytea
language plpgsql immutable set search_path = ''
as $$
begin
  return decode(v, 'base64');
exception when others then
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- A3. Vault actions. They run as the database owner ("security definer")
--     and check the caller's permission themselves. The browser never sees
--     a sealed or plain secret: only the portal's server calls these.
-- ---------------------------------------------------------------------

-- Server only: records the public half of the server's key pair, once.
-- Returns its fingerprint. Calling it again with the same key changes nothing.
create function public.vault_register_key(p_public_key text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_key bytea := private.from_base64(p_public_key);
  v_fp  text;
begin
  if v_key is null or octet_length(v_key) <> 1216 then
    raise exception 'Not a vault public key' using errcode = 'check_violation';
  end if;
  v_fp := encode(sha256(v_key), 'hex');
  insert into private.vault_keys (public_key, fingerprint) values (v_key, v_fp)
  on conflict (fingerprint) do nothing;
  return v_fp;
end;
$$;

-- Adds a saved login, or replaces the secret of an existing one.
--   p_item         the item's id. The server picks it for a new item, because
--                  the id is sealed into the secret.
--   p_key          fingerprint of the key the server sealed with
--   p_sealed       the sealed secret: {v, kemCiphertext, wrappedKey, wrapIv,
--                  iv, ciphertext}, base64 text as seal.ts makes it
-- Needs vault.add for the organization (client Owners and Members, the
-- assigned manager, admins, superadmins; staff only after two-factor), and
-- never while viewing as a client. Returns 'add' or 'replace'.
create function public.vault_save(
  p_item uuid, p_org uuid, p_system_name text, p_username_hint text, p_type text,
  p_key text, p_sealed jsonb
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_existing public.vault_items%rowtype;
  v_key_id   uuid;
  v_version  int;
  v_action   text;
begin
  if p_item is null or p_org is null
     or (select private.viewing_org()) is not null
     or not private.has_permission('vault.add', p_org) then
    raise exception 'Not allowed to save a login here' using errcode = 'insufficient_privilege';
  end if;

  -- The key must be one the server registered and has not retired.
  select k.id into v_key_id from private.vault_keys k
   where k.fingerprint = p_key and k.retired_at is null;
  if v_key_id is null then
    raise exception 'Unknown or retired vault key' using errcode = 'check_violation';
  end if;

  if jsonb_typeof(p_sealed) <> 'object' or (p_sealed ->> 'v') is distinct from '1' then
    raise exception 'Not a sealed secret' using errcode = 'check_violation';
  end if;

  -- Lock the item (if it exists) so two saves cannot get the same version.
  select * into v_existing from public.vault_items where id = p_item for update;
  if found then
    -- Same answer as "not allowed" when the item belongs to someone else,
    -- so ids cannot be probed.
    if v_existing.org_id <> p_org then
      raise exception 'Not allowed to save a login here' using errcode = 'insufficient_privilege';
    end if;
    update public.vault_items
       set system_name = p_system_name, username_hint = p_username_hint,
           type = coalesce(p_type, v_existing.type), last_replaced_at = now()
     where id = p_item;
    v_action := 'replace';
  else
    insert into public.vault_items (id, org_id, system_name, username_hint, type, created_by)
    values (p_item, p_org, p_system_name, p_username_hint, coalesce(p_type, 'login'), (select auth.uid()));
    v_action := 'add';
  end if;

  select coalesce(max(version), 0) + 1 into v_version
    from private.vault_secrets where item_id = p_item;

  -- Wrong sizes or bad base64 (decoded to null) are refused by the table's checks.
  insert into private.vault_secrets
    (org_id, item_id, version, key_id, format, kem_ciphertext, wrapped_key, wrap_iv, iv, ciphertext, created_by)
  values
    (p_org, p_item, v_version, v_key_id, 1,
     private.from_base64(p_sealed ->> 'kemCiphertext'), private.from_base64(p_sealed ->> 'wrappedKey'),
     private.from_base64(p_sealed ->> 'wrapIv'), private.from_base64(p_sealed ->> 'iv'),
     private.from_base64(p_sealed ->> 'ciphertext'), (select auth.uid()));

  insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id, actor_name, actor_is_staff)
  values (p_org, p_item, p_system_name, v_action, (select auth.uid()), private.vault_actor_name(),
          (select private.is_staff()));
  -- The audit entry comes from the audit trigger on vault_items.
  return v_action;
end;
$$;

-- The first step of a reveal: checks the rules, writes the access log and
-- the audit entry, and hands the SEALED secret to the portal's server, which
-- alone can open it with the private key (src/lib/vault/service.ts).
-- Rules:
--   * vault.reveal for the organization (assigned manager, admins,
--     superadmins; never a client), and never while viewing as a client;
--   * an authenticator-app code entered in the last 5 minutes;
--   * a typed reason of 10 to 500 characters.
-- Returns {org_id, key, sealed} for the newest version.
create function public.vault_reveal(p_item uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_item   public.vault_items%rowtype;
  v_secret record;
  v_reason text := trim(coalesce(p_reason, ''));
  v_log_id bigint;
begin
  select * into v_item from public.vault_items where id = p_item;
  if not found
     or (select private.viewing_org()) is not null
     or not private.has_permission('vault.reveal', v_item.org_id) then
    raise exception 'Not allowed to reveal this login' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(private.two_factor_age_seconds(), 1e9) > 300 then
    raise exception 'A fresh two-factor check is needed' using errcode = 'insufficient_privilege';
  end if;
  if length(v_reason) not between 10 and 500 then
    raise exception 'A reason of 10 to 500 characters is needed' using errcode = 'check_violation';
  end if;

  select s.*, k.fingerprint into v_secret
    from private.vault_secrets s join private.vault_keys k on k.id = s.key_id
   where s.item_id = p_item
   order by s.version desc limit 1;

  insert into public.vault_access_log
    (org_id, item_id, system_name, action, actor_id, actor_name, actor_is_staff, reason)
  values (v_item.org_id, p_item, v_item.system_name, 'reveal', (select auth.uid()),
          private.vault_actor_name(), (select private.is_staff()), v_reason)
  returning id into v_log_id;

  -- The reason is the team member's own justification and is kept, like a
  -- view-as reason. No part of the secret goes into the audit log.
  perform private.write_audit('vault.reveal', v_item.org_id, 'vault_items', p_item::text,
    'Revealed a saved login', jsonb_build_object('reason', v_reason, 'access_log_id', v_log_id,
                                                  'version', v_secret.version));

  return jsonb_build_object(
    'org_id', v_item.org_id,
    'key', v_secret.fingerprint,
    'sealed', jsonb_build_object(
      'v', v_secret.format,
      -- encode() breaks long base64 into lines; take the line breaks out.
      'kemCiphertext', replace(encode(v_secret.kem_ciphertext, 'base64'), E'\n', ''),
      'wrappedKey',    replace(encode(v_secret.wrapped_key, 'base64'), E'\n', ''),
      'wrapIv',        replace(encode(v_secret.wrap_iv, 'base64'), E'\n', ''),
      'iv',            replace(encode(v_secret.iv, 'base64'), E'\n', ''),
      'ciphertext',    replace(encode(v_secret.ciphertext, 'base64'), E'\n', '')));
end;
$$;

-- Deletes a saved login and every sealed version of it.
-- Needs vault.delete (client Owners, admins, superadmins), never while viewing.
create function public.vault_delete(p_item uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.vault_items%rowtype;
begin
  select * into v_item from public.vault_items where id = p_item for update;
  if not found
     or (select private.viewing_org()) is not null
     or not private.has_permission('vault.delete', v_item.org_id) then
    raise exception 'Not allowed to delete this login' using errcode = 'insufficient_privilege';
  end if;
  insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id, actor_name, actor_is_staff)
  values (v_item.org_id, p_item, v_item.system_name, 'delete', (select auth.uid()),
          private.vault_actor_name(), (select private.is_staff()));
  -- Removes the sealed rows too (on delete cascade). The audit trigger on
  -- vault_items records the deletion.
  delete from public.vault_items where id = p_item;
end;
$$;

-- ---------------------------------------------------------------------
-- B. The 30-day rule for saved logins
-- ---------------------------------------------------------------------

-- organizations.work_ended_at already exists (migration 20261208000100,
-- "data retention counts from here"). In stage 1 only an admin's archive
-- action sets it. This guard stops anyone changing it straight through the
-- API (an Owner may edit their company's row with org.settings), so a client
-- cannot start or stop the 30-day clock themselves. The archive function
-- below runs as the database owner and the server's secret key is trusted,
-- so both pass.
create function private.work_ended_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and ((tg_op = 'INSERT' and new.work_ended_at is not null)
          or (tg_op = 'UPDATE' and new.work_ended_at is distinct from old.work_ended_at)) then
    raise exception 'Only the archive action sets when work ended'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger work_ended_guard before insert or update on public.organizations
  for each row execute function private.work_ended_guard();

-- An admin archives a client: the organization becomes "past" and the work
-- ends now. Saved logins are deleted 30 days later by vault_purge_expired.
-- Needs clients.manage (admins and superadmins, after two-factor). Archiving
-- an organization that is already archived keeps its first end date.
create function public.archive_organization(p_org uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null
     or not private.has_permission('clients.manage', null) then
    raise exception 'Not allowed to archive a client' using errcode = 'insufficient_privilege';
  end if;
  update public.organizations
     set status = 'past', work_ended_at = coalesce(work_ended_at, now())
   where id = p_org;
  if not found then
    raise exception 'No such organization' using errcode = 'no_data_found';
  end if;
  perform private.write_audit('org.archive', p_org, 'organizations', p_org::text,
    'Archived a client. Saved logins will be deleted in 30 days.', '{}'::jsonb);
end;
$$;

-- For a scheduled job (server only, never scheduled here): deletes every
-- saved login, with all its sealed versions, of each organization whose work
-- ended more than 30 days ago. It reads the clock itself, so a call made
-- early deletes nothing. Writes an "expired" access-log row per login and
-- one audit entry per organization. Returns how many logins it deleted.
-- Safe to run twice: the second run finds nothing to do.
-- (Deletion holds arrive with the stage 3 retention work.)
create function public.vault_purge_expired() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_org   record;
  v_n     int;
  v_total int := 0;
begin
  for v_org in
    select o.id from public.organizations o
     where o.work_ended_at is not null
       and o.work_ended_at <= now() - interval '30 days'
       and exists (select 1 from public.vault_items i where i.org_id = o.id)
  loop
    insert into public.vault_access_log (org_id, item_id, system_name, action)
    select i.org_id, i.id, i.system_name, 'expired' from public.vault_items i where i.org_id = v_org.id;
    delete from public.vault_items where org_id = v_org.id;   -- sealed rows go too
    get diagnostics v_n = row_count;
    perform private.write_audit('vault.expired', v_org.id, 'vault_items', null,
      'Saved logins deleted 30 days after work ended', jsonb_build_object('deleted', v_n));
    v_total := v_total + v_n;
  end loop;
  return v_total;
end;
$$;

-- ---------------------------------------------------------------------
-- C1. Run logging tables
-- ---------------------------------------------------------------------

-- Each bot or automation built for a client.
-- Status list: active (reports runs), paused (still reports, shown as paused),
-- retired (switched off for good; its reports are refused).
-- minutes_per_task: the minutes saved per task, as agreed with the client.
create table public.automations (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations (id) on delete cascade,
  project_id       uuid,                                      -- optional
  name             text not null check (length(name) between 1 and 200),
  status           text not null default 'active' check (status in ('active', 'paused', 'retired')),
  minutes_per_task numeric(7, 2) not null default 0 check (minutes_per_task between 0 and 1440),
  created_at       timestamptz not null default now(),
  unique (id, org_id),
  foreign key (project_id, org_id) references public.projects (id, org_id) on delete set null (project_id)
);
create index automations_org_idx     on public.automations (org_id);
create index automations_project_idx on public.automations (project_id);

-- The secret key each automation reports with, stored only as a SHA-256
-- hash. The key looks like "mdr_<key id>_<secret>"; key_id finds the row,
-- and the server compares the hash of <secret> in constant time
-- (src/lib/runs/token.ts). One key per automation: issuing a new one
-- replaces the old.
create table private.automation_keys (
  automation_id uuid primary key references public.automations (id) on delete cascade,
  org_id        uuid not null,
  key_id        uuid not null unique,
  token_hash    text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now()
);
create index automation_keys_org_idx on private.automation_keys (org_id);

-- One row per run. Never edited. Written only by the server.
-- external_id: the automation's own id for the run, so a report sent twice
-- is stored once. Result list: success, partial, failed.
-- minutes_saved = tasks_done x the automation's minutes_per_task at the time.
-- Deliberately no free text from the automation: nothing it sends can put a
-- password or a customer's data in this table.
create table public.automation_runs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  automation_id uuid not null,
  external_id   text not null check (external_id ~ '^[A-Za-z0-9._:-]{1,100}$'),
  result        text not null check (result in ('success', 'partial', 'failed')),
  tasks_done    int not null check (tasks_done between 0 and 1000000),
  minutes_saved numeric(14, 2) not null check (minutes_saved >= 0),
  started_at    timestamptz,
  finished_at   timestamptz not null,
  received_at   timestamptz not null default now(),
  check (started_at is null or started_at <= finished_at),
  unique (automation_id, external_id),
  -- An automation with runs cannot be deleted (retire it instead): its runs
  -- are the client's record until the retention job removes both.
  foreign key (automation_id, org_id) references public.automations (id, org_id) on delete restrict
);
create index automation_runs_org_idx        on public.automation_runs (org_id, finished_at desc);
create index automation_runs_automation_idx on public.automation_runs (automation_id, finished_at desc);

-- ---------------------------------------------------------------------
-- C2. Run logging actions
-- ---------------------------------------------------------------------

-- Staff issue (or replace) an automation's secret key. The server makes the
-- key, shows it once, and passes only its id and hash here.
-- Needs projects.manage for the automation's organization.
create function public.issue_automation_key(p_automation uuid, p_key_id uuid, p_token_hash text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_auto public.automations%rowtype;
begin
  select * into v_auto from public.automations where id = p_automation;
  if not found
     or (select private.viewing_org()) is not null
     or not private.has_permission('projects.manage', v_auto.org_id) then
    raise exception 'Not allowed to issue a key for this automation' using errcode = 'insufficient_privilege';
  end if;
  insert into private.automation_keys (automation_id, org_id, key_id, token_hash, created_by)
  values (p_automation, v_auto.org_id, p_key_id, p_token_hash, (select auth.uid()))
  on conflict (automation_id) do update
    set key_id = excluded.key_id, token_hash = excluded.token_hash,
        created_by = excluded.created_by, created_at = now();
  -- Never the hash or the key in the audit log: just that it happened.
  perform private.write_audit('automations.key_issued', v_auto.org_id, 'automations', p_automation::text,
    'Issued a new reporting key for an automation', '{}'::jsonb);
end;
$$;

-- Server only: finds the key row for a key id, so the server can compare
-- the hash itself in constant time. Returns no row for an unknown key id.
create function public.automation_key_lookup(p_key_id uuid)
returns table (automation_id uuid, org_id uuid, token_hash text, status text)
language sql stable security definer set search_path = ''
as $$
  select k.automation_id, k.org_id, k.token_hash, a.status
    from private.automation_keys k join public.automations a on a.id = k.automation_id
   where k.key_id = p_key_id
$$;

-- Server only: stores one run, after the server checked the automation's key.
-- A report whose (automation, external_id) is already stored changes nothing
-- and comes back with duplicate = true. A retired automation is refused.
create function public.record_automation_run(
  p_automation uuid, p_external_id text, p_result text, p_tasks_done int,
  p_started_at timestamptz, p_finished_at timestamptz
) returns table (run_id uuid, duplicate boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  v_auto public.automations%rowtype;
  v_id   uuid;
begin
  select * into v_auto from public.automations where id = p_automation;
  if not found or v_auto.status = 'retired' then
    raise exception 'This automation does not accept reports' using errcode = 'check_violation';
  end if;
  insert into public.automation_runs
    (org_id, automation_id, external_id, result, tasks_done, minutes_saved, started_at, finished_at)
  values
    (v_auto.org_id, p_automation, p_external_id, p_result, p_tasks_done,
     p_tasks_done * v_auto.minutes_per_task, p_started_at, coalesce(p_finished_at, now()))
  on conflict (automation_id, external_id) do nothing
  returning id into v_id;
  if v_id is null then
    select r.id into v_id from public.automation_runs r
     where r.automation_id = p_automation and r.external_id = p_external_id;
    return query select v_id, true;
  else
    return query select v_id, false;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- D. Never-edited tables (same trigger as approval decisions)
-- ---------------------------------------------------------------------
create trigger never_edited_update before update or delete on public.vault_access_log
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.vault_access_log
  for each statement execute function private.never_edited();
create trigger never_edited_update before update or delete on public.automation_runs
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.automation_runs
  for each statement execute function private.never_edited();

-- ---------------------------------------------------------------------
-- E. Who may call which function
--    (Supabase lets everyone call a new public function unless told not to.)
-- ---------------------------------------------------------------------
revoke all on function public.vault_save(uuid, uuid, text, text, text, text, jsonb),
  public.vault_reveal(uuid, text), public.vault_delete(uuid),
  public.archive_organization(uuid), public.issue_automation_key(uuid, uuid, text)
  from public, anon;
grant execute on function public.vault_save(uuid, uuid, text, text, text, text, jsonb),
  public.vault_reveal(uuid, text), public.vault_delete(uuid),
  public.archive_organization(uuid), public.issue_automation_key(uuid, uuid, text)
  to authenticated;

-- Server only (the secret key): registering the vault key, the 30-day job,
-- and the two steps of storing a run.
revoke all on function public.vault_register_key(text), public.vault_purge_expired(),
  public.automation_key_lookup(uuid),
  public.record_automation_run(uuid, text, text, int, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.vault_register_key(text), public.vault_purge_expired(),
  public.automation_key_lookup(uuid),
  public.record_automation_run(uuid, text, text, int, timestamptz, timestamptz)
  to service_role;

-- New private helpers: nobody calls them directly (20261208000600 already
-- locks new private functions; this says it again for these three).
revoke all on function private.two_factor_age_seconds(), private.vault_actor_name(),
  private.from_base64(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- F. Rights on the tables. Nothing relies on defaults.
-- ---------------------------------------------------------------------

-- Private tables: no API role at all. Only the functions above (running as
-- the owner) read and write them. Row-level security on with no policies is
-- a second lock.
revoke all on private.vault_keys, private.vault_secrets, private.automation_keys
  from public, anon, authenticated, service_role;
alter table private.vault_keys      enable row level security;
alter table private.vault_secrets   enable row level security;
alter table private.automation_keys enable row level security;

revoke all on public.vault_items, public.vault_access_log, public.automations,
  public.automation_runs from public, anon, authenticated, service_role;

-- Vault labels and the access log: read only. Every change goes through the
-- functions above, which also write the access log.
grant select on public.vault_items, public.vault_access_log to authenticated;
-- Automations: projects.manage adds, edits and removes (policies below).
-- Column lists keep the id and the organization out of reach of edits.
grant select, delete on public.automations to authenticated;
grant insert (org_id, project_id, name, status, minutes_per_task),
      update (project_id, name, status, minutes_per_task)
  on public.automations to authenticated;
-- Runs: read only. The server writes them through record_automation_run.
grant select on public.automation_runs to authenticated;

-- The server's secret key: reads (for jobs such as the monthly value
-- report). Its writes go through the functions above.
grant select on public.vault_items, public.vault_access_log, public.automations,
  public.automation_runs to service_role;

-- ---------------------------------------------------------------------
-- G. Row-level security policies
-- ---------------------------------------------------------------------
alter table public.vault_items      enable row level security;
alter table public.vault_access_log enable row level security;
alter table public.automations      enable row level security;
alter table public.automation_runs  enable row level security;

-- vault_items: "Org" read (the client's people, the assigned manager, admins).
create policy "vault_items: read" on public.vault_items for select to authenticated
  using (org_id in (select private.my_org_ids()) or (select private.is_admin()));

-- vault_access_log: vault.view_log reads (client Owners for their company,
-- the assigned manager, admins, superadmins). This is how a client sees who
-- opened their saved logins, with the name and the time.
create policy "vault_access_log: read" on public.vault_access_log for select to authenticated
  using (private.has_permission('vault.view_log', org_id));

-- While viewing as a client, vault contents are hidden (the plan's view-as
-- rules): no labels and no access log.
create policy "vault_items: hidden while viewing as" on public.vault_items
  as restrictive for select to authenticated
  using ((select private.viewing_org()) is null);
create policy "vault_access_log: hidden while viewing as" on public.vault_access_log
  as restrictive for select to authenticated
  using ((select private.viewing_org()) is null);

-- automations: "Org" read; projects.manage adds, changes and removes.
create policy "automations: read" on public.automations for select to authenticated
  using (org_id in (select private.my_org_ids()) or (select private.is_admin()));
create policy "automations: add" on public.automations for insert to authenticated
  with check (private.has_permission('projects.manage', org_id));
create policy "automations: change" on public.automations for update to authenticated
  using (private.has_permission('projects.manage', org_id))
  with check (private.has_permission('projects.manage', org_id));
create policy "automations: remove" on public.automations for delete to authenticated
  using (private.has_permission('projects.manage', org_id));

-- automation_runs: results.view reads (client Owners and Members, the
-- assigned manager, admins, superadmins).
create policy "automation_runs: read" on public.automation_runs for select to authenticated
  using (private.has_permission('results.view', org_id));

-- Both safety locks on every table in this file.
do $$
declare t text;
begin
  foreach t in array array['vault_items', 'vault_access_log', 'automations', 'automation_runs']
  loop
    -- Staff see and change nothing until this session has passed two-factor.
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
    -- Nothing changes while a superadmin is viewing as a client.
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

-- ---------------------------------------------------------------------
-- H. Audit entries
-- ---------------------------------------------------------------------
-- Every change to a saved login's labels and to an automation writes an
-- audit entry. Left out on purpose:
--   * vault_access_log: it IS a log, and each function that writes to it
--     also writes the audit entry (or the vault_items trigger does);
--   * automation_runs: machine-written, possibly thousands a day, never
--     edited, and itself the record of each run;
--   * the private tables: their rows hold sealed bytes and key hashes,
--     which must never be copied into the 7-year audit log.
create trigger audit after insert or update or delete on public.vault_items
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.automations
  for each row execute function private.audit_row_change();

-- Free-text and personal columns of the new tables are hidden in the audit
-- log (see migration 20261208000700).
insert into private.audit_redacted_columns (table_name, column_name) values
  ('vault_items', 'system_name'),      -- can name a person ("Jane's Gmail")
  ('vault_items', 'username_hint'),    -- part of a username or email
  ('automations', 'name'),
  -- vault_access_log has no audit trigger (see above); listed anyway so a
  -- trigger added later cannot copy names into the 7-year log.
  ('vault_access_log', 'system_name'),
  ('vault_access_log', 'actor_name');
