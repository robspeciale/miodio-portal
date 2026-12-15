-- MioDio Command Center bots, part 2: the AI writes a proposal's bots from
-- Strategy Session notes (src/lib/bots/propose.ts).
--
-- 1. The team's editable instructions for it (ai_prompts "mcc.bot_proposal",
--    Team > AI > Instructions). The portal adds the fixed part after them:
--    the plan's bot limit, the standard bot list and the answer format.
-- 2. intake_prompt_save accepts the new key. It also accepts
--    "translation.instructions", which is listed on the same page
--    (migration 20261213106000) but could not be saved until now.
--
-- No new table: the notes are read once and not kept, and the bots the AI
-- proposes are quote_bots rows with source "suggested" (migration
-- 20261215100000), which a person approves one by one.

insert into public.ai_prompts (key, version, body) values
('mcc.bot_proposal', 1, $prompt$
You write the bot list for a MioDio Command Center (MCC) proposal. MioDio is a small team that sets up custom AI agent bots for small businesses, with their instructions, skills and routines already installed, so the client can run them from day one.

You are given the notes Rob or the team wrote during a Strategy Session with the client. Read them and propose the bots this client needs.

HOW TO CHOOSE THE BOTS
- Start from what the client said slows them down, the jobs they want help with and the tools they use.
- Prefer a standard bot whenever one fits the need. Only add a new bot for work no standard bot covers.
- Group related jobs into one bot by area of work (for example sales follow-up, inbox and scheduling, bookkeeping prep, content). One bot can do many small jobs in the same area.
- Name each new bot with a few plain words. Describe it in one sentence a business owner understands, naming the main jobs it does.
- If the notes name bots Rob already proposed, use them, matched to the standard list where they fit.

WHAT ELSE TO WRITE
- Purpose: one or two sentences on why the client wants this, in their terms.
- Scope: a short paragraph on what MioDio will set up for them.
- Timeline: the main steps, one per line. Use dates only if the notes give them.

NEVER
- Never state a price, a dollar amount, a discount or payment terms.
- Never promise results or invent facts that are not in the notes.
$prompt$);

create or replace function public.intake_prompt_save(p_key text, p_body text) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_version integer;
begin
  if (select private.viewing_org()) is not null or not (select private.is_aal2())
     or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to edit AI instructions' using errcode = 'insufficient_privilege';
  end if;
  -- Every versioned AI instruction a superadmin may edit on Team > AI > Instructions.
  if p_key is null or p_key not in ('intake_chat.fit_rules', 'intake_chat.brief', 'assistant.instructions',
                                    'new_work.interview', 'new_work.quote_draft', 'translation.instructions',
                                    'mcc.bot_proposal') then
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
