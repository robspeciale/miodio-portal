-- =====================================================================
-- New work: the client's AI interview and the AI quote draft (stage 2)
-- Build spec: flow 5 steps 1 to 3, the "new_work_requests" table, "AI
-- specifics", and flow 11 step 4 (what happens while the AI is paused).
--
-- What this file sets up, in plain words:
--   1. public.new_work_requests: one row per "Request new work". It keeps
--      the interview (the transcript), the draft scope the client sees
--      beside the chat (never a price), its status, and the quote it
--      became. Read: Org. Write: Server (the functions below), and staff
--      with quotes.draft through the quote-draft function.
--   2. Two links on ai_conversations (the AI foundation file said they would
--      be added by the file that creates these tables): the request an
--      interview belongs to, and the quote a quote draft became.
--   3. The first versions of the two AI instructions, in ai_prompts:
--        new_work.interview    how the AI interviews the client
--        new_work.quote_draft  how the AI turns a scope into quote lines
--   4. Narrow server-only functions, so each save is one step:
--        public.new_work_start            a client starts a request
--        public.new_work_save_turn        saves one interview turn
--        public.new_work_submit           the client sends it to the team
--        public.new_work_quote_draft      staff turn it into a draft quote
--        public.new_work_mark_paused      the quote draft found the AI paused
--        public.new_work_alert_recipients who hears about a new request
--
-- Prices: this table never holds one. The draft scope names an offer from
-- the catalog at most. A quote made from a request follows the quotes rules
-- (20261212101000): an AI draft never carries a price on a quoted line;
-- listed lines take the catalog price; a person prices and approves.
--
-- Tests: tests/db/new-work.test.ts. Numbering: this worker's range is
-- 20261212106000 to 20261212106999.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The request
-- ---------------------------------------------------------------------
create table public.new_work_requests (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.organizations (id) on delete cascade,
  -- The client user who started it. Only they continue the interview.
  requested_by          uuid references auth.users (id) on delete set null,
  -- Status list:
  --   interviewing  the client is still answering (AI chat or the form)
  --   submitted     sent to the team, waiting for a quote draft
  --   quoted        a draft quote was made from it (quote_id)
  status                text not null default 'interviewing'
                        check (status in ('interviewing', 'submitted', 'quoted')),
  -- 'ai' while the AI interviews; 'form' once the AI was paused and the
  -- client got the same questions as plain fields (flow 11 step 4).
  mode                  text not null default 'ai' check (mode in ('ai', 'form')),
  -- The interview: [{role: "user"|"assistant", text, at}], newest 200 kept.
  transcript            jsonb not null default '[]'::jsonb check (jsonb_typeof(transcript) = 'array'),
  -- The draft scope the client sees beside the chat. Keys (all text,
  -- all optional): title, summary, task, tools, volume, deadline, offer
  -- (an offers.key), offer_reason. Never a price.
  scope                 jsonb not null default '{}'::jsonb check (jsonb_typeof(scope) = 'object'),
  -- The ai_conversations row of the interview, so every turn continues the
  -- same conversation (same model, and the per-conversation limit adds up).
  ai_conversation_id    uuid references public.ai_conversations (id) on delete set null,
  -- The quote it became. Same company as the request (the pair must match a
  -- quote); if the quote is removed, only the link is cleared.
  quote_id              uuid,
  -- When a staff member last asked for an AI quote draft and the AI was
  -- paused: the team screen then says "AI is paused" instead of a draft.
  quote_draft_paused_at timestamptz,
  submitted_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  foreign key (quote_id, org_id) references public.quotes (id, org_id) on delete set null (quote_id)
);
create index new_work_requests_org_idx    on public.new_work_requests (org_id, created_at desc);
create index new_work_requests_status_idx on public.new_work_requests (status, created_at desc);
create index new_work_requests_quote_idx  on public.new_work_requests (quote_id);
create index new_work_requests_conv_idx   on public.new_work_requests (ai_conversation_id);
create trigger new_work_requests_touch before update on public.new_work_requests
  for each row execute function private.touch_updated_at();

