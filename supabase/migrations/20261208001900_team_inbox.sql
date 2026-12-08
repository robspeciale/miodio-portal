-- =====================================================================
-- Team inbox (/team/messages): two small database functions.
--
-- What this file adds, in plain words:
--   1. public.team_inbox(): one line per conversation the signed-in team
--      member can reach, with what the inbox screen needs: the company name,
--      the newest message the client can see (for the preview), whether the
--      client wrote last ("needs reply"), and whether anything new arrived
--      since this person last opened the thread ("unread").
--   2. public.start_thread(org, subject, body): opens a conversation and
--      posts its first message in one step, so a thread is never left
--      without its first message if the second step fails.
--
-- No new tables. Both functions run AS THE PERSON who calls them
-- ("security invoker"), so every row-level security rule on threads,
-- messages, thread_reads and organizations applies exactly as if the person
-- had run the queries themselves:
--   * a manager sees only the companies assigned to them, admins see all;
--   * nobody on the team sees anything before passing two-factor;
--   * nothing can be written while a superadmin is viewing as a client;
--   * opening a thread needs messages.use; the first message is posted as
--     the person, with their own kind ("staff" for the team).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The inbox list
-- ---------------------------------------------------------------------
-- Columns:
--   last_body, last_kind, last_at  the newest message the CLIENT can see
--                                  (internal notes are skipped: a note does
--                                  not answer the client);
--   last_activity                  the newest message of any kind (notes
--                                  included), or when the thread was opened;
--   needs_reply                    true when that client-visible message is
--                                  from the client;
--   unread                         true when someone else (the client, a
--                                  colleague, the assistant) wrote after this
--                                  person last opened the thread or last
--                                  wrote in it (writing in a thread means you
--                                  have read it).
-- Only team members get lines; for anyone else the list is empty (clients
-- have their own screens).
create function public.team_inbox()
returns table (
  thread_id     uuid,
  org_id        uuid,
  org_name      text,
  subject       text,
  status        text,
  last_body     text,
  last_kind     text,
  last_at       timestamptz,
  last_activity timestamptz,
  needs_reply   boolean,
  unread        boolean
)
language sql stable security invoker set search_path = ''
as $$
  select t.id, t.org_id, o.name, t.subject, t.status,
         v.body, v.kind, v.created_at,
         -- greatest() skips a missing value (a thread with no messages yet).
         greatest(t.created_at, a.newest),
         coalesce(v.kind = 'client', false),
         exists (
           select 1 from public.messages m
            where m.thread_id = t.id
              and m.author_id is distinct from (select auth.uid())
              and m.created_at > coalesce(greatest(r.last_read_at, mine.newest), '-infinity'::timestamptz))
    from public.threads t
    left join public.organizations o on o.id = t.org_id
    -- This person's own "read up to" mark (the table only ever shows your own).
    left join public.thread_reads r on r.thread_id = t.id and r.user_id = (select auth.uid())
    left join lateral (
      select m.body, m.kind, m.created_at from public.messages m
       where m.thread_id = t.id and not m.is_internal_note
       order by m.created_at desc limit 1) v on true
    left join lateral (
      select max(m.created_at) as newest from public.messages m where m.thread_id = t.id) a on true
    -- This person's own newest message in the thread.
    left join lateral (
      select max(m.created_at) as newest from public.messages m
       where m.thread_id = t.id and m.author_id = (select auth.uid())) mine on true
   where (select private.is_staff())
$$;

-- ---------------------------------------------------------------------
-- 2. Start a conversation with its first message
-- ---------------------------------------------------------------------
-- Returns the new thread's id. Any refusal (no messages.use for that
-- company, no two-factor, viewing as a client, an empty or too-long subject
-- or message) stops the whole thing: neither the thread nor the message is kept.
create function public.start_thread(p_org uuid, p_subject text, p_body text)
returns uuid
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.threads (org_id, subject)
  values (p_org, trim(coalesce(p_subject, '')))
  returning id into v_id;

  insert into public.messages (org_id, thread_id, body)
  values (p_org, v_id, trim(coalesce(p_body, '')));

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Who may call them
-- ---------------------------------------------------------------------
-- Signed-in people only (the rules inside decide what they get).
revoke all on function public.team_inbox() from public, anon, authenticated, service_role;
revoke all on function public.start_thread(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.team_inbox() to authenticated;
grant execute on function public.start_thread(uuid, text, text) to authenticated;
