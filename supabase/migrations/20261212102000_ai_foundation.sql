-- =====================================================================
-- Stage 2: the AI foundation. Provider keys, model choice, the cost log
-- and the monthly spending cap (Build spec, "Messages and AI" tables and
-- flow 11, steps 1 to 9; split tests and practice runs are stage 3).
--
-- What this file sets up, in plain words:
--
--   1. private.llm_providers   each AI company's API key, SEALED exactly like
--                              a vault secret (src/lib/crypto/seal.ts). Only
--                              the last 4 characters are kept in plain text,
--                              so the screen can say which key is in use.
--   2. public.llm_models       the models we may call, with their prices per
--                              million tokens and the day they were checked.
--   3. public.llm_assignments  the default and backup model for each AI job.
--   4. public.ai_settings      one row: fallback models, saver model, monthly
--                              cap, alert points, saver point, the limit per
--                              conversation.
--   5. public.ai_conversations one row per AI conversation or job run: the
--                              model picked for it and its running cost.
--   6. public.ai_usage         one row per AI call, with tokens and cost.
--                              Never edited.
--   7. public.ai_monthly_spend the running total per calendar month (UTC),
--                              kept by a trigger on ai_usage, so the cap check
--                              before every call is ONE row read.
--   8. public.ai_cap_events    each time the cap logic acts (an alert, the
--                              saver switched on, paused, resumed, the daily
--                              projection). One row per month and event, so
--                              nothing fires twice. Never edited.
--   9. public.ai_prompts       versioned instructions for each AI feature.
--                              Each save is a new row. Never edited.
--
-- Money: a single AI call costs a small fraction of a cent, so AI costs are
-- kept in MILLIONTHS OF A DOLLAR ("micro-dollars", bigint): $1 = 1,000,000.
-- Model prices are micro-dollars per million tokens ($0.075 = 75,000).
-- The cap and the per-conversation limit are whole cents, like all other
-- money in the portal. 1 cent = 10,000 micro-dollars.
--
-- The same rules as every earlier file apply to each new table in public:
-- row-level security on, rights granted one by one, both safety locks
-- (staff need two-factor; nothing changes while viewing as a client).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Provider keys (private: no API role ever reads this table)
-- ---------------------------------------------------------------------