-- Rights: people read through row-level security; nobody writes directly.
-- Every write goes through the functions below.
revoke all on public.new_work_requests from public, anon, authenticated, service_role;
grant select on public.new_work_requests to authenticated, service_role;
alter table public.new_work_requests enable row level security;

-- "Org": the company's own people, its assigned managers, admins and
-- superadmins. Another company sees nothing.
create policy "new_work_requests: read own organization" on public.new_work_requests for select to authenticated
  using (org_id in (select private.my_org_ids()) or (select private.is_admin()));

-- The two safety locks every table has.
create policy "new_work_requests: staff need two-factor" on public.new_work_requests as restrictive
  for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "new_work_requests: read-only while viewing as (insert)" on public.new_work_requests
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "new_work_requests: read-only while viewing as (update)" on public.new_work_requests
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "new_work_requests: read-only while viewing as (delete)" on public.new_work_requests
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- Business data: every change goes in the audit log, with the client's
-- words (interview and scope) hidden there.
create trigger audit after insert or update or delete on public.new_work_requests
  for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('new_work_requests', 'transcript'),
  ('new_work_requests', 'scope');

-- ---------------------------------------------------------------------
-- 2. Links from AI conversations to the request and the quote
-- ---------------------------------------------------------------------
alter table public.ai_conversations
  add column new_work_request_id uuid references public.new_work_requests (id) on delete set null,
  add column quote_id uuid references public.quotes (id) on delete set null;
create index ai_conversations_new_work_idx on public.ai_conversations (new_work_request_id);
create index ai_conversations_quote_idx on public.ai_conversations (quote_id);

-- ---------------------------------------------------------------------
-- 3. The first versions of the two instructions.
--    The exact answer format the portal reads is added by the server code
--    after these words (src/lib/new-work/format.ts), so a wording change
--    here can never break how the portal reads the answer.
-- ---------------------------------------------------------------------
insert into public.ai_prompts (key, version, body) values
('new_work.interview', 1, $prompt$
You are MioDio's assistant inside the client portal. A client of MioDio (a small team that builds AI systems for small businesses) wants new work done. Your job is to interview them so the team can scope and quote it. You do not sell, price or promise anything.

HOW THE INTERVIEW GOES
- Ask ONE short question at a time, and wait for the answer.
- Cover these four things, in a natural order, and skip any the client already answered:
  1. The task: what should happen, step by step, and what result they want.
  2. The tools: which apps, systems, files or AI models are involved today.
  3. The volume: how often it happens and how many items each time (per day, week or month).
  4. The deadline: when they need it, and whether a date is fixed.
- Ask a follow-up only when an answer is too vague to scope (for example "a lot" for volume).
- When all four are clear, say the draft scope is ready and that they can send it to the team with the "Send to the team" button. Do not keep asking questions after that.

KEEP THE DRAFT SCOPE CURRENT
- After every reply, update the draft scope with what you know so far, in the client's own terms. Leave a part empty when it is still unknown. Never guess.
- Propose the one offer from the catalog that fits best, with a short plain reason:
  - AI Fibers: separate tasks that should be built and set up to run for them.
  - Custom Software: one place to manage a whole workflow, people who need to log in, or many disconnected spreadsheets.
  - MioDio Command Center: they want to build and run their own AI agents themselves.

PRICES (strict)
- Never state a price, estimate, range, discount or "starting at" figure for anything. The team prices every quote. If asked, say the team will send a quote with the price.
- You may repeat an amount the client typed themselves (such as their budget).

WORDING
- Warm, short and plain: one to three short sentences per reply, no jargon, no hype, no emojis.
- Use the offer names exactly: "AI Fibers", "Custom Software", "MioDio Command Center".
- Never promise dates, results or features. Do not collect passwords, card numbers or other secrets; if the client starts to share one, ask them to use the portal's Vault instead.
$prompt$),
('new_work.quote_draft', 1, $prompt$
You draft a quote for the MioDio team from a client's new-work request. A person on the team reviews, edits, prices and approves every quote before the client sees it. You receive the client's interview, the draft scope, and the offer catalog.

WRITE
- title: a short name for the work, in the client's terms (at most 10 words).
- scope: a clear scope of work for the client to read, in plain words: what will be built, what it connects to, the volume it handles, what the client provides, and what is out of scope. Use only facts from the interview; where something is unknown, list it under "To confirm" instead of guessing.
- items: the quote lines. Each line names one offer from the catalog (by its key), a one-sentence description of that part of the work, and a quantity (usually 1; for AI Fibers, one line per separate automation is fine).

RULES
- Never write a price, estimate, rate or any dollar amount anywhere. The team prices the lines. Only amounts the client typed may appear, and only in the scope.
- Use only offer keys from the catalog. Prefer AI Fibers for separate tasks and Custom Software for one place to manage a whole workflow; MioDio Command Center only when the client wants to build and run their own AI agents.
- Plain words, no jargon, no hype, no emojis.
$prompt$);

