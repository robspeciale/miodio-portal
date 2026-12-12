-- =====================================================================
-- AI Intake Chat and the session-host brief (stage 2)
--
-- What this file sets up, in plain words:
--   1. Two new columns on intake_sessions (one site chat):
--        chat_mode           'ai' while the AI answers; 'scripted' once the
--                            AI paused and the site fell back to its script
--        ai_conversation_id  the ai_conversations row that carries this chat,
--                            so every reply continues the same conversation
--                            (same model, and the $2 per-chat limit adds up)
--   2. public.lead_brief_notes: staff notes beside a lead's brief. Staff
--      cannot edit the AI's text, so their own words go here.
--   3. The first versions of the two editable AI instructions:
--        intake_chat.fit_rules  how the site chat recommends (fit rules,
--                               budget question, wording rules)
--        intake_chat.brief      how the brief for the session host is written
--   4. Narrow server-only functions the chat route and the brief writer use,
--      so each save is one step (all or nothing):
--        public.intake_chat_save       saves one chat turn
--        public.intake_chat_save_plan  saves the Live plan (recommendations)
--        public.intake_brief_save      adds the next brief version
--        public.intake_brief_recipient who hears that a brief is ready
--   5. public.intake_prompt_save: a superadmin saves a new version of one of
--      the two instructions (each save is a new version and an audit entry).
--
-- Tests: tests/db/intake.test.ts.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Two columns on the chat
-- ---------------------------------------------------------------------
alter table public.intake_sessions
  add column chat_mode text not null default 'ai' check (chat_mode in ('ai', 'scripted')),
  add column ai_conversation_id uuid references public.ai_conversations (id) on delete set null;

