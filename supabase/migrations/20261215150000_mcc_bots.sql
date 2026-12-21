-- MioDio Command Center bot lists (Rob, 2026-12-14), part 1 of 3.
--
-- Two tables:
--   1. standard_bots  the team's standard bots (Team settings > Standard
--                     bots): a name and what the bot does. Read: staff.
--                     Write: settings.manage (admins, superadmins).
--   2. quote_bots     the bots proposed on one MCC quote. Each is either a
--                     standard bot (copied onto the quote, so later edits to
--                     the standard list never change a quote), a custom bot
--                     the team typed, or a bot the AI suggested (parts 2 and
--                     3). A suggested bot stays "suggested" until a person
--                     approves it. Read and write: same rules as quote lines.
--
-- Rules the database keeps:
--   * MCC Starter has at most 5 bots (approved and suggested together).
--   * A quote cannot be approved while a suggested bot waits for a person.
--   * Bots change only while the quote is a draft (like its lines).
--   * The quote's Deliverables text is rewritten from its approved bots, one
--     "Name: what it does" line each, in order. That is the text the client's
--     page, the signed PDF and the sealed documents already use, so nothing
--     else needs to change. A quote without bots keeps its typed text.
--   * MCC Full has no fixed limit (Rob: usually up to about 20); the screen
--     warns above 20. 100 is only a safety cap.
--   * The price never comes from the bots: Starter and Full keep their flat
--     price from the offer catalog.

-- ---------------------------------------------------------------------
-- 1. Standard bots
-- ---------------------------------------------------------------------
create table public.standard_bots (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 1 and 120),
  description text not null check (length(btrim(description)) between 1 and 1000),
  -- Turned off bots stay (old quotes copied them) but are no longer offered.
  active      boolean not null default true,
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- No two standard bots with the same name (ignoring capitals and spaces).
create unique index standard_bots_name_key on public.standard_bots (lower(btrim(name)));
create index standard_bots_position_idx on public.standard_bots (position);

create function private.standard_bots_touch() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.name := btrim(new.name);
  new.description := btrim(new.description);
  new.updated_at := now();
  return new;
end;
$$;
create trigger standard_bots_touch before insert or update on public.standard_bots
  for each row execute function private.standard_bots_touch();

-- ---------------------------------------------------------------------
-- 2. Bots on a quote
-- ---------------------------------------------------------------------
create table public.quote_bots (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null,
  quote_id        uuid not null,
  -- The standard bot it came from, when it did (kept for reporting only).
  standard_bot_id uuid references public.standard_bots (id) on delete set null,
  name            text not null check (length(btrim(name)) between 1 and 120),
  description     text not null check (length(btrim(description)) between 1 and 1000),
  -- standard: ticked from the standard list; custom: typed by the team;
  -- suggested: proposed by the AI (from the website chat or uploaded notes).
  source          text not null default 'custom' check (source in ('standard', 'custom', 'suggested')),
  -- False only for a suggested bot no person has approved yet.
  approved        boolean not null default true,
  position        integer not null default 0,
  created_at      timestamptz not null default now(),
  foreign key (quote_id, org_id) references public.quotes (id, org_id) on delete cascade,
  check (approved or source = 'suggested')
);
create index quote_bots_quote_idx on public.quote_bots (quote_id, position);
create index quote_bots_org_idx on public.quote_bots (org_id);
create index quote_bots_standard_idx on public.quote_bots (standard_bot_id);

-- How many bots a quote may have: 5 with an MCC Starter line, else 100.
create function private.quote_bot_limit(p_quote uuid) returns integer
language sql stable security definer set search_path = ''
as $$
  select case when exists (
    select 1 from public.quote_items i join public.offers o on o.id = i.offer_id
     where i.quote_id = p_quote and o.key = 'mcc_starter') then 5 else 100 end
$$;

-- Bots change only while the quote is a draft, stay on their quote, and
-- keep within the limit. A person who edits a suggested bot's words does
-- not approve it by doing so; approving is its own step (approved := true).
create function private.quote_bot_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_quote  uuid := case when tg_op = 'DELETE' then old.quote_id else new.quote_id end;
begin
  -- Deleting a standard bot clears the link on every quote that copied it
  -- (on delete set null), locked ones too. That changes no words the client
  -- reads, so it is let through.
  if tg_op = 'UPDATE' and old.standard_bot_id is not null and new.standard_bot_id is null
     and (to_jsonb(new) - 'standard_bot_id') = (to_jsonb(old) - 'standard_bot_id') then
    return new;
  end if;
  select q.status into v_status from public.quotes q where q.id = v_quote;
  if found and v_status not in ('ai_draft', 'draft') and not private.agreements_server() then
    raise exception 'This quote is locked: reopen it as a draft to change its bots' using errcode = 'check_violation';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.quote_id is distinct from old.quote_id or new.org_id is distinct from old.org_id) then
    raise exception 'A bot stays on its quote' using errcode = 'check_violation';
  end if;
  -- A bot the AI suggests is never approved by the AI itself.
  if tg_op = 'INSERT' and new.source = 'suggested' then
    new.approved := false;
  end if;
  new.name := btrim(new.name);
  new.description := btrim(new.description);
  if tg_op = 'INSERT' and (select count(*) from public.quote_bots b where b.quote_id = new.quote_id)
       >= private.quote_bot_limit(new.quote_id) then
    raise exception 'Too many bots: MCC Starter has at most 5 bots' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger quote_bot_guard before insert or update or delete on public.quote_bots
  for each row execute function private.quote_bot_guard();