-- The AI companies the portal can talk to. The server has an adapter for
-- each (src/lib/ai/providers.ts); a new company needs a new adapter first.
create table private.llm_providers (
  provider       text primary key check (provider in ('anthropic', 'openai', 'google')),
  -- The key's last 4 characters, shown on the screen ("…a1B2"). Never more.
  key_last4      text not null check (key_last4 ~ '^[A-Za-z0-9_-]{4}$'),
  -- The sealed key: the same parts and sizes as private.vault_secrets.
  key_id         uuid not null references private.vault_keys (id) on delete restrict,
  format         smallint not null check (format = 1),
  kem_ciphertext bytea not null check (octet_length(kem_ciphertext) = 1120),
  wrapped_key    bytea not null check (octet_length(wrapped_key) = 48),
  wrap_iv        bytea not null check (octet_length(wrap_iv) = 12),
  iv             bytea not null check (octet_length(iv) = 12),
  ciphertext     bytea not null check (octet_length(ciphertext) between 17 and 4096),
  -- When the key passed its test call (always just before it was saved).
  tested_at      timestamptz not null,
  added_by       uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Models and prices
-- ---------------------------------------------------------------------

create table public.llm_models (
  id                uuid primary key default gen_random_uuid(),
  provider          text not null check (provider in ('anthropic', 'openai', 'google')),
  -- The id the provider's API expects, e.g. "claude-opus-5-5".
  api_model_id      text not null check (api_model_id ~ '^[a-z0-9][a-z0-9._-]{1,79}$'),
  name              text not null check (length(name) between 1 and 80),   -- "Claude Opus 5.5"
  -- Prices in micro-dollars per million tokens (see the top of this file).
  input_micro_usd   bigint not null check (input_micro_usd >= 0),         -- fresh input
  output_micro_usd  bigint not null check (output_micro_usd >= 0),
  cached_micro_usd  bigint not null check (cached_micro_usd >= 0),        -- input read from the cache
  prices_checked_on date not null,
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (provider, api_model_id)
);
create trigger llm_models_touch before update on public.llm_models
  for each row execute function private.touch_updated_at();

-- Starting models (prices from the research of 2026-12-07, rechecked
-- 2026-12-08). The OpenAI and Google API ids were confirmed against the
-- AI SDK's provider documentation on 2026-12-12; the Anthropic ids were
-- given in the build brief.
insert into public.llm_models
  (provider, api_model_id, name, input_micro_usd, output_micro_usd, cached_micro_usd, prices_checked_on) values
  ('anthropic', 'claude-opus-5-5',   'Claude Opus 5.5',     4000000, 20000000, 200000, '2026-12-08'),
  ('anthropic', 'claude-sonnet-5-5', 'Claude Sonnet 5.5',   2000000, 10000000, 100000, '2026-12-08'),
  ('anthropic', 'claude-haiku-5-5',  'Claude Haiku 5.5',     100000,   500000,  10000, '2026-12-08'),
  ('anthropic', 'claude-fable-5-2',  'Claude Fable 5.2',    8000000, 40000000, 200000, '2026-12-08'),
  ('openai',    'gpt-6.2-sol',       'GPT-6.2 Sol',         2000000, 10000000, 100000, '2026-12-08'),
  ('openai',    'gpt-6-luna',        'GPT-6 Luna',           100000,   500000,  10000, '2026-12-08'),
  ('google',    'gemini-4-neon',     'Gemini 4 Neon',       3000000, 15000000, 150000, '2026-12-08'),
  ('google',    'gemini-4-hydrogen', 'Gemini 4 Hydrogen',   1500000,  7500000,  75000, '2026-12-08');

-- A model's id by its API id (used by the seed rows below only).
create function private.llm_model_id(p_api_model_id text) returns uuid
language sql stable set search_path = ''
as $$ select id from public.llm_models where api_model_id = p_api_model_id $$;

-- ---------------------------------------------------------------------
-- 3. Which model each job uses
-- ---------------------------------------------------------------------

-- The AI jobs (Build spec, flow 11 step 1, plus small background jobs):
--   intake_chat         the site's Intake Chat
--   session_brief       the brief written for the session host after a chat
--   assistant           the AI Assistant in client threads
--   new_work_interview  the interview for a new-work request
--   quote_draft         a quote draft for staff to review
--   background          small background jobs (tagging, short summaries)
-- key_test (below, in ai_usage) is the tiny call that checks a new key; it
-- has no assignment because it always uses the key's own provider.
create table public.llm_assignments (
  job               text primary key check (job in
                      ('intake_chat', 'session_brief', 'assistant', 'new_work_interview', 'quote_draft', 'background')),
  -- Empty = use the fallback models in ai_settings.
  model_id          uuid references public.llm_models (id) on delete restrict,
  backup_model_id   uuid references public.llm_models (id) on delete restrict,
  -- When the saver takes over near the cap, this job keeps its own model.
  keep_own_on_saver boolean not null default false,
  updated_at        timestamptz not null default now(),
  updated_by        uuid default auth.uid() references auth.users (id) on delete set null
);
create trigger llm_assignments_touch before update on public.llm_assignments
  for each row execute function private.touch_updated_at();

-- Starting rows. The spec names three; the other three jobs are mapped so:
--   session_brief       -> same as the Intake Chat: the brief is the chat's
--                          own output and the cost research counts it in the
--                          site chat.
--   new_work_interview  -> same as the AI Assistant: a client conversation
--                          in the portal, answered from the client's data.
--   quote_draft         -> empty: the settings' fallback (Opus 5.5, backup
--                          Sonnet 5.5). Few drafts, careful writing, staff
--                          review each one.
-- Background jobs keep their own model when the saver is on, because the
-- saver (Sonnet 5.5) costs 20 times more than Haiku 5.5.
insert into public.llm_assignments (job, model_id, backup_model_id, keep_own_on_saver, updated_by) values
  ('intake_chat',        private.llm_model_id('gemini-4-neon'),    private.llm_model_id('claude-opus-5-5'),   false, null),
  ('session_brief',      private.llm_model_id('gemini-4-neon'),    private.llm_model_id('claude-opus-5-5'),   false, null),
  ('assistant',          private.llm_model_id('gpt-6.2-sol'),      private.llm_model_id('gemini-4-hydrogen'), false, null),
  ('new_work_interview', private.llm_model_id('gpt-6.2-sol'),      private.llm_model_id('gemini-4-hydrogen'), false, null),
  ('quote_draft',        null,                                     null,                                      false, null),
  ('background',         private.llm_model_id('claude-haiku-5-5'), private.llm_model_id('gpt-6-luna'),        true,  null);