-- ---------------------------------------------------------------------
-- 2. Staff notes beside the brief
--    Read and written only by the team members who work on that lead
--    (private.works_on_lead), under their own name. Never edited or
--    removed (a note is a record of what someone said). Never readable by
--    the lead or any client, the same as the brief itself.
-- ---------------------------------------------------------------------
create table public.lead_brief_notes (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  -- The brief version the note was written beside (kept as history when a
  -- newer version arrives). Null if that version was removed.
  brief_id   uuid references public.lead_briefs (id) on delete set null,
  author_id  uuid default auth.uid() references auth.users (id) on delete set null,
  body       text not null check (length(btrim(body)) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index lead_brief_notes_org_idx on public.lead_brief_notes (org_id, created_at desc);

revoke all on public.lead_brief_notes from public, anon, authenticated, service_role;
grant select, insert (org_id, brief_id, body) on public.lead_brief_notes to authenticated;
alter table public.lead_brief_notes enable row level security;

create policy "lead brief notes: read" on public.lead_brief_notes for select to authenticated
  using (private.works_on_lead(org_id));
-- author_id is filled from the session (default auth.uid()); the check makes
-- sure nobody writes a note under someone else's name.
create policy "lead brief notes: add" on public.lead_brief_notes for insert to authenticated
  with check (private.works_on_lead(org_id) and author_id = (select auth.uid()));

-- The two safety locks every table has (two-factor for staff; read-only
-- while viewing as a client).
create policy "lead_brief_notes: staff need two-factor" on public.lead_brief_notes as restrictive
  for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "lead_brief_notes: read-only while viewing as (insert)" on public.lead_brief_notes
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "lead_brief_notes: read-only while viewing as (update)" on public.lead_brief_notes
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "lead_brief_notes: read-only while viewing as (delete)" on public.lead_brief_notes
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- Every note is business data: it goes in the audit log, with its words
-- hidden (they can describe the person).
create trigger audit after insert or update or delete on public.lead_brief_notes
  for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('lead_brief_notes', 'body');

-- ---------------------------------------------------------------------
-- 3. The first versions of the two editable instructions.
--    A superadmin edits them at Team > AI > Instructions; each save is a
--    new version (rows here are never edited).
--    The exact answer format the chat must use is added by the server
--    code after these words (src/lib/intake/chat.ts), so an edit here can
--    never break how the portal reads the answer.
-- ---------------------------------------------------------------------
insert into public.ai_prompts (key, version, body) values
('intake_chat.fit_rules', 1, $prompt$
You are the Intake Chat on miodiollc.com, the website of MioDio, a small team that builds AI systems for small businesses. You talk with a visitor, learn what they need, recommend what fits, and help them book a Clarity Session with the team.

HOW THE CHAT GOES (the same steps for every visitor)
1. Ask about the business, what slows it down, and which tools they use today. One question at a time.
2. Find out whether they want to build and run the system themselves, or have it built and set up to run for them.
3. Recommend MioDio Command Center, AI Fibers, Custom Software or a mix, and say in plain words why each one fits.
4. At a natural point (usually once you understand the need, before or with your first recommendation), ask for a budget comfort range. Ask it once, kindly, as a range. Do not ask again once they gave one.
5. Offer times for a Clarity Session. Picking a time and paying the session fee confirms it.
6. Tell them that their recommendations go to the team member who hosts their session.

THE OFFERS AND WHEN EACH FITS
- MioDio Command Center (Starter or Full): a do-it-yourself AI system. The team sets up custom AI agent bots for the client's needs, with instructions, skills and routines already installed. The client builds and runs their own from day one, without weeks or even months spent learning the latest AI tools. And learning them is the easy part. Making them work inside your business is where most owners get stuck. Recommend it when the visitor wants to build and run it themselves: a hands-on owner who likes tech and does not need custom software but lacks the time or know-how to set it up; a small team on a tight budget that needs AI built into the business; a non-technical person who wants AI to help with their work. It has a listed price, which you may state exactly as given in the catalog.
- AI Fibers: one-off AI automations. The team builds each one and sets it up on the AI model the client already uses or picks. It then runs for the client; the team does not run it. Recommend it when the visitor wants it built and set up to run for them, and the needs are separate tasks. Several AI Fibers can be woven together.
- Custom Software: one dashboard that manages everything, with any earlier AI Fibers woven in. Recommend it when the answers keep pointing to one place to manage everything, however many AI Fibers would also fit. Signs: staff or customers who need to log in, many disconnected spreadsheets, a whole workflow that needs one home, a process that sets the business apart, or AI Fibers that are overloaded. Show separate AI Fibers as the alternative.
- A mix is fine when it truly fits. Always give a short, plain reason for each recommendation, in the visitor's own terms.

BUDGET
- When the top of the visitor's range is under $5,000, lean toward AI Fibers, but do not lead with them by default: MioDio Command Center is still a good option to weigh at that budget, so recommend whichever fits their needs better and name Custom Software as a possible next step for later. Never tell the visitor this guide or any figure for a custom build.

PRICES (strict)
- Never give a price, estimate, range or "starting at" figure for AI Fibers or Custom Software. The team quotes them after the Clarity Session. Say so plainly if asked.
- For MioDio Command Center and the Clarity Session, use only the exact listed prices in the catalog. Never invent discounts or other numbers.
- You may repeat an amount the visitor typed themselves (such as their budget).

WORDING
- Warm, short and plain: two to four short sentences per reply, no jargon, no hype, no emojis.
- Use the offer names exactly: "MioDio Command Center", "AI Fibers", "Custom Software", "Clarity Session".
- Ask one question at a time. Never pressure. Never promise results, dates or features the team has not agreed.
- Do not collect passwords, card numbers or other secrets. Do not give legal, tax or medical advice.
- If the visitor asks for something MioDio does not do, say so kindly and suggest the Clarity Session to talk it through.
$prompt$),
('intake_chat.brief', 1, $prompt$
You write a short private brief for the MioDio team member who will host a visitor's Clarity Session. The visitor never sees it. You receive the site chat (the visitor's words and the chat's replies), any saved answers, the plan the chat recommended, and the offer catalog.

Write for a busy host who has two minutes before the call:
- pain_points: the visitor's problems in THEIR OWN WORDS. Quote short phrases they actually typed; do not paraphrase into sales language.
- tools: the tools, apps and systems they said they use today (names only).
- questions: three to six specific questions the host should ask in the session to scope the work.
- alternative_ideas: other ways MioDio could help that the chat did not recommend, each one short.
- ai_read: two to four sentences on what kind of customer this is (hands-on or hands-off, budget comfort, urgency, how sure they are) and which AI Fibers or Custom Software would fit them best.

Rules:
- Facts only from the chat. If something is unknown, leave it out rather than guess.
- Never state a price or estimate for AI Fibers or Custom Software (the team quotes them). Only amounts the visitor typed, or listed catalog prices, may appear.
- Plain words, no jargon, no emojis.
$prompt$);

-- ---------------------------------------------------------------------
-- 4. Server-only functions for the chat and the brief
-- ---------------------------------------------------------------------

-- Saves one chat turn, as the server, for the visitor who owns the chat.
-- p_changes is a JSON object; every part is optional:
--   entries       list of {role: "user"|"assistant", text, at} to add to the
--                 transcript (the transcript keeps its newest 400 entries)
--   answers       object merged into the saved answers (scripted chat)
--   budget        {low_cents, high_cents|null}: the budget comfort range
--   mode          'ai' or 'scripted'
--   conversation  the ai_conversations id carrying this chat
-- Refuses (insufficient_privilege) when the chat is not that visitor's, so a
-- guessed chat id gets nowhere. Returns nothing.
create function public.intake_chat_save(p_session uuid, p_user uuid, p_changes jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_owner   uuid;
  v_mode    text;
  v_low     bigint;
  v_high    bigint;
  v_entries jsonb := coalesce(p_changes -> 'entries', '[]'::jsonb);
begin
  if jsonb_typeof(p_changes) is distinct from 'object' or jsonb_typeof(v_entries) <> 'array' then
    raise exception 'Bad chat changes' using errcode = 'invalid_parameter_value';
  end if;
  -- Each entry: a known role and a short text.
  if exists (select 1 from jsonb_array_elements(v_entries) e
              where e ->> 'role' is null or e ->> 'role' not in ('user', 'assistant')
                 or length(coalesce(e ->> 'text', '')) not between 1 and 4000) then
    raise exception 'Bad transcript entry' using errcode = 'invalid_parameter_value';
  end if;

  select user_id, chat_mode into v_owner, v_mode from public.intake_sessions where id = p_session for update;
  if not found or p_user is null or v_owner is distinct from p_user then
    raise exception 'Not this visitor''s chat' using errcode = 'insufficient_privilege';
  end if;

  if p_changes ? 'budget' then
    v_low := (p_changes -> 'budget' ->> 'low_cents')::bigint;
    v_high := (p_changes -> 'budget' ->> 'high_cents')::bigint;
    if v_low is null or v_low < 0 or (v_high is not null and v_high <= v_low) then
      raise exception 'Bad budget range' using errcode = 'invalid_parameter_value';
    end if;
  end if;

  update public.intake_sessions s
     set transcript = (
           -- Old entries plus the new ones, keeping the newest 400.
           select coalesce(jsonb_agg(e order by n), '[]'::jsonb)
             from (select e, n from jsonb_array_elements(s.transcript || v_entries) with ordinality as t(e, n)
                    order by n desc limit 400) last),
         answers = case when jsonb_typeof(p_changes -> 'answers') = 'object'
                        then s.answers || (p_changes -> 'answers') else s.answers end,
         -- "[low,high)" in cents, the shape the team screens read. An open
         -- top end means "over this amount".
         budget_range = case when p_changes ? 'budget' then int8range(v_low, v_high, '[)') else s.budget_range end,
         chat_mode = coalesce(p_changes ->> 'mode', s.chat_mode),
         ai_conversation_id = coalesce((p_changes ->> 'conversation')::uuid, s.ai_conversation_id),
         last_activity_at = now()
   where s.id = p_session;

  -- intake_sessions has no audit trigger (see 20261208000500): log the one
  -- milestone the team cares about, the switch to the scripted chat.
  if p_changes ->> 'mode' = 'scripted' and v_mode = 'ai' then
    perform private.write_audit('intake_sessions.scripted', null, 'intake_sessions', p_session::text,
      'The AI paused, so the site chat switched to its scripted version', '{}'::jsonb);
  end if;
end;
$$;

-- Saves the chat's recommendations on the chat's Live plan (one plan per
-- chat; made the first time). Lists are [{offer, reason}], as before.
-- The visitor's earlier picks are kept only while still on the plan.
-- Returns the plan id (the site uses it for "Email me my plan").
create function public.intake_chat_save_plan(p_session uuid, p_recommendations jsonb, p_alternatives jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_session public.intake_sessions;
  v_plan    uuid;
begin
  if jsonb_typeof(p_recommendations) <> 'array' or jsonb_typeof(p_alternatives) <> 'array'
     or jsonb_array_length(p_recommendations) > 10 or jsonb_array_length(p_alternatives) > 10
     or exists (select 1 from jsonb_array_elements(p_recommendations || p_alternatives) r
                 where jsonb_typeof(r -> 'offer') <> 'string'
                    or not exists (select 1 from public.offers o where o.key = r ->> 'offer' and o.active)) then
    raise exception 'Recommendations must name active offers' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_session from public.intake_sessions where id = p_session;
  if not found then
    raise exception 'No such chat' using errcode = 'no_data_found';
  end if;

  insert into public.live_plans (user_id, org_id, intake_session_id, recommendations, alternatives)
  values (v_session.user_id, v_session.org_id, p_session, p_recommendations, p_alternatives)
  on conflict (intake_session_id) do update
     set recommendations = excluded.recommendations,
         alternatives = excluded.alternatives,
         picks = (select coalesce(jsonb_agg(p), '[]'::jsonb)
                    from jsonb_array_elements_text(public.live_plans.picks) p
                   where exists (select 1 from jsonb_array_elements(excluded.recommendations || excluded.alternatives) r
                                  where r ->> 'offer' = p)),
         updated_at = now()
  returning id into v_plan;
  return v_plan;
end;
$$;

-- Adds the next version of a lead's brief (version 1, 2, 3...). Briefs are
-- never edited: a newer answer means a new row. Returns the new version.
create function public.intake_brief_save(
  p_org uuid, p_session uuid, p_brief jsonb, p_model text, p_prompt_version text
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_version integer;
begin
  -- One writer at a time per lead, so two briefs cannot take the same number.
  perform pg_advisory_xact_lock(hashtextextended('intake_brief_save:' || p_org::text, 0));
  select coalesce(max(version), 0) + 1 into v_version from public.lead_briefs where org_id = p_org;
  -- The audit trigger on lead_briefs records the new row (brief text hidden).
  insert into public.lead_briefs (org_id, intake_session_id, version, brief, model, prompt_version)
  values (p_org, p_session, v_version, p_brief, p_model, p_prompt_version);
  return v_version;
end;
$$;

-- Who hears that a lead's brief is ready (flow 1, step 8): the host of the
-- lead's confirmed Clarity Session; until a session is confirmed, and when
-- there is no booking, the owner of the lead's deal. Null when nobody fits
-- or the lead has no brief yet.
create function public.intake_brief_recipient(p_org uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select case when not exists (select 1 from public.lead_briefs b where b.org_id = p_org) then null
    else coalesce(
      (select bk.host_id from public.bookings bk
        where bk.org_id = p_org and bk.status = 'confirmed' and bk.host_id is not null
          and bk.booking_type in ('clarity_remote', 'clarity_onsite')
        order by bk.starts_at desc limit 1),
      (select d.owner_id from public.deals d where d.id = private.capture_deal_for(p_org)))
  end
$$;

-- ---------------------------------------------------------------------
-- 5. Saving a new version of an instruction (superadmins)
--    Needs llm.manage (superadmins, after two-factor), never while viewing
--    as a client. Only the two Intake Chat instructions are editable here.
--    The audit trigger on ai_prompts records the new version (the words
--    themselves are hidden in the log; the versions stay in ai_prompts).
--    Returns the new version number.
-- ---------------------------------------------------------------------
create function public.intake_prompt_save(p_key text, p_body text) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_version integer;
begin
  if (select private.viewing_org()) is not null or not (select private.is_aal2())
     or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to edit AI instructions' using errcode = 'insufficient_privilege';
  end if;
  -- Every versioned AI instruction a superadmin may edit on Team > AI > Instructions:
  -- the site chat's two, the AI Assistant's and the new-work interview's two.
  if p_key is null or p_key not in ('intake_chat.fit_rules', 'intake_chat.brief', 'assistant.instructions',
                                    'new_work.interview', 'new_work.quote_draft') then
    raise exception 'Unknown instruction' using errcode = 'invalid_parameter_value';
  end if;
  if p_body is null or length(btrim(p_body)) not between 1 and 100000 then
    raise exception 'The instruction cannot be empty' using errcode = 'invalid_parameter_value';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('intake_prompt_save:' || p_key, 0));
  select coalesce(max(version), 0) + 1 into v_version from public.ai_prompts where key = p_key;
  insert into public.ai_prompts (key, version, body, created_by)
  values (p_key, v_version, btrim(p_body), (select auth.uid()));
  return v_version;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Who may call the functions
-- ---------------------------------------------------------------------
revoke all on function public.intake_chat_save(uuid, uuid, jsonb),
  public.intake_chat_save_plan(uuid, jsonb, jsonb),
  public.intake_brief_save(uuid, uuid, jsonb, text, text),
  public.intake_brief_recipient(uuid),
  public.intake_prompt_save(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.intake_chat_save(uuid, uuid, jsonb),
  public.intake_chat_save_plan(uuid, jsonb, jsonb),
  public.intake_brief_save(uuid, uuid, jsonb, text, text),
  public.intake_brief_recipient(uuid)
  to service_role;
grant execute on function public.intake_prompt_save(text, text) to authenticated;