-- Room for a long bot list: typed Deliverables keep their 20,000-character
-- limit (checked by the form), but a list written from bots may be up to the
-- 100-bot safety cap of 120-character names and 1,000-character words.
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.quotes'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%length(deliverables)%'
  loop
    execute format('alter table public.quotes drop constraint %I', c);
  end loop;
end $$;
alter table public.quotes add constraint quotes_deliverables_length check (length(deliverables) <= 150000);

-- Rewrites the quote's Deliverables from its approved bots.
create function private.quote_bots_deliverables() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote uuid := case when tg_op = 'DELETE' then old.quote_id else new.quote_id end;
begin
  update public.quotes q
     set deliverables = (select string_agg(b.name || ': ' || b.description, E'\n' order by b.position, b.created_at)
                           from public.quote_bots b where b.quote_id = v_quote and b.approved)
   where q.id = v_quote
     and q.status in ('ai_draft', 'draft');
  return null;
end;
$$;
create trigger quote_bots_deliverables after insert or update or delete on public.quote_bots
  for each row execute function private.quote_bots_deliverables();

-- Approval checks the bots too: within the limit (an MCC Starter line may
-- have been added after the bots), and no suggested bot left waiting.
create function private.quote_bots_ready() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (select count(*) from public.quote_bots b where b.quote_id = new.id) > private.quote_bot_limit(new.id) then
    raise exception 'Too many bots: MCC Starter has at most 5 bots' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.quote_bots b where b.quote_id = new.id and not b.approved) then
    raise exception 'A suggested bot needs a person to approve or remove it first' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger quote_bots_ready before update of status on public.quotes
  for each row when (new.status = 'approved' and old.status in ('ai_draft', 'draft'))
  execute function private.quote_bots_ready();

-- ---------------------------------------------------------------------
-- 3. Rights
-- ---------------------------------------------------------------------
revoke all on public.standard_bots, public.quote_bots from public, anon, authenticated, service_role;
revoke all on function private.quote_bot_limit(uuid) from public;

grant select, delete on public.standard_bots to authenticated;
grant insert (name, description, active, position), update (name, description, active, position)
  on public.standard_bots to authenticated;
grant select, delete on public.quote_bots to authenticated;
grant insert (org_id, quote_id, standard_bot_id, name, description, source, position),
      update (name, description, approved, position)
  on public.quote_bots to authenticated;
-- The server reads both (the AI drafts in parts 2 and 3 read the standard list).
grant select on public.standard_bots, public.quote_bots to service_role;

alter table public.standard_bots enable row level security;
alter table public.quote_bots    enable row level security;

create policy "standard_bots: team reads" on public.standard_bots for select to authenticated
  using ((select private.is_staff()));
create policy "standard_bots: add" on public.standard_bots for insert to authenticated
  with check ((select private.has_permission('settings.manage', null)));
create policy "standard_bots: change" on public.standard_bots for update to authenticated
  using ((select private.has_permission('settings.manage', null)))
  with check ((select private.has_permission('settings.manage', null)));
create policy "standard_bots: remove" on public.standard_bots for delete to authenticated
  using ((select private.has_permission('settings.manage', null)));

-- Bots: read like their quote's lines (staff, or the company once sent).
create policy "quote_bots: read" on public.quote_bots for select to authenticated
  using (
    (org_id in (select private.my_org_ids()) or (select private.is_admin()))
    and ((select private.is_staff())
         or exists (select 1 from public.quotes q where q.id = quote_bots.quote_id and q.sent_at is not null))
  );
create policy "quote_bots: add" on public.quote_bots for insert to authenticated
  with check (private.has_permission('quotes.draft', org_id));
create policy "quote_bots: change" on public.quote_bots for update to authenticated
  using (private.has_permission('quotes.draft', org_id))
  with check (private.has_permission('quotes.draft', org_id));
create policy "quote_bots: remove" on public.quote_bots for delete to authenticated
  using (private.has_permission('quotes.draft', org_id));

-- The same two safety locks as the other agreement tables.
do $$
declare t text;
begin
  foreach t in array array['standard_bots', 'quote_bots']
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
    execute format('create trigger audit after insert or update or delete on public.%I
      for each row execute function private.audit_row_change()', t);
  end loop;
end $$;

-- The 7-year audit log hides a quote's bot words (they can describe the
-- client's business, like a quote line's note). The standard list is the
-- team's own content and stays readable there.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('quote_bots', 'name'),
  ('quote_bots', 'description');