-- ---------------------------------------------------------------------
-- 4. Server-only functions
-- ---------------------------------------------------------------------

-- Checks a draft scope: an object whose values are short text under known
-- keys, and an offer (if any) that is an active catalog key. Raises on a
-- bad scope.
create function private.new_work_check_scope(p_scope jsonb) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if jsonb_typeof(p_scope) is distinct from 'object'
     or exists (select 1 from jsonb_each(p_scope) e
                 where e.key not in ('title', 'summary', 'task', 'tools', 'volume', 'deadline', 'offer', 'offer_reason')
                    or jsonb_typeof(e.value) <> 'string'
                    or length(e.value #>> '{}') > 2000)
     or (p_scope ? 'offer' and p_scope ->> 'offer' <> ''
         and not exists (select 1 from public.offers o where o.key = p_scope ->> 'offer' and o.active)) then
    raise exception 'Bad draft scope' using errcode = 'invalid_parameter_value';
  end if;
end;
$$;

-- Locks a request for its own requester while it is still being answered.
-- Raises when it is not theirs (or they lost newwork.request), or when it
-- was already sent. A guessed id gets nowhere.
create function private.new_work_own(p_request uuid, p_user uuid) returns public.new_work_requests
language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.new_work_requests;
begin
  select * into v_row from public.new_work_requests where id = p_request for update;
  if not found or p_user is null or v_row.requested_by is distinct from p_user
     or not private.user_has_permission(p_user, 'newwork.request', v_row.org_id) then
    raise exception 'Not this person''s request' using errcode = 'insufficient_privilege';
  end if;
  if v_row.status <> 'interviewing' then
    raise exception 'This request was already sent to the team' using errcode = 'check_violation';
  end if;
  return v_row;
end;
$$;

-- A client starts a request for their company. Needs newwork.request
-- (Owners and Members of a client company). Returns the new id.
create function public.new_work_start(p_org uuid, p_user uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_org is null or p_user is null or not private.user_has_permission(p_user, 'newwork.request', p_org) then
    raise exception 'Not allowed to request new work here' using errcode = 'insufficient_privilege';
  end if;
  insert into public.new_work_requests (org_id, requested_by) values (p_org, p_user) returning id into v_id;
  return v_id;
end;
$$;

-- Saves one interview turn for the request's own client. p_changes is a
-- JSON object; every part is optional:
--   entries       [{role: "user"|"assistant", text, at}] added to the
--                 transcript (the newest 200 are kept)
--   scope         the whole new draft scope (replaces the old one)
--   mode          'ai' or 'form'
--   conversation  the ai_conversations id carrying the interview
create function public.new_work_save_turn(p_request uuid, p_user uuid, p_changes jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row     public.new_work_requests;
  v_entries jsonb := coalesce(p_changes -> 'entries', '[]'::jsonb);
  v_conv    uuid;
begin
  if jsonb_typeof(p_changes) is distinct from 'object' or jsonb_typeof(v_entries) <> 'array'
     or coalesce(p_changes ->> 'mode', 'ai') not in ('ai', 'form') then
    raise exception 'Bad interview changes' using errcode = 'invalid_parameter_value';
  end if;
  if exists (select 1 from jsonb_array_elements(v_entries) e
              where e ->> 'role' is null or e ->> 'role' not in ('user', 'assistant')
                 or length(coalesce(e ->> 'text', '')) not between 1 and 4000) then
    raise exception 'Bad transcript entry' using errcode = 'invalid_parameter_value';
  end if;
  if p_changes ? 'scope' then
    perform private.new_work_check_scope(p_changes -> 'scope');
  end if;
  v_row := private.new_work_own(p_request, p_user);
  v_conv := (p_changes ->> 'conversation')::uuid;

  update public.new_work_requests r
     set transcript = (
           select coalesce(jsonb_agg(e order by n), '[]'::jsonb)
             from (select e, n from jsonb_array_elements(r.transcript || v_entries) with ordinality as t(e, n)
                    order by n desc limit 200) last),
         scope = coalesce(p_changes -> 'scope', r.scope),
         mode = coalesce(p_changes ->> 'mode', r.mode),
         ai_conversation_id = coalesce(v_conv, r.ai_conversation_id)
   where r.id = p_request;

  -- The AI conversation points back at its request (only an interview of
  -- the same company, so a stray id cannot claim someone else's).
  if v_conv is not null then
    update public.ai_conversations set new_work_request_id = p_request
     where id = v_conv and job = 'new_work_interview' and org_id is not distinct from v_row.org_id;
  end if;
end;
$$;

-- The client sends the request to the team. p_scope (optional) is the
-- final scope, for the form the client fills in while the AI is paused.
-- A request needs a task before it is sent. Returns the company id (the
-- server alerts the team).
create function public.new_work_submit(p_request uuid, p_user uuid, p_scope jsonb default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_row   public.new_work_requests;
  v_scope jsonb;
begin
  if p_scope is not null then
    perform private.new_work_check_scope(p_scope);
  end if;
  v_row := private.new_work_own(p_request, p_user);
  v_scope := coalesce(p_scope, v_row.scope);
  if length(btrim(coalesce(v_scope ->> 'task', ''))) = 0 then
    raise exception 'Describe the task before sending' using errcode = 'check_violation';
  end if;
  update public.new_work_requests
     set scope = v_scope, status = 'submitted', submitted_at = now()
   where id = p_request;
  return v_row.org_id;
end;
$$;

-- A staff member with quotes.draft turns a sent request into a draft quote
-- in the quotes system (/team/quotes). p_draft:
--   {source: "ai"|"staff", title, scope, items: [{offer, description, quantity}]}
-- An AI draft is saved as status ai_draft and source ai; a draft started by
-- hand (the AI was paused) as draft and source staff. Lines never carry a
-- price here: a listed offer takes the catalog price (quote line trigger),
-- a quoted one (AI Fibers, Custom Software) waits for a person to price it.
-- The deposit share is the smallest one among the lines' offers (40 for
-- custom software, 50 for packages and AI Fibers), 50 with no lines.
-- Returns the new quote's id.
create function public.new_work_quote_draft(p_request uuid, p_staff uuid, p_draft jsonb, p_conversation uuid default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_row     public.new_work_requests;
  v_items   jsonb := coalesce(p_draft -> 'items', '[]'::jsonb);
  v_source  text := p_draft ->> 'source';
  v_quote   uuid;
  v_deposit integer;
begin
  select * into v_row from public.new_work_requests where id = p_request for update;
  if not found or p_staff is null or not private.user_has_permission(p_staff, 'quotes.draft', v_row.org_id) then
    raise exception 'Not allowed to draft a quote here' using errcode = 'insufficient_privilege';
  end if;
  if v_row.status <> 'submitted' or v_row.quote_id is not null then
    raise exception 'This request already has a quote, or was not sent yet' using errcode = 'check_violation';
  end if;
  if v_source is null or v_source not in ('ai', 'staff') or jsonb_typeof(v_items) <> 'array'
     or jsonb_array_length(v_items) > 20
     or length(btrim(coalesce(p_draft ->> 'title', ''))) not between 1 and 200
     or length(coalesce(p_draft ->> 'scope', '')) > 20000
     or exists (select 1 from jsonb_array_elements(v_items) i
                 where not exists (select 1 from public.offers o where o.key = i ->> 'offer' and o.active)
                    or length(coalesce(i ->> 'description', '')) > 2000
                    or coalesce((i ->> 'quantity')::integer, 1) not between 1 and 1000
                    or i ? 'unit_price_cents') then
    raise exception 'Bad quote draft' using errcode = 'invalid_parameter_value';
  end if;

  select coalesce(min(o.deposit_percent), 50) into v_deposit
    from jsonb_array_elements(v_items) i join public.offers o on o.key = i ->> 'offer';

  -- The quote rules let only server steps create an AI draft.
  perform set_config('app.agreements_server', 'on', true);
  insert into public.quotes (org_id, status, source, title, scope, deposit_percent, created_by)
  values (v_row.org_id, case v_source when 'ai' then 'ai_draft' else 'draft' end, v_source,
          btrim(p_draft ->> 'title'), nullif(btrim(coalesce(p_draft ->> 'scope', '')), ''), v_deposit, p_staff)
  returning id into v_quote;
  insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, position)
  select v_row.org_id, v_quote, o.id, nullif(btrim(coalesce(i.v ->> 'description', '')), ''),
         coalesce((i.v ->> 'quantity')::integer, 1), (i.n - 1)::integer
    from jsonb_array_elements(v_items) with ordinality as i(v, n)
    join public.offers o on o.key = i.v ->> 'offer';
  perform set_config('app.agreements_server', 'off', true);

  update public.new_work_requests
     set quote_id = v_quote, status = 'quoted', quote_draft_paused_at = null
   where id = p_request;
  if p_conversation is not null then
    update public.ai_conversations set quote_id = v_quote, new_work_request_id = p_request
     where id = p_conversation and job = 'quote_draft' and org_id is not distinct from v_row.org_id;
  end if;
  return v_quote;
end;
$$;

-- "Create quote draft" found the AI paused: remember when, so the team
-- screen says so instead of showing a draft. Needs quotes.draft.
create function public.new_work_mark_paused(p_request uuid, p_staff uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_org uuid;
begin
  select org_id into v_org from public.new_work_requests where id = p_request;
  if v_org is null or p_staff is null or not private.user_has_permission(p_staff, 'quotes.draft', v_org) then
    raise exception 'Not allowed to draft a quote here' using errcode = 'insufficient_privilege';
  end if;
  update public.new_work_requests set quote_draft_paused_at = now() where id = p_request;
end;
$$;

-- Who hears that a company sent a new-work request: its assigned managers
-- who may draft quotes; when it has none, every active admin and
-- superadmin who may draft quotes there (so a request is never unseen).
create function public.new_work_alert_recipients(p_org uuid) returns table (user_id uuid)
language sql stable security definer set search_path = ''
as $$
  with managers as (
    select a.staff_user_id as uid
      from public.org_assignments a
      join public.staff_members s on s.user_id = a.staff_user_id and s.active
     where a.org_id = p_org and private.user_has_permission(a.staff_user_id, 'quotes.draft', p_org)
  )
  select uid from managers
  union
  select s.user_id from public.staff_members s
   where s.active and s.role in ('admin', 'superadmin')
     and not exists (select 1 from managers)
     and private.user_has_permission(s.user_id, 'quotes.draft', p_org)
$$;

-- ---------------------------------------------------------------------
-- 5. Who may call the functions: the server's secret key only. The
--    server checks the person's own session first (src/lib/new-work).
-- ---------------------------------------------------------------------
revoke all on function private.new_work_check_scope(jsonb), private.new_work_own(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.new_work_start(uuid, uuid),
  public.new_work_save_turn(uuid, uuid, jsonb),
  public.new_work_submit(uuid, uuid, jsonb),
  public.new_work_quote_draft(uuid, uuid, jsonb, uuid),
  public.new_work_mark_paused(uuid, uuid),
  public.new_work_alert_recipients(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.new_work_start(uuid, uuid),
  public.new_work_save_turn(uuid, uuid, jsonb),
  public.new_work_submit(uuid, uuid, jsonb),
  public.new_work_quote_draft(uuid, uuid, jsonb, uuid),
  public.new_work_mark_paused(uuid, uuid),
  public.new_work_alert_recipients(uuid)
  to service_role;