-- ---------------------------------------------------------------------
-- 4. The settings row
-- ---------------------------------------------------------------------

create table public.ai_settings (
  id                      boolean primary key default true check (id),  -- only one row can exist
  -- For a job with no model of its own.
  default_model_id        uuid not null references public.llm_models (id) on delete restrict,
  backup_model_id         uuid references public.llm_models (id) on delete restrict,
  -- Takes over for NEW conversations from the saver point.
  saver_model_id          uuid not null references public.llm_models (id) on delete restrict,
  monthly_cap_cents       integer not null check (monthly_cap_cents between 100 and 100000000),
  -- Percent of the cap at which superadmins are alerted (once a month each).
  alert_percents          integer[] not null check (
                            cardinality(alert_percents) between 1 and 5
                            and 0 < all (alert_percents) and 100 > all (alert_percents)),
  saver_percent           integer not null check (saver_percent between 1 and 99),
  -- When one conversation has cost this much, the AI stops in it.
  conversation_limit_cents integer not null check (conversation_limit_cents between 1 and 100000),
  updated_at              timestamptz not null default now(),
  updated_by              uuid default auth.uid() references auth.users (id) on delete set null
);
create trigger ai_settings_touch before update on public.ai_settings
  for each row execute function private.touch_updated_at();

-- $150 a month, alerts at 50% and 80%, the saver (Sonnet 5.5) from 80%,
-- paused at 100% (fixed: "at 100% no call is made"), $2.00 per conversation.
insert into public.ai_settings
  (default_model_id, backup_model_id, saver_model_id, monthly_cap_cents, alert_percents, saver_percent,
   conversation_limit_cents, updated_by)
values
  (private.llm_model_id('claude-opus-5-5'), private.llm_model_id('claude-sonnet-5-5'),
   private.llm_model_id('claude-sonnet-5-5'), 15000, '{50,80}', 80, 200, null);

drop function private.llm_model_id(text);   -- only the seed rows needed it

-- ---------------------------------------------------------------------
-- 5. Conversations (one per chat or job run)
-- ---------------------------------------------------------------------

