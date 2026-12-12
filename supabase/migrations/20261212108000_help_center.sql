-- =====================================================================
-- Stage 2: the help center (Build spec: table help_articles, RLS rule 6,
-- flow 4 "AI assistant and handoff"; plan.md "Help" and "Content" rows).
--
-- What this file adds, in plain words:
--
--   1. public.help_articles   one help page in one language: a short web
--                             address name (slug), a title, the text in
--                             Markdown, who may read it (audience) and
--                             whether it is published. A search index is
--                             kept up to date by the database itself.
--   2. public.search_help_articles(...)
--                             full-text search over the published pages a
--                             person may read, best match first. The client
--                             Help screen, the public help API and the AI
--                             Assistant all use it.
--   3. Who reads and who writes (row-level security):
--        * signed-out visitors: published "public" pages only (rule 6);
--        * leads: published "public" and "lead" pages;
--        * clients: published "public" and "client" pages;
--        * the team: every published page;
--        * content.manage (admins, superadmins): everything, drafts
--          included, and they are the only ones who add, edit or remove.
--   4. Six short starter pages (marked "starter" so the team reviews them).
--   5. Version 2 of the AI Assistant's instructions: the same text, plus
--      "the context also holds help center pages".
--
-- AI embeddings: the Build spec mentions them. They are NOT built here,
-- because the AI foundation has no embeddings path yet. The assistant uses
-- the same full-text search as the Help screen. A later "embedding vector"
-- column and a similarity search would plug in next to search_help_articles.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------
-- audience:  public = everyone, signed-out visitors included;
--            lead   = signed-in people whose company is still a lead;
--            client = signed-in people whose company is (or was) a client.
-- language:  a two-letter code. English ("en") ships first; a translation
--            is another row with the same slug and another language.
-- starter:   true for the pages this file seeds. The team should read and
--            correct them; saving a page in the editor clears the mark.
create table public.help_articles (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  language    text not null default 'en' check (language ~ '^[a-z]{2}$'),
  audience    text not null default 'client' check (audience in ('public', 'lead', 'client')),
  title       text not null check (length(title) between 1 and 200),
  body        text not null default '' check (length(body) <= 50000),
  published   boolean not null default false,
  starter     boolean not null default false,
  -- The search index: title words count more (weight A) than body words
  -- (weight B). English pages use English word stems ("paying" finds
  -- "pay"); other languages use plain words until they get their own.
  -- "generated always ... stored" means Postgres fills it in on every
  -- insert and update; nobody can write it.
  search      tsvector generated always as (
    setweight(to_tsvector(case language when 'en' then 'english'::regconfig else 'simple'::regconfig end, title), 'A')
    || setweight(to_tsvector(case language when 'en' then 'english'::regconfig else 'simple'::regconfig end, body), 'B')
  ) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (language, slug)
);
-- GIN is the index kind made for "which rows contain these words".
create index help_articles_search_idx on public.help_articles using gin (search);
-- The columns the reading rules and the lists filter on.
create index help_articles_list_idx on public.help_articles (language, audience, title) where published;

-- Keeps updated_at current on every change.
create function private.help_articles_touch() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger help_articles_touch before update on public.help_articles
  for each row execute function private.help_articles_touch();
