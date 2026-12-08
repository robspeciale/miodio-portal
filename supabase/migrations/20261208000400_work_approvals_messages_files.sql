-- =====================================================================
-- Client work (stage 1): projects, approvals, messages and files
--
-- What this file sets up, in plain words:
--   1. Work: each client's projects, their milestones and short updates.
--   2. Files: a record for every uploaded file, and a private storage
--      bucket ("org-files") whose first folder is always the org_id.
--   3. Approvals: items the client approves, their versions, comments
--      pinned to a spot, and the decisions (approve / request changes).
--   4. Messages: threads, messages (with staff-only internal notes) and
--      last-read times for unread badges.
--
-- The same rules as the permission core apply to every table here:
--   * Row-level security on, and rights granted one by one.
--   * Reading follows "Org": the client's own people, the manager
--     assigned to them, admins and superadmins.
--   * Changing needs a permission key, checked by private.has_permission.
--   * Two safety locks: staff need two-factor, and nothing can be
--     changed while a superadmin is viewing as a client.
--   * Every change writes an audit entry.
--
-- Child rows (a milestone, a comment, a message...) carry their own org_id
-- AND point to their parent through (parent id, org_id) together. The
-- database then refuses a child whose org_id differs from its parent's, so
-- a row can never be filed under the wrong client.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Small helpers used below
-- ---------------------------------------------------------------------

-- The IP address of the person making the request, from the first entry of
-- the "x-forwarded-for" header (the same way private.write_audit reads it).
-- Returns null when the header is missing or does not look like an address.
create function private.request_ip() returns inet
language sql stable set search_path = ''
as $$
  select case when v ~ '^[0-9a-fA-F.:]+$' then v::inet end
    from (select trim(split_part(coalesce(private.request_header('x-forwarded-for'), ''), ',', 1)) as v) x
$$;

-- Trigger for "never edited" tables: refuses every change and removal.
-- The only way out is the retention job (stage 3), which switches on
-- "app.retention_delete" for its own transaction, like the audit log.
create function private.never_edited() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.retention_delete', true) = 'on' then
    return old;
  end if;
  raise exception '% rows can never be changed or deleted', tg_table_name
    using errcode = 'insufficient_privilege';
end;
$$;

-- The organization a storage path belongs to: its first folder, read as an
-- org id. Returns null for anything that is not a proper id, so a made-up
-- path matches nobody's organization.
create function private.storage_org(object_name text) returns uuid
language sql stable set search_path = ''
as $$
  select case
           when (storage.foldername(object_name))[1]
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           then (storage.foldername(object_name))[1]::uuid
         end
$$;

grant execute on function private.request_ip(), private.storage_org(text) to authenticated;

-- ---------------------------------------------------------------------
-- 2. Work: projects, milestones, updates
--    Access: Read: Org. Write: projects.manage (managers, admins, superadmins).
-- ---------------------------------------------------------------------

-- One piece of work for a client.
-- Status list: planning (scoping, not started), in_progress (being built),
-- waiting_on_client (blocked on the client: content, access, an approval),
-- live (delivered and running), done (finished and closed).
create table public.projects (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  name        text not null check (length(name) between 1 and 200),
  -- The offer this project delivers. The offers catalog arrives in a later
  -- stage; its foreign key is added then.
  offer_id    uuid,
  status      text not null default 'planning'
              check (status in ('planning', 'in_progress', 'waiting_on_client', 'live', 'done')),
  manager_id  uuid references public.staff_members (user_id) on delete set null,
  start_date  date,
  due_date    date,
  summary     text check (length(summary) <= 4000),
  created_at  timestamptz not null default now(),
  unique (id, org_id)   -- lets child rows point to (project, org) together
);
create index projects_org_idx     on public.projects (org_id);
create index projects_manager_idx on public.projects (manager_id);

-- Ordered steps of a project.
-- Status list: upcoming, in_progress, waiting_on_client, done.
create table public.project_milestones (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  project_id   uuid not null,
  position     int not null default 0,          -- display order, smallest first
  title        text not null check (length(title) between 1 and 200),
  due_date     date,
  status       text not null default 'upcoming'
               check (status in ('upcoming', 'in_progress', 'waiting_on_client', 'done')),
  completed_at timestamptz,
  created_at   timestamptz not null default now(),
  foreign key (project_id, org_id) references public.projects (id, org_id) on delete cascade
);
create index project_milestones_org_idx     on public.project_milestones (org_id);
create index project_milestones_project_idx on public.project_milestones (project_id, position);

