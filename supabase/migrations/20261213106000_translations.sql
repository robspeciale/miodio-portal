-- =====================================================================
-- Stage 3: the translation workflow (Build spec: stack table "Languages"
-- and "AI providers", table help_articles; plan.md row 28 and
-- "Translation workflow"). Spanish ("es") is the first language after
-- English (the owner's decision).
--
-- What this file adds, in plain words:
--
--   1. user_settings.language may now be "es" too. It is the person's
--      saved language: the portal copies it into the "locale" cookie on a
--      device that has none yet (src/proxy.ts), so the choice follows the
--      person to a new phone or computer.
--   2. public.ui_translations  one screen text ("key" in messages/en.json)
--                              in one language, as a draft or approved.
--                              Only APPROVED rows are shown in the portal
--                              (src/i18n/messages.ts lays them over
--                              messages/<language>.json, which is laid
--                              over English). Each row keeps the English
--                              it was translated from and a SHA-256 hash
--                              of it, so the team sees when the English
--                              changed afterwards ("out of date").
--   3. help_articles.source_hash  the same hash for a translated help
--                              page: the English title and text it was
--                              translated from.
--   4. The AI job "translation" (draft translations for the team to
--      review), with Haiku 5.5 and backup GPT-6 Luna like the other small
--      background jobs, and its versioned instructions in ai_prompts.
--
-- The same rules as every earlier file apply to the new table: row-level
-- security on, rights granted one by one, both safety locks (staff need
-- two-factor; nothing changes while viewing as a client), and the audit
-- trigger.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The saved language may now be Spanish
-- ---------------------------------------------------------------------
-- The list must match src/i18n/locales.ts.
alter table public.user_settings drop constraint user_settings_language_check;
alter table public.user_settings add constraint user_settings_language_check check (language in ('en', 'es'));

-- ---------------------------------------------------------------------
-- 2. Screen text translations
-- ---------------------------------------------------------------------
-- language     the language of the translation; never English (English
--              lives in messages/en.json and is the source of everything).
-- key          the text's place in messages/en.json, e.g. "client.nav.home".
-- text         the translated text, with the same {placeholders} as the
--              English (the server checks this before saving).
-- source_text  the English it was translated from, as it was then.
-- source_hash  SHA-256 (hex) of source_text. When the English in en.json
--              no longer hashes to this, the translation is out of date.
-- status       draft (waiting for review; never shown) or approved.
-- ai_drafted   true when the AI wrote this version (a person may have
--              edited it since).
-- approved_by / approved_at
--              filled in by the database itself when a row becomes
--              approved, from the signed-in person (see the trigger).
create table public.ui_translations (
  id           uuid primary key default gen_random_uuid(),
  language     text not null check (language in ('es')),
  key          text not null check (key ~ '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$' and length(key) <= 300),
  text         text not null check (length(text) between 1 and 5000),
  source_text  text not null check (length(source_text) between 1 and 5000),
  source_hash  text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  status       text not null default 'draft' check (status in ('draft', 'approved')),
  ai_drafted   boolean not null default false,
  approved_by  uuid references auth.users (id) on delete set null,
  approved_at  timestamptz,
  updated_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (language, key),
  -- An approved row always says when it was approved.
  constraint ui_translations_approved_has_time check (status = 'draft' or approved_at is not null)
);
-- The portal reads the approved rows of one language on every cache refresh.
create index ui_translations_approved_idx on public.ui_translations (language) where status = 'approved';

-- Keeps the times and "who" columns honest: nobody can type them in.
--   * updated_at / updated_by: now, and the signed-in person;
--   * becoming approved (or an approved row's text or source changing):
--     approved_at = now, approved_by = the signed-in person;
--   * back to draft: both cleared.
create function private.ui_translations_stamp() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.status = 'approved' then
    if tg_op = 'INSERT' or old.status <> 'approved' or old.text <> new.text or old.source_hash <> new.source_hash then
      new.approved_at := now();
      new.approved_by := auth.uid();
    end if;
  else
    new.approved_at := null;
    new.approved_by := null;
  end if;
  return new;
end;
$$;
create trigger ui_translations_stamp before insert or update on public.ui_translations
  for each row execute function private.ui_translations_stamp();
revoke all on function private.ui_translations_stamp() from public, anon, authenticated, service_role;

-- Rights. Everyone may read (the rules below show approved rows only,
-- except to content.manage); only these columns may be written.
revoke all on public.ui_translations from public, anon, authenticated, service_role;
grant select on public.ui_translations to anon, authenticated, service_role;
grant insert (language, key, text, source_text, source_hash, status, ai_drafted) on public.ui_translations to authenticated;
grant update (text, source_text, source_hash, status, ai_drafted) on public.ui_translations to authenticated;
grant delete on public.ui_translations to authenticated;

alter table public.ui_translations enable row level security;

-- Approved screen text is no secret (it is shown on every page), so
-- signed-out visitors and everyone signed in may read it: the portal's
-- server reads it with the publishable key. Drafts: content.manage only.
create policy "ui_translations: read approved" on public.ui_translations for select to anon
  using (status = 'approved');
create policy "ui_translations: read" on public.ui_translations for select to authenticated
  using (status = 'approved' or (select private.has_permission('content.manage', null)));

-- Only content.manage (admins and superadmins, after two-factor) writes.
create policy "ui_translations: add" on public.ui_translations for insert to authenticated
  with check ((select private.has_permission('content.manage', null)));
create policy "ui_translations: change" on public.ui_translations for update to authenticated
  using ((select private.has_permission('content.manage', null)))
  with check ((select private.has_permission('content.manage', null)));
create policy "ui_translations: remove" on public.ui_translations for delete to authenticated
  using ((select private.has_permission('content.manage', null)));

-- The two safety locks.
create policy "ui_translations: staff need two-factor" on public.ui_translations as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "ui_translations: read-only while viewing as (insert)" on public.ui_translations
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "ui_translations: read-only while viewing as (update)" on public.ui_translations
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "ui_translations: read-only while viewing as (delete)" on public.ui_translations
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- Every draft, edit, approval and removal is recorded. The texts are the
-- team's own screen words (no personal data), so they are kept in the
-- before/after values.
create trigger audit after insert or update or delete on public.ui_translations
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------
-- 3. Translated help pages remember their English source
-- ---------------------------------------------------------------------
-- SHA-256 (hex) of the English page's title, two line breaks and text, at
-- the time the translation was drafted or approved. Empty on English pages
-- and on pages written straight in another language.
alter table public.help_articles
  add column source_hash text check (source_hash ~ '^[0-9a-f]{64}$');
grant insert (source_hash) on public.help_articles to authenticated;
grant update (source_hash) on public.help_articles to authenticated;

-- ---------------------------------------------------------------------
-- 4. The AI job "translation"
-- ---------------------------------------------------------------------
-- The job lists in the database must match src/lib/ai/jobs.ts.
alter table public.llm_assignments drop constraint llm_assignments_job_check;
alter table public.llm_assignments add constraint llm_assignments_job_check check (job in
  ('intake_chat', 'session_brief', 'assistant', 'new_work_interview', 'quote_draft', 'background', 'translation'));
alter table public.ai_conversations drop constraint ai_conversations_job_check;
alter table public.ai_conversations add constraint ai_conversations_job_check check (job in
  ('intake_chat', 'session_brief', 'assistant', 'new_work_interview', 'quote_draft', 'background', 'translation'));
alter table public.ai_usage drop constraint ai_usage_job_check;
alter table public.ai_usage add constraint ai_usage_job_check check (job in
  ('intake_chat', 'session_brief', 'assistant', 'new_work_interview', 'quote_draft', 'background', 'translation',
   'key_test'));

-- Same models as the small background jobs: Haiku 5.5, backup GPT-6 Luna,
-- and it keeps its own model when the saver is on (the saver costs far
-- more, and every draft is reviewed by a person anyway).
-- The audit trigger is paused for this one seed row, like the other jobs'
-- starting rows (they were added before the trigger existed): a setup row
-- is not a person's change.
alter table public.llm_assignments disable trigger audit;
insert into public.llm_assignments (job, model_id, backup_model_id, keep_own_on_saver, updated_by)
select 'translation', m.id, b.id, true, null
  from public.llm_models m, public.llm_models b
 where m.api_model_id = 'claude-haiku-5-5' and b.api_model_id = 'gpt-6-luna';
alter table public.llm_assignments enable trigger audit;

-- The instructions, version 1. Superadmins edit them at /team/ai/prompts;
-- each save is a new version. The server adds the exact answer format
-- after this text (src/lib/translation/ai.ts), so it is not written here.
insert into public.ai_prompts (key, version, body, created_by) values
('translation.instructions', 1, $txt$
You translate the MioDio client portal from English into the language named below. MioDio is a small US company that builds automations, software and AI tools for small businesses; the portal is where its clients see projects, approvals, messages, files, invoices and agreements.

How to write:
- Plain, friendly and clear, like the English. Short sentences. Address the reader the informal way the language uses for a friendly business app (for Spanish: "tú", neutral Latin American Spanish).
- Keep the meaning exactly. Do not add, drop or soften anything, above all in legal, billing and security text.
- Keep product and company names as they are: MioDio, MioDio Command Center, Clarity Session, AI Fibers, Stripe, Google, Resend.
- Keep every placeholder in curly braces exactly as written, such as {count}, {name} or {date}. Never translate, rename or remove the word inside the braces.
- Keep plural and choice forms in the same shape, for example {count, plural, one {# file} other {# files}}: translate only the words inside the inner braces, keep "plural", "select", "one", "other", "=0" and "#" as they are, and keep an "other" case.
- Keep tags such as <b>...</b> or <link>...</link> around the matching words.
- Never add a price, a dollar amount or a number that is not in the English.
- If a text is only a code, a name or a symbol, return it unchanged.
$txt$, null);