-- Outcome list (flow 11 step 9; set by events elsewhere, later):
--   left_early, finished, session_booked, session_paid, answered,
--   handed_off, sent, sent_after_edits, discarded.
-- Links use "on delete set null": the row is kept as numbers when the chat,
-- thread or company it belonged to is deleted (Build spec, data retention).
-- new_work_request_id and quote_id are added by the files that create those
-- tables.
create table public.ai_conversations (
  id                uuid primary key default gen_random_uuid(),
  job               text not null check (job in
                      ('intake_chat', 'session_brief', 'assistant', 'new_work_interview', 'quote_draft', 'background')),
  -- The model picked when the conversation started. Every later reply uses
  -- it (only the backup may stand in for one reply).
  model_id          uuid not null references public.llm_models (id) on delete restrict,
  -- True when the saver model was picked because spending was near the cap.
  saver             boolean not null default false,
  is_practice       boolean not null default false,   -- stage 3 practice runs
  cost_micro_usd    bigint not null default 0 check (cost_micro_usd >= 0),
  calls             integer not null default 0 check (calls >= 0),
  outcome           text check (outcome in ('left_early', 'finished', 'session_booked', 'session_paid',
                      'answered', 'handed_off', 'sent', 'sent_after_edits', 'discarded')),
  org_id            uuid references public.organizations (id) on delete set null,
  intake_session_id uuid references public.intake_sessions (id) on delete set null,
  thread_id         uuid references public.threads (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index ai_conversations_job_idx on public.ai_conversations (job, created_at desc);
create index ai_conversations_org_idx on public.ai_conversations (org_id);
create index ai_conversations_model_idx on public.ai_conversations (model_id);
create index ai_conversations_intake_idx on public.ai_conversations (intake_session_id);
create index ai_conversations_thread_idx on public.ai_conversations (thread_id);
create trigger ai_conversations_touch before update on public.ai_conversations
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------
-- 6. The cost log: one row per AI call. Never edited.
-- ---------------------------------------------------------------------

-- The model's three prices are copied onto each row, so a later price
-- change never rewrites what a past call cost.
-- conversation_id has no foreign key on purpose: a never-edited row cannot
-- be "set null" later. Conversations are kept as numbers anyway.
create table public.ai_usage (
  id                  bigint generated always as identity primary key,
  at                  timestamptz not null default now(),
  job                 text not null check (job in ('intake_chat', 'session_brief', 'assistant',
                        'new_work_interview', 'quote_draft', 'background', 'key_test')),
  conversation_id     uuid,
  model_id            uuid not null references public.llm_models (id) on delete restrict,
  -- Input tokens NOT read from the cache, input tokens read from the cache,
  -- and output tokens (thinking included).
  input_tokens        integer not null check (input_tokens >= 0),
  cached_input_tokens integer not null check (cached_input_tokens >= 0),
  output_tokens       integer not null check (output_tokens >= 0),
  -- Milliseconds from sending the request to the first words of the reply.
  first_reply_ms      integer check (first_reply_ms >= 0),
  is_backup           boolean not null default false,   -- the job's backup model answered
  is_saver            boolean not null default false,   -- the saver model answered
  is_practice         boolean not null default false,
  -- The prices in force at that moment (micro-dollars per million tokens).
  input_micro_usd     bigint not null check (input_micro_usd >= 0),
  output_micro_usd    bigint not null check (output_micro_usd >= 0),
  cached_micro_usd    bigint not null check (cached_micro_usd >= 0),
  cost_micro_usd      bigint not null check (cost_micro_usd >= 0),
  -- The cost must follow from the tokens and the prices on the row
  -- (src/lib/ai/cost.ts does the same sum, rounded to a micro-dollar).
  constraint ai_usage_cost_matches check (
    cost_micro_usd = round((input_tokens::numeric * input_micro_usd
                            + cached_input_tokens::numeric * cached_micro_usd
                            + output_tokens::numeric * output_micro_usd) / 1000000))
);
create index ai_usage_at_idx on public.ai_usage (at desc);
create index ai_usage_job_idx on public.ai_usage (job, at desc);
create index ai_usage_model_idx on public.ai_usage (model_id, at desc);
create index ai_usage_conversation_idx on public.ai_usage (conversation_id);
create trigger ai_usage_never_edited before update or delete on public.ai_usage
  for each row execute function private.never_edited();

-- ---------------------------------------------------------------------
-- 7. The running monthly total
-- ---------------------------------------------------------------------

-- month: the first day of the calendar month, in UTC.
-- events: the cap events already recorded this month (a copy of
-- ai_cap_events' keys), so the cap check needs this one row only.
create table public.ai_monthly_spend (
  month          date primary key check (extract(day from month) = 1),
  cost_micro_usd bigint not null default 0 check (cost_micro_usd >= 0),
  calls          integer not null default 0 check (calls >= 0),
  events         text[] not null default '{}',
  updated_at     timestamptz not null default now()
);

-- After each ai_usage row: add its cost to the month and to the
-- conversation. Runs as the owner, so nobody needs write rights on these.
create function private.ai_usage_add_up() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.ai_monthly_spend (month, cost_micro_usd, calls, updated_at)
  values (date_trunc('month', new.at at time zone 'UTC')::date, new.cost_micro_usd, 1, now())
  on conflict (month) do update
    set cost_micro_usd = public.ai_monthly_spend.cost_micro_usd + excluded.cost_micro_usd,
        calls = public.ai_monthly_spend.calls + 1,
        updated_at = now();
  if new.conversation_id is not null then
    update public.ai_conversations
       set cost_micro_usd = cost_micro_usd + new.cost_micro_usd, calls = calls + 1
     where id = new.conversation_id;
  end if;
  return null;
end;
$$;
create trigger ai_usage_add_up after insert on public.ai_usage
  for each row execute function private.ai_usage_add_up();

-- ---------------------------------------------------------------------
-- 8. Cap events. Never edited.
-- ---------------------------------------------------------------------

-- Event keys:
--   alert_<percent>  spending crossed an alert point (alert_50, alert_80)
--   saver_on         spending crossed the saver point: new conversations
--                    use the saver model
--   paused           spending reached the cap: no AI call is made
--   resumed          a call went through again after a pause (the cap was
--                    raised)
--   projected_over   the daily projection points past the cap
create table public.ai_cap_events (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),
  month          date not null check (extract(day from month) = 1),
  event          text not null check (event ~ '^(alert_[0-9]{1,2}|saver_on|paused|resumed|projected_over)$'),
  -- What the numbers were when it fired.
  spend_micro_usd bigint not null check (spend_micro_usd >= 0),
  cap_cents      integer not null check (cap_cents >= 0),
  -- The projected month total, for projected_over only.
  projected_micro_usd bigint check (projected_micro_usd >= 0),
  unique (month, event)
);
create trigger ai_cap_events_never_edited before update or delete on public.ai_cap_events
  for each row execute function private.never_edited();

-- Server only: records one cap event, once a month. Returns true the first
-- time (the caller then sends the alert) and false when it already fired.
-- Each new event also goes in the audit log.
create function public.ai_record_cap_event(
  p_month date, p_event text, p_spend_micro_usd bigint, p_cap_cents integer,
  p_projected_micro_usd bigint default null
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.ai_cap_events (month, event, spend_micro_usd, cap_cents, projected_micro_usd)
  values (p_month, p_event, p_spend_micro_usd, p_cap_cents, p_projected_micro_usd)
  on conflict (month, event) do nothing
  returning id into v_id;
  if v_id is null then
    return false;   -- already fired this month
  end if;

  -- Keep the copy on the month's row, so the next check sees it.
  insert into public.ai_monthly_spend (month, events) values (p_month, array[p_event])
  on conflict (month) do update
    set events = array_append(public.ai_monthly_spend.events, p_event), updated_at = now();

  perform private.write_audit('ai.cap_event', null, 'ai_cap_events', v_id::text,
    'AI spending: ' || p_event,
    jsonb_build_object('event', p_event, 'month', p_month, 'spend_micro_usd', p_spend_micro_usd,
                       'cap_cents', p_cap_cents, 'projected_micro_usd', p_projected_micro_usd));
  return true;
end;
$$;

-- Server only: who hears about AI spending. Every active team member who
-- holds llm.manage (the superadmins, unless an override says otherwise).
create function public.ai_alert_recipients() returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$
  select s.user_id from public.staff_members s
   where s.active and private.user_has_permission(s.user_id, 'llm.manage', null)
$$;

-- ---------------------------------------------------------------------
-- 9. Versioned prompts. Never edited: each save is a new version.
-- ---------------------------------------------------------------------

create table public.ai_prompts (
  id         uuid primary key default gen_random_uuid(),
  -- Which feature it is for, e.g. "intake_chat.fit_rules".
  key        text not null check (key ~ '^[a-z][a-z0-9_.]{1,79}$'),
  version    integer not null check (version >= 1),
  body       text not null check (length(body) between 1 and 100000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (key, version)
);
create trigger ai_prompts_never_edited before update or delete on public.ai_prompts
  for each row execute function private.never_edited();

-- ---------------------------------------------------------------------
-- 10. Provider key actions. They run as the owner and check llm.manage
--     themselves. Only the portal's server calls them: the browser never
--     sees a key, sealed or plain.
-- ---------------------------------------------------------------------

-- Adds a provider's key, or replaces it. The server has already tested the
-- key with one tiny real call and sealed it (src/lib/ai/keys.ts).
--   p_key     fingerprint of the vault key the server sealed with
--   p_sealed  {v, kemCiphertext, wrappedKey, wrapIv, iv, ciphertext}
-- Needs llm.manage (superadmins, after two-factor), never while viewing as a
-- client. Returns 'add' or 'replace'. The audit entry names the provider
-- only: no part of the key.
create function public.llm_provider_save(
  p_provider text, p_key_last4 text, p_key text, p_sealed jsonb
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_key_id uuid;
  v_action text;
begin
  if (select private.viewing_org()) is not null or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage AI providers' using errcode = 'insufficient_privilege';
  end if;
  select k.id into v_key_id from private.vault_keys k where k.fingerprint = p_key and k.retired_at is null;
  if v_key_id is null then
    raise exception 'Unknown or retired vault key' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_sealed) <> 'object' or (p_sealed ->> 'v') is distinct from '1' then
    raise exception 'Not a sealed secret' using errcode = 'check_violation';
  end if;

  v_action := case when exists (select 1 from private.llm_providers where provider = p_provider)
                   then 'replace' else 'add' end;
  -- Wrong sizes or bad base64 (decoded to null) are refused by the table's checks.
  insert into private.llm_providers
    (provider, key_last4, key_id, format, kem_ciphertext, wrapped_key, wrap_iv, iv, ciphertext,
     tested_at, added_by)
  values
    (p_provider, p_key_last4, v_key_id, 1,
     private.from_base64(p_sealed ->> 'kemCiphertext'), private.from_base64(p_sealed ->> 'wrappedKey'),
     private.from_base64(p_sealed ->> 'wrapIv'), private.from_base64(p_sealed ->> 'iv'),
     private.from_base64(p_sealed ->> 'ciphertext'), now(), (select auth.uid()))
  on conflict (provider) do update
    set key_last4 = excluded.key_last4, key_id = excluded.key_id, format = excluded.format,
        kem_ciphertext = excluded.kem_ciphertext, wrapped_key = excluded.wrapped_key,
        wrap_iv = excluded.wrap_iv, iv = excluded.iv, ciphertext = excluded.ciphertext,
        tested_at = excluded.tested_at, added_by = excluded.added_by, updated_at = now();

  perform private.write_audit('llm_providers.' || v_action, null, 'llm_providers', p_provider,
    case v_action when 'add' then 'Added' else 'Replaced' end || ' the AI key for ' || p_provider, jsonb_build_object('provider', p_provider));
  return v_action;
end;
$$;

-- Removes a provider's key. Calls to its models then fail over to the
-- backup model (or pause the job when the backup has no key either).
create function public.llm_provider_remove(p_provider text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage AI providers' using errcode = 'insufficient_privilege';
  end if;
  delete from private.llm_providers where provider = p_provider;
  if found then
    perform private.write_audit('llm_providers.remove', null, 'llm_providers', p_provider,
      'Removed the AI key for ' || p_provider, jsonb_build_object('provider', p_provider));
  end if;
end;
$$;

-- The Providers screen: which providers have a key, its last 4 characters
-- and when it was added or replaced. Never the key. Needs llm.manage.
create function public.llm_provider_list()
returns table (provider text, key_last4 text, added_by_name text, tested_at timestamptz,
               created_at timestamptz, updated_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage AI providers' using errcode = 'insufficient_privilege';
  end if;
  return query
    select p.provider, p.key_last4, s.full_name, p.tested_at, p.created_at, p.updated_at
      from private.llm_providers p
      left join public.staff_members s on s.user_id = p.added_by
     order by p.provider;
end;
$$;

-- Server only: the sealed key of one provider, for an AI call. The server
-- opens it with the vault's private key, uses it for that call and keeps
-- no copy. Null when the provider has no key.
create function public.llm_provider_sealed(p_provider text) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'key', k.fingerprint,
    'sealed', jsonb_build_object(
      'v', p.format,
      -- encode() breaks long base64 into lines; take the line breaks out.
      'kemCiphertext', replace(encode(p.kem_ciphertext, 'base64'), E'\n', ''),
      'wrappedKey',    replace(encode(p.wrapped_key, 'base64'), E'\n', ''),
      'wrapIv',        replace(encode(p.wrap_iv, 'base64'), E'\n', ''),
      'iv',            replace(encode(p.iv, 'base64'), E'\n', ''),
      'ciphertext',    replace(encode(p.ciphertext, 'base64'), E'\n', '')))
    from private.llm_providers p join private.vault_keys k on k.id = p.key_id
   where p.provider = p_provider
$$;

-- The Cost log's totals per model for one month (and optionally one job
-- and one model). Runs with the CALLER's rights ("security invoker"), so
-- row-level security applies: someone who may not read ai_usage gets nothing.
create function public.ai_usage_totals(p_from timestamptz, p_to timestamptz, p_job text default null,
                                       p_model uuid default null)
returns table (model_id uuid, calls bigint, input_tokens bigint, cached_input_tokens bigint,
               output_tokens bigint, cost_micro_usd bigint)
language sql stable security invoker set search_path = ''
as $$
  select u.model_id, count(*), sum(u.input_tokens), sum(u.cached_input_tokens), sum(u.output_tokens),
         sum(u.cost_micro_usd)
    from public.ai_usage u
   where u.at >= p_from and u.at < p_to
     and (p_job is null or u.job = p_job)
     and (p_model is null or u.model_id = p_model)
   group by u.model_id
   order by 6 desc
$$;

-- ---------------------------------------------------------------------
-- 11. Who may call the functions
-- ---------------------------------------------------------------------
revoke all on function public.llm_provider_save(text, text, text, jsonb), public.llm_provider_remove(text),
  public.llm_provider_list() from public, anon;
grant execute on function public.llm_provider_save(text, text, text, jsonb), public.llm_provider_remove(text),
  public.llm_provider_list() to authenticated;

revoke all on function public.ai_usage_totals(timestamptz, timestamptz, text, uuid) from public, anon;
grant execute on function public.ai_usage_totals(timestamptz, timestamptz, text, uuid) to authenticated;

revoke all on function public.llm_provider_sealed(text),
  public.ai_record_cap_event(date, text, bigint, integer, bigint), public.ai_alert_recipients()
  from public, anon, authenticated;
grant execute on function public.llm_provider_sealed(text),
  public.ai_record_cap_event(date, text, bigint, integer, bigint), public.ai_alert_recipients()
  to service_role;

revoke all on function private.ai_usage_add_up() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 12. Rights on the tables. Nothing relies on defaults.
-- ---------------------------------------------------------------------

-- The private key table: no API role at all; only the functions above.
revoke all on private.llm_providers from public, anon, authenticated, service_role;
alter table private.llm_providers enable row level security;

revoke all on public.llm_models, public.llm_assignments, public.ai_settings, public.ai_conversations,
  public.ai_usage, public.ai_monthly_spend, public.ai_cap_events, public.ai_prompts
  from public, anon, authenticated, service_role;

-- People (the policies below narrow each one).
grant select on public.llm_models, public.llm_assignments, public.ai_settings, public.ai_conversations,
  public.ai_usage, public.ai_monthly_spend, public.ai_cap_events, public.ai_prompts to authenticated;
-- Prices and the "last checked" day; the model's identity stays fixed.
grant insert (provider, api_model_id, name, input_micro_usd, output_micro_usd, cached_micro_usd,
              prices_checked_on, active),
      update (name, input_micro_usd, output_micro_usd, cached_micro_usd, prices_checked_on, active)
  on public.llm_models to authenticated;
grant update (model_id, backup_model_id, keep_own_on_saver) on public.llm_assignments to authenticated;
grant update (default_model_id, backup_model_id, saver_model_id, monthly_cap_cents, alert_percents,
              saver_percent, conversation_limit_cents)
  on public.ai_settings to authenticated;
grant insert (key, version, body) on public.ai_prompts to authenticated;

-- The server's secret key: reads everything it needs to pick a model and
-- check the cap; writes conversations and usage rows. The running total
-- and the cap events are written only by the functions above.
grant select on public.llm_models, public.llm_assignments, public.ai_settings, public.ai_conversations,
  public.ai_usage, public.ai_monthly_spend, public.ai_cap_events, public.ai_prompts to service_role;
grant insert, update on public.ai_conversations to service_role;
grant insert on public.ai_usage to service_role;

-- ---------------------------------------------------------------------
-- 13. Row-level security policies
-- ---------------------------------------------------------------------
alter table public.llm_models       enable row level security;
alter table public.llm_assignments  enable row level security;
alter table public.ai_settings      enable row level security;
alter table public.ai_conversations enable row level security;
alter table public.ai_usage         enable row level security;
alter table public.ai_monthly_spend enable row level security;
alter table public.ai_cap_events    enable row level security;
alter table public.ai_prompts       enable row level security;

-- Models, assignments, settings and prompts: the team reads; llm.manage writes.
create policy "llm_models: team reads" on public.llm_models for select to authenticated
  using ((select private.is_staff()));
create policy "llm_models: add" on public.llm_models for insert to authenticated
  with check ((select private.has_permission('llm.manage', null)));
create policy "llm_models: change" on public.llm_models for update to authenticated
  using ((select private.has_permission('llm.manage', null)))
  with check ((select private.has_permission('llm.manage', null)));

create policy "llm_assignments: team reads" on public.llm_assignments for select to authenticated
  using ((select private.is_staff()));
create policy "llm_assignments: change" on public.llm_assignments for update to authenticated
  using ((select private.has_permission('llm.manage', null)))
  with check ((select private.has_permission('llm.manage', null)));

create policy "ai_settings: team reads" on public.ai_settings for select to authenticated
  using ((select private.is_staff()));
create policy "ai_settings: change" on public.ai_settings for update to authenticated
  using ((select private.has_permission('llm.manage', null)))
  with check ((select private.has_permission('llm.manage', null)));

create policy "ai_prompts: team reads" on public.ai_prompts for select to authenticated
  using ((select private.is_staff()));
create policy "ai_prompts: add a version" on public.ai_prompts for insert to authenticated
  with check ((select private.has_permission('llm.manage', null)));

-- Conversations, the cost log and the monthly total: llm.manage or
-- ops.view read them. Only the server writes.
create policy "ai_conversations: read" on public.ai_conversations for select to authenticated
  using ((select private.has_permission('llm.manage', null)) or (select private.has_permission('ops.view', null)));
create policy "ai_usage: read" on public.ai_usage for select to authenticated
  using ((select private.has_permission('llm.manage', null)) or (select private.has_permission('ops.view', null)));
create policy "ai_monthly_spend: read" on public.ai_monthly_spend for select to authenticated
  using ((select private.has_permission('llm.manage', null)) or (select private.has_permission('ops.view', null)));
-- Cap events: llm.manage only.
create policy "ai_cap_events: read" on public.ai_cap_events for select to authenticated
  using ((select private.has_permission('llm.manage', null)));

-- The two safety locks on every new table:
--   * staff see and change nothing until the session has passed two-factor;
--   * every insert, update or delete is refused while viewing as a client.
do $$
declare
  t text;
begin
  foreach t in array array['llm_models', 'llm_assignments', 'ai_settings', 'ai_conversations', 'ai_usage',
                           'ai_monthly_spend', 'ai_cap_events', 'ai_prompts'] loop
    execute format($f$
      create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all to authenticated
        using (not (select private.is_staff()) or (select private.is_aal2()))
        with check (not (select private.is_staff()) or (select private.is_aal2()));
      create policy "%1$s: read-only while viewing as (insert)" on public.%1$I as restrictive for insert
        to authenticated with check ((select private.viewing_org()) is null);
      create policy "%1$s: read-only while viewing as (update)" on public.%1$I as restrictive for update
        to authenticated using ((select private.viewing_org()) is null);
      create policy "%1$s: read-only while viewing as (delete)" on public.%1$I as restrictive for delete
        to authenticated using ((select private.viewing_org()) is null);
    $f$, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 14. Audit: every change to the AI settings is recorded (Build spec,
--     "Audit log": AI settings). Usage rows and conversations are numbers
--     written by the server, not settings, so they have no trigger. Cap
--     events write their own entry (ai_record_cap_event).
-- ---------------------------------------------------------------------
create trigger audit after insert or update or delete on public.llm_models
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.llm_assignments
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.ai_settings
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.ai_prompts
  for each row execute function private.audit_row_change();