-- Short status posts shown on the client home.
create table public.project_updates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null,
  author_id  uuid default auth.uid() references auth.users (id) on delete set null,
  body       text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  foreign key (project_id, org_id) references public.projects (id, org_id) on delete cascade
);
create index project_updates_org_idx     on public.project_updates (org_id);
create index project_updates_project_idx on public.project_updates (project_id, created_at desc);

-- ---------------------------------------------------------------------
-- 3. Files: records only. The bytes sit in the private "org-files" bucket,
--    under a path that starts with the org_id.
--    Access: Read: Org. Add: files.use, as yourself.
--    Delete: your own file (with files.use), or any file with files.delete.
-- ---------------------------------------------------------------------
create table public.files (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  project_id   uuid,                                 -- optional
  name         text not null check (length(name) between 1 and 255),
  size_bytes   bigint not null check (size_bytes >= 0),
  mime_type    text not null check (length(mime_type) between 1 and 255),
  sha256       text not null check (sha256 ~ '^[0-9a-f]{64}$'),   -- fingerprint
  uploaded_by  uuid default auth.uid() references auth.users (id) on delete set null,
  -- Where the bytes are in the bucket. Must start with "<org_id>/".
  storage_path text not null unique
               check (split_part(storage_path, '/', 1) = org_id::text and length(storage_path) <= 1024),
  created_at   timestamptz not null default now(),
  unique (id, org_id),
  foreign key (project_id, org_id) references public.projects (id, org_id) on delete set null (project_id)
);
create index files_org_idx      on public.files (org_id);
create index files_project_idx  on public.files (project_id);
create index files_uploader_idx on public.files (uploaded_by);

-- ---------------------------------------------------------------------
-- 4. Approvals
-- ---------------------------------------------------------------------

-- Something waiting on the client.
-- Type list: design, copy, document, automation, other.
-- Status list: waiting (on the client), approved, changes_requested,
-- withdrawn (the team pulled it back).
-- Only public.decide_approval can set approved or changes_requested, and only
-- public.post_approval_version can move the version on or set waiting again
-- (see the guard trigger below).
create table public.approval_items (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  project_id      uuid,                                -- optional
  title           text not null check (length(title) between 1 and 200),
  type            text not null default 'other'
                  check (type in ('design', 'copy', 'document', 'automation', 'other')),
  status          text not null default 'waiting'
                  check (status in ('waiting', 'approved', 'changes_requested', 'withdrawn')),
  due_date        date,
  current_version int not null default 0 check (current_version >= 0),  -- 0 until version 1 is posted
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (id, org_id),
  foreign key (project_id, org_id) references public.projects (id, org_id) on delete set null (project_id)
);
create index approval_items_org_idx     on public.approval_items (org_id, status);
create index approval_items_project_idx on public.approval_items (project_id);

-- Each version's content or file, with a change note. Never edited.
create table public.approval_versions (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  item_id     uuid not null,
  version     int not null check (version >= 1),
  content     text check (length(content) <= 100000),
  file_id     uuid,
  change_note text check (length(change_note) <= 2000),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  check (content is not null or file_id is not null),   -- a version shows something
  unique (item_id, version),
  unique (id, item_id),
  foreign key (item_id, org_id) references public.approval_items (id, org_id) on delete cascade,
  -- The file must belong to the same client. It cannot be deleted while a
  -- version uses it.
  foreign key (file_id, org_id) references public.files (id, org_id) on delete restrict
);
create index approval_versions_org_idx  on public.approval_versions (org_id);
create index approval_versions_file_idx on public.approval_versions (file_id);