revoke all on function private.help_articles_touch() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. Search
-- ---------------------------------------------------------------------
-- search_help_articles(query, language, audiences, limit)
--   query      what the person typed (or the client's message, for the AI
--              Assistant). Empty: every page, by title.
--   language   the reader's language ("en").
--   audiences  only these audiences (null = whatever the reader may see).
--   limit      at most this many rows (1 to 50).
--
-- Any word may match ("pay invoice card" finds a page with just "invoice"),
-- and pages with more and rarer matches, above all in the title, rank
-- higher. Only published pages are returned.
--
-- It runs with the CALLER's rights ("security invoker", the default), so
-- the reading rules below still decide what each person gets back. The
-- server's secret key skips those rules, so the AI Assistant passes the
-- audiences it may use itself.
--
-- How the query is built: the words are cut to their stems by the same
-- language settings as the index, only plain letters-and-digits stems are
-- kept (so nothing the person types can change the query's meaning), and
-- they are joined with "|" (OR).
create function public.search_help_articles(
  p_query text, p_language text default 'en', p_audiences text[] default null, p_limit int default 20
) returns table (id uuid, slug text, title text, audience text, body text, rank real)
language sql stable set search_path = ''
as $$
  with q as (
    select (
      select string_agg(l.lexeme, ' | ')::tsquery
        from unnest(to_tsvector(
               case p_language when 'en' then 'english'::regconfig else 'simple'::regconfig end,
               left(coalesce(p_query, ''), 1000))) as l
       where l.lexeme ~ '^[[:alnum:]]{1,60}$'
    ) as tsq
  )
  select a.id, a.slug, a.title, a.audience, a.body,
         case when q.tsq is null then 0 else ts_rank(a.search, q.tsq) end::real as rank
    from public.help_articles a, q
   where a.published
     and a.language = p_language
     and (p_audiences is null or a.audience = any (p_audiences))
     -- No usable words (an empty box): every page. Otherwise only matches.
     and (q.tsq is null or a.search @@ q.tsq)
   order by rank desc, a.title
   limit least(greatest(coalesce(p_limit, 20), 1), 50)
$$;

-- ---------------------------------------------------------------------
-- 3. Rights
-- ---------------------------------------------------------------------
revoke all on public.help_articles from public, anon, authenticated, service_role;
revoke all on function public.search_help_articles(text, text, text[], int) from public;
-- Everyone may read (the rules below narrow it) and search.
grant select on public.help_articles to anon, authenticated, service_role;
grant execute on function public.search_help_articles(text, text, text[], int) to anon, authenticated, service_role;
-- The team's editor writes these columns only (never id, search, the times).
grant insert (slug, language, audience, title, body, published, starter) on public.help_articles to authenticated;
grant update (slug, language, audience, title, body, published, starter) on public.help_articles to authenticated;
grant delete on public.help_articles to authenticated;

-- ---------------------------------------------------------------------
-- 4. Row-level security
-- ---------------------------------------------------------------------
alter table public.help_articles enable row level security;

-- Signed-out visitors (the marketing site): published public pages only.
create policy "help_articles: public read" on public.help_articles for select to anon
  using (published and audience = 'public');

-- Signed in: content.manage sees everything, drafts included. Everyone else
-- sees published pages: the team all of them; a lead "public" and "lead";
-- a client (or past client) "public" and "client".
-- private.my_org_statuses() lists the statuses of the person's companies
-- (migration 20261208000500).
create policy "help_articles: read" on public.help_articles for select to authenticated
  using (
    (select private.has_permission('content.manage', null))
    or published and (
      audience = 'public'
      or (select private.is_staff())
      or (audience = 'lead'
          and exists (select 1 from private.my_org_statuses() s where s = 'lead'))
      or (audience = 'client'
          and exists (select 1 from private.my_org_statuses() s where s in ('client', 'past')))
    )
  );

-- Only content.manage (admins and superadmins, after two-factor) writes.
create policy "help_articles: add" on public.help_articles for insert to authenticated
  with check ((select private.has_permission('content.manage', null)));
create policy "help_articles: change" on public.help_articles for update to authenticated
  using ((select private.has_permission('content.manage', null)))
  with check ((select private.has_permission('content.manage', null)));
create policy "help_articles: remove" on public.help_articles for delete to authenticated
  using ((select private.has_permission('content.manage', null)));

-- The two safety locks (staff need two-factor; nothing changes while
-- viewing as a client).
create policy "help_articles: staff need two-factor" on public.help_articles as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "help_articles: read-only while viewing as (insert)" on public.help_articles
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "help_articles: read-only while viewing as (update)" on public.help_articles
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "help_articles: read-only while viewing as (delete)" on public.help_articles
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- ---------------------------------------------------------------------
-- 5. Audit: every add, edit, publish and removal is recorded. The page
--    text and its search index are left out of the before/after values
--    (long, and not useful there); the title, slug, audience and the
--    published switch are kept.
-- ---------------------------------------------------------------------
create trigger audit after insert or update or delete on public.help_articles
  for each row execute function private.audit_row_change();

insert into private.audit_redacted_columns (table_name, column_name) values
  ('help_articles', 'body'),
  ('help_articles', 'search');

-- ---------------------------------------------------------------------
-- 6. Starter pages (English). Written against what the portal does at
--    the end of stage 2. Marked starter = true: the team should read them
--    and correct anything before relying on them. No dollar amounts on
--    purpose: the AI Assistant may quote these pages, and its price guard
--    refuses amounts that are not listed prices or the client's own.
-- ---------------------------------------------------------------------
insert into public.help_articles (slug, language, audience, title, body, published, starter) values
('approve-a-draft', 'en', 'client', 'How to approve a draft', $md$
When the team needs your OK on something (a design, some copy, a document or an automation), it shows up under **Approvals**. The menu shows how many items are waiting on you. Nothing goes out until you approve it.

## Steps

1. Open **Approvals** and pick an item under "Waiting on you".
2. Read the current version. To comment on exact words, select them in the text and write what should change. You can also leave a general comment.
3. Under "Your decision", choose **Approve** or **Request changes**. A note for the team is optional.

## What happens next

- **Approve**: the team is told right away. Your decision is saved with your name, the time, your device and the exact version you approved. A decision can't be changed afterwards.
- **Request changes**: the team posts a new version with a short note on what changed. Earlier versions and their comments stay viewable.

## Who can decide

Your company's Owner and Members can approve. If you only see a read-only note, ask your account Owner.
$md$, true, true),

('messages-and-the-ai-assistant', 'en', 'client', 'How messages and the AI Assistant work', $md$
**Messages** holds your conversations with the MioDio team. Write in a conversation and the team sees it there.

## The AI Assistant

In conversations where it is switched on, the AI Assistant can answer you within a few seconds, before a person does.

- Its replies carry an **AI** label. Under each reply, "What I used" lists what it read to answer, such as your projects, open approvals, invoices or help pages.
- It answers only from your own company's data and from these help pages. It only uses what the person who wrote may see.
- It can read, but it can't change anything: it can't move a date, approve an item, change or pay an invoice, or start work.
- It never quotes a price for new work.

## When a person takes over

The assistant passes your message to the team when you ask for a person, when it isn't sure, or when the question is about price, what the work includes, a billing dispute or a complaint. You'll see a note that a person will reply.

Once someone from the team replies in a conversation, the assistant stays quiet there until the team switches it back on.
$md$, true, true),

('pay-an-invoice', 'en', 'client', 'How to pay an invoice', $md$
Open **Billing** to see your invoices. Open one to see its lines, the amount due, the due date and a PDF you can download.

## Paying

1. Open the invoice and choose **Pay this invoice**.
2. Pick a bank transfer or a card. For larger invoices, bank transfer is listed first because its fee is much lower. Card works too.
3. Confirm the payment.

Your card and bank details go straight to Stripe, our payment provider. MioDio never sees them.

A bank transfer takes a few business days to clear. Until then the invoice shows "Payment on its way", and there is nothing more to do.

## Who can pay

Only your company's Owner can pay invoices and manage payment methods. Members can see invoices but can't pay them.

## Questions about a charge

Write to the team in **Messages**. A person answers every billing question.
$md$, true, true),

('how-the-vault-keeps-logins-safe', 'en', 'public', 'How the vault keeps your logins safe', $md$
The team sometimes needs a login to connect your tools. Please never send passwords in messages, emails or files. Use the vault instead: open **Files** and choose **Add a login**.

## How it protects you

- A login is sealed as soon as it reaches our server (AES-256 with a post-quantum key, ML-KEM).
- The portal never shows a saved password back, not even to you.
- A team member can open a login only after typing a reason and passing a fresh two-factor check.
- Every time a login is opened, it is recorded. Your company's Owner sees who opened which login, when and why, in the vault's access log.

## Changing or removing a login

You can replace a login at any time; the old password can no longer be opened by the portal. Your company's Owner can delete a login. Saved logins are deleted 30 days after your work with us ends.
$md$, true, true),

('add-a-teammate', 'en', 'client', 'How to add a teammate', $md$
Your company's Owner decides who joins your portal.

## Adding someone

For now, write to the team in **Messages** with the person's name, email address and whether they should be an **Owner** or a **Member**. They get an email invitation. The link works once and expires after 7 days, and they sign in with the email address it was sent to.

## Owner or Member

- **Members** see projects, approvals, messages, files and invoices. They can approve items, upload files and add logins to the vault.
- **Owners** can also pay invoices, manage payment methods, accept quotes, sign agreements, delete files and saved logins, and see who opened your saved logins.
$md$, true, true),

('turn-on-two-factor', 'en', 'public', 'How to turn on two-factor', $md$
Two-factor sign-in asks for a 6-digit code from an app on your phone each time you sign in, so a stolen password alone can't open your account. It is optional for clients and always on for the MioDio team.

## Turning it on

1. Open the account menu and choose **Security**.
2. Under "Authenticator app", choose **Add an authenticator app**.
3. Scan the code with an authenticator app (for example Google Authenticator, 1Password or Authy). If you can't scan it, type the key shown instead.
4. Enter the 6-digit code the app shows.

From then on, every sign-in asks for a code.

## Recovery codes

Make your recovery codes from the same Security page and keep them somewhere safe, such as a password manager. Each code works once. If you lose your phone, choose "Use a recovery code" on the code page to get back in.
$md$, true, true);

-- ---------------------------------------------------------------------
-- 7. The AI Assistant's instructions, version 2
-- ---------------------------------------------------------------------
-- The same text as version 1, with the context now also holding help
-- center pages (the server adds the few that best match the client's last
-- message). The server always uses the newest version; version 1 stays.
insert into public.ai_prompts (key, version, body, created_by)
select 'assistant.instructions', 2,
       replace(body,
         'which holds this client''s own projects, milestones, approvals waiting on them, and invoices.',
         'which holds this client''s own projects, milestones, approvals waiting on them, and invoices, and a few MioDio help center pages about how the portal works. Use the help pages for "how do I" questions; they are general, not about this client.'),
       null
  from public.ai_prompts
 where key = 'assistant.instructions' and version = 1;