-- Comments pinned to a spot in a version, and replies to them.
-- "anchor" says where the comment is pinned, for example
-- {"type": "text", "start": 120, "end": 134} or {"type": "point", "x": 0.42, "y": 0.18}.
-- Only the author can edit, and only the text and the resolved flag.
create table public.approval_comments (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  item_id    uuid not null,
  version_id uuid not null,
  parent_id  uuid,                                   -- set for a reply
  author_id  uuid default auth.uid() references auth.users (id) on delete set null,
  body       text not null check (length(body) between 1 and 4000),
  anchor     jsonb check (anchor is null or jsonb_typeof(anchor) = 'object'),
  resolved   boolean not null default false,
  created_at timestamptz not null default now(),
  unique (id, item_id),
  foreign key (item_id, org_id) references public.approval_items (id, org_id) on delete cascade,
  foreign key (version_id, item_id) references public.approval_versions (id, item_id) on delete cascade,
  foreign key (parent_id, item_id) references public.approval_comments (id, item_id) on delete cascade
);
create index approval_comments_org_idx     on public.approval_comments (org_id);
create index approval_comments_item_idx    on public.approval_comments (item_id, created_at);
create index approval_comments_version_idx on public.approval_comments (version_id);
create index approval_comments_parent_idx  on public.approval_comments (parent_id);
create index approval_comments_author_idx  on public.approval_comments (author_id);

-- Approve or request-changes records. Never edited. Written only by
-- public.decide_approval, which records the person, time, IP and device.
create table public.approval_decisions (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations (id) on delete cascade,
  item_id          uuid not null,
  version_id       uuid not null,
  decision         text not null check (decision in ('approved', 'changes_requested')),
  note             text check (length(note) <= 4000),
  decided_by       uuid references auth.users (id) on delete set null,
  decided_by_email text,      -- kept as text so the record still names the person
  decided_at       timestamptz not null default now(),
  ip               inet,
  user_agent       text check (length(user_agent) <= 400),
  foreign key (item_id, org_id) references public.approval_items (id, org_id) on delete cascade,
  foreign key (version_id, item_id) references public.approval_versions (id, item_id) on delete cascade
);
create index approval_decisions_org_idx  on public.approval_decisions (org_id);
create index approval_decisions_item_idx on public.approval_decisions (item_id, decided_at desc);

-- ---------------------------------------------------------------------
-- 5. Messages
-- ---------------------------------------------------------------------

-- A conversation per project or topic.
-- Status list: open, closed.
create table public.threads (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  project_id   uuid,                                 -- optional
  subject      text not null check (length(subject) between 1 and 200),
  status       text not null default 'open' check (status in ('open', 'closed')),
  assignee_id  uuid references public.staff_members (user_id) on delete set null,
  assistant_on boolean not null default true,        -- the AI assistant answers here
  created_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (id, org_id),
  foreign key (project_id, org_id) references public.projects (id, org_id) on delete set null (project_id)
);
create index threads_org_idx      on public.threads (org_id);
create index threads_project_idx  on public.threads (project_id);
create index threads_assignee_idx on public.threads (assignee_id);

-- Each message. kind: client, staff, assistant (the AI) or system (automatic
-- notices). An internal note is a staff message that clients never receive.
create table public.messages (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations (id) on delete cascade,
  thread_id        uuid not null,
  author_id        uuid default auth.uid() references auth.users (id) on delete set null,
  -- Filled in for the user: "staff" for the team, "client" for everyone else.
  kind             text not null default (case when private.is_staff() then 'staff' else 'client' end)
                   check (kind in ('client', 'staff', 'assistant', 'system')),
  body             text not null check (length(body) between 1 and 20000),
  -- Ids of rows in public.files. Reading a file still needs its own access.
  attachment_ids   uuid[] not null default '{}' check (cardinality(attachment_ids) <= 20),
  is_internal_note boolean not null default false,
  created_at       timestamptz not null default now(),
  check (not is_internal_note or kind = 'staff'),     -- only the team writes notes
  foreign key (thread_id, org_id) references public.threads (id, org_id) on delete cascade
);
create index messages_org_idx    on public.messages (org_id);
create index messages_thread_idx on public.messages (thread_id, created_at);
create index messages_author_idx on public.messages (author_id);

-- Last-read time per user per thread, for unread badges. Self only.
create table public.thread_reads (
  thread_id    uuid not null,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  org_id       uuid not null references public.organizations (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (thread_id, user_id),
  foreign key (thread_id, org_id) references public.threads (id, org_id) on delete cascade
);
create index thread_reads_user_idx on public.thread_reads (user_id);
create index thread_reads_org_idx  on public.thread_reads (org_id);

-- ---------------------------------------------------------------------
-- 6. Rules the database enforces
-- ---------------------------------------------------------------------

-- Versions and decisions are never edited.
create trigger never_edited_update before update or delete on public.approval_versions
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.approval_versions
  for each statement execute function private.never_edited();
create trigger never_edited_update before update or delete on public.approval_decisions
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.approval_decisions
  for each statement execute function private.never_edited();

-- Guard on approval items: when someone edits an item directly (through the
-- API, as "authenticated"), the status may only be set to withdrawn, and an
-- approved item cannot be withdrawn. Approving, requesting changes and
-- re-opening happen only inside the two functions below, which run as the
-- database owner.
create function private.approval_item_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' and new.status is distinct from old.status
     and (new.status <> 'withdrawn' or old.status = 'approved') then
    raise exception 'Only the client''s decision or a new version can change this status'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger approval_item_guard before update on public.approval_items
  for each row execute function private.approval_item_guard();

-- ---------------------------------------------------------------------
-- 7. Approval actions (security definer: they check permission themselves)
-- ---------------------------------------------------------------------

-- Staff post a new version of an item: adds the version, moves the item's
-- current version on, and sets it back to waiting, all in one step.
-- Needs approvals.request for the item's organization.
create function public.post_approval_version(
  p_item uuid, p_content text, p_file uuid default null, p_change_note text default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.approval_items%rowtype;
  v_id   uuid;
begin
  -- Lock the item so two people posting at once cannot get the same number.
  select * into v_item from public.approval_items where id = p_item for update;
  -- Same answer for "no such item" and "not yours", so ids cannot be probed.
  if not found
     or (select private.viewing_org()) is not null
     or not private.has_permission('approvals.request', v_item.org_id) then
    raise exception 'Not allowed to post a version of this item' using errcode = 'insufficient_privilege';
  end if;

  insert into public.approval_versions (org_id, item_id, version, content, file_id, change_note, created_by)
  values (v_item.org_id, p_item, v_item.current_version + 1, p_content, p_file, p_change_note,
          (select auth.uid()))
  returning id into v_id;

  update public.approval_items
     set current_version = v_item.current_version + 1, status = 'waiting'
   where id = p_item;
  return v_id;
end;
$$;

-- The client approves or requests changes on the current version.
-- Needs approvals.decide for the item's organization (Owners and Members
-- only: the team can never decide for a client), and never while viewing as.
-- Records the person, time, IP address and device, updates the item and
-- writes an audit entry.
create function public.decide_approval(p_item uuid, p_decision text, p_note text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_item    public.approval_items%rowtype;
  v_version uuid;
  v_id      uuid;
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

  insert into public.approval_decisions
    (org_id, item_id, version_id, decision, note, decided_by, decided_by_email, ip, user_agent)
  values
    (v_item.org_id, p_item, v_version, p_decision, p_note,
     (select auth.uid()), (select auth.jwt() ->> 'email'),
     private.request_ip(), left(private.request_header('user-agent'), 400))
  returning id into v_id;

  update public.approval_items set status = p_decision where id = p_item;

  perform private.write_audit(
    'approvals.decide', v_item.org_id, 'approval_items', p_item::text,
    case when p_decision = 'approved' then 'Approved: ' else 'Requested changes: ' end || v_item.title,
    jsonb_build_object('decision', p_decision, 'version', v_item.current_version, 'decision_id', v_id));
  return v_id;
end;
$$;

revoke all on function public.post_approval_version(uuid, text, uuid, text),
  public.decide_approval(uuid, text, text) from public, anon;
grant execute on function public.post_approval_version(uuid, text, uuid, text),
  public.decide_approval(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 8. Rights: grant only what each table needs. Column lists keep ids,
--    org_id, authors and counters out of reach of direct edits.
-- ---------------------------------------------------------------------
revoke all on public.projects, public.project_milestones, public.project_updates,
  public.files, public.approval_items, public.approval_versions, public.approval_comments,
  public.approval_decisions, public.threads, public.messages, public.thread_reads
  from public, anon, authenticated, service_role;

grant select, delete on public.projects, public.project_milestones, public.project_updates
  to authenticated;
grant insert (org_id, name, offer_id, status, manager_id, start_date, due_date, summary),
      update (name, offer_id, status, manager_id, start_date, due_date, summary)
  on public.projects to authenticated;
grant insert (org_id, project_id, position, title, due_date, status, completed_at),
      update (position, title, due_date, status, completed_at)
  on public.project_milestones to authenticated;
grant insert (org_id, project_id, body), update (body) on public.project_updates to authenticated;

grant select, delete on public.files to authenticated;
grant insert (org_id, project_id, name, size_bytes, mime_type, sha256, storage_path)
  on public.files to authenticated;

-- Items: no delete (decisions must survive); withdraw instead.
grant select on public.approval_items to authenticated;
grant insert (org_id, project_id, title, type, due_date),
      update (project_id, title, type, due_date, status)
  on public.approval_items to authenticated;
-- Versions and decisions: read only. They are written by the functions above.
grant select on public.approval_versions, public.approval_decisions to authenticated;
grant select on public.approval_comments to authenticated;
grant insert (org_id, item_id, version_id, parent_id, body, anchor),
      update (body, resolved)
  on public.approval_comments to authenticated;

grant select on public.threads to authenticated;
grant insert (org_id, project_id, subject),
      update (subject, status, assignee_id, assistant_on)
  on public.threads to authenticated;
-- Messages are not edited or deleted from the portal.
grant select on public.messages to authenticated;
grant insert (org_id, thread_id, kind, body, attachment_ids, is_internal_note)
  on public.messages to authenticated;
grant select, delete on public.thread_reads to authenticated;
grant insert (thread_id, org_id, last_read_at), update (last_read_at)
  on public.thread_reads to authenticated;

-- The server's secret key: reads, and writes assistant and system messages.
grant select on public.projects, public.project_milestones, public.project_updates,
  public.files, public.approval_items, public.approval_versions, public.approval_comments,
  public.approval_decisions, public.threads, public.messages, public.thread_reads
  to service_role;
grant insert on public.messages to service_role;

-- ---------------------------------------------------------------------
-- 9. Row-level security policies
--    "Org" read = the user's organizations, or every one for admins.
-- ---------------------------------------------------------------------
alter table public.projects           enable row level security;
alter table public.project_milestones enable row level security;
alter table public.project_updates    enable row level security;
alter table public.files              enable row level security;
alter table public.approval_items     enable row level security;
alter table public.approval_versions  enable row level security;
alter table public.approval_comments  enable row level security;
alter table public.approval_decisions enable row level security;
alter table public.threads            enable row level security;
alter table public.messages           enable row level security;
alter table public.thread_reads       enable row level security;

-- Read: Org, for every table here except messages (internal notes) and
-- thread_reads (self only).
do $$
declare t text;
begin
  foreach t in array array['projects', 'project_milestones', 'project_updates', 'files',
    'approval_items', 'approval_versions', 'approval_comments', 'approval_decisions', 'threads']
  loop
    execute format(
      'create policy "%1$s: read" on public.%1$I for select to authenticated
         using (org_id in (select private.my_org_ids()) or (select private.is_admin()))', t);
  end loop;
end $$;

-- Work tables: projects.manage adds, changes and removes.
do $$
declare t text;
begin
  foreach t in array array['projects', 'project_milestones', 'project_updates']
  loop
    execute format(
      'create policy "%1$s: add" on public.%1$I for insert to authenticated
         with check (private.has_permission(''projects.manage'', org_id))', t);
    execute format(
      'create policy "%1$s: change" on public.%1$I for update to authenticated
         using (private.has_permission(''projects.manage'', org_id))
         with check (private.has_permission(''projects.manage'', org_id))', t);
    execute format(
      'create policy "%1$s: remove" on public.%1$I for delete to authenticated
         using (private.has_permission(''projects.manage'', org_id))', t);
  end loop;
end $$;
-- An update is always posted under the poster's own name.
create policy "project_updates: author is yourself" on public.project_updates
  as restrictive for insert to authenticated
  with check (author_id = (select auth.uid()));

-- files: add with files.use, as yourself; remove your own, or any with files.delete.
create policy "files: add" on public.files for insert to authenticated
  with check (uploaded_by = (select auth.uid()) and private.has_permission('files.use', org_id));
create policy "files: remove" on public.files for delete to authenticated
  using (
    (uploaded_by = (select auth.uid()) and private.has_permission('files.use', org_id))
    or private.has_permission('files.delete', org_id)
  );

-- approval_items: approvals.request adds and changes (status rules: guard trigger).
create policy "approval_items: add" on public.approval_items for insert to authenticated
  with check (created_by = (select auth.uid()) and private.has_permission('approvals.request', org_id));
create policy "approval_items: change" on public.approval_items for update to authenticated
  using (private.has_permission('approvals.request', org_id))
  with check (private.has_permission('approvals.request', org_id));

-- approval_comments: approvals.comment adds, as yourself; only the author edits.
create policy "approval_comments: add" on public.approval_comments for insert to authenticated
  with check (author_id = (select auth.uid()) and private.has_permission('approvals.comment', org_id));
create policy "approval_comments: author edits" on public.approval_comments for update to authenticated
  using (author_id = (select auth.uid()) and private.has_permission('approvals.comment', org_id))
  with check (author_id = (select auth.uid()) and private.has_permission('approvals.comment', org_id));

-- threads: messages.use opens one, as yourself; staff who reach the client
-- assign, close and switch the assistant.
create policy "threads: open" on public.threads for insert to authenticated
  with check (created_by = (select auth.uid()) and private.has_permission('messages.use', org_id));
create policy "threads: staff manage" on public.threads for update to authenticated
  using ((select private.is_staff())
         and (org_id in (select private.my_org_ids()) or (select private.is_admin())))
  with check ((select private.is_staff())
              and (org_id in (select private.my_org_ids()) or (select private.is_admin())));

-- messages: clients get every message in their threads except internal notes.
create policy "messages: read" on public.messages for select to authenticated
  using (
    (org_id in (select private.my_org_ids()) or (select private.is_admin()))
    and (not is_internal_note or (select private.is_staff()))
  );
-- Send: messages.use, as yourself, with your own kind (staff or client).
-- Internal notes need messages.internal_notes. Assistant and system rows
-- come only from the server.
create policy "messages: send" on public.messages for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and private.has_permission('messages.use', org_id)
    and kind = case when (select private.is_staff()) then 'staff' else 'client' end
    and (not is_internal_note or private.has_permission('messages.internal_notes', org_id))
  );

-- thread_reads: each person reads and writes only their own rows, and only
-- for threads of an organization they can reach.
create policy "thread_reads: own" on public.thread_reads for select to authenticated
  using (user_id = (select auth.uid()));
create policy "thread_reads: add own" on public.thread_reads for insert to authenticated
  with check (user_id = (select auth.uid())
              and (org_id in (select private.my_org_ids()) or (select private.is_admin())));
create policy "thread_reads: change own" on public.thread_reads for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy "thread_reads: remove own" on public.thread_reads for delete to authenticated
  using (user_id = (select auth.uid()));

-- Both safety locks on every table in this file.
do $$
declare t text;
begin
  foreach t in array array['projects', 'project_milestones', 'project_updates', 'files',
    'approval_items', 'approval_versions', 'approval_comments', 'approval_decisions',
    'threads', 'messages', 'thread_reads']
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

-- Every change writes an audit entry. thread_reads is left out on purpose:
-- it changes each time someone opens a thread and records nothing of value.
do $$
declare t text;
begin
  foreach t in array array['projects', 'project_milestones', 'project_updates', 'files',
    'approval_items', 'approval_versions', 'approval_comments', 'approval_decisions',
    'threads', 'messages']
  loop
    execute format('create trigger audit after insert or update or delete on public.%I
      for each row execute function private.audit_row_change()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 10. File storage: one private bucket. The first folder of every path is
--     the org_id, and the same organization check applies:
--       read:   people who reach the organization (staff after two-factor)
--       upload: files.use
--       delete: files.delete, or your own upload with files.use
--     Nothing changes while viewing as a client. Downloads use signed links
--     made by the server, which expire in 60 seconds.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('org-files', 'org-files', false)
on conflict (id) do nothing;

create policy "org-files: read" on storage.objects for select to authenticated
  using (
    bucket_id = 'org-files'
    and (not (select private.is_staff()) or (select private.is_aal2()))
    and (private.storage_org(name) in (select private.my_org_ids()) or (select private.is_admin()))
  );
create policy "org-files: upload" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'org-files'
    and (select private.viewing_org()) is null
    and private.has_permission('files.use', private.storage_org(name))
  );
create policy "org-files: delete" on storage.objects for delete to authenticated
  using (
    bucket_id = 'org-files'
    and (select private.viewing_org()) is null
    and (
      private.has_permission('files.delete', private.storage_org(name))
      or (owner_id = (select auth.uid())::text
          and private.has_permission('files.use', private.storage_org(name)))
    )
  );
