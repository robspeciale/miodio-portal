-- MCC bots, part 3 (Rob 2026-12-21: "Automatic, but have the Button option
-- as a backup"). When a client's website chat recommends MioDio Command
-- Center, the portal drafts the proposal by itself: an AI draft quote with
-- the MCC plan as its one line and the AI's bots, every one "suggested"
-- (unapproved) until a person on the team approves it.
--
-- The AI never sets a price: the line is a listed offer, so the quote line
-- trigger copies the catalog price, and the bots carry no money at all.
-- A person still reviews, approves and sends every quote, as before.

-- One automatic draft per chat: the chat it came from. Kept when the chat
-- is removed later (set null), so the quote itself stays.
alter table public.quotes
  add column intake_session_id uuid unique references public.intake_sessions (id) on delete set null;

-- Called by the server (service role) after a chat that belongs to a lead
-- company is saved (src/lib/bots/chat-quote.ts). p_offer is mcc_starter or
-- mcc_full; p_fill holds purpose, scope and timeline (any may be empty);
-- p_bots is [{name, description, standard_bot_id}] in reading order.
-- Returns the new quote's id, or null when this chat already has its draft
-- (so a second run never makes a second quote).
create function public.mcc_chat_quote_draft(p_session uuid, p_offer text, p_fill jsonb, p_bots jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_org   uuid;
  v_offer public.offers;
  v_quote uuid;
begin
  -- The chat must belong to a company (a lead account) by now.
  select org_id into v_org from public.intake_sessions where id = p_session for update;
  if v_org is null then
    raise exception 'This chat has no company yet' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.quotes where intake_session_id = p_session) then
    return null;
  end if;
  select * into v_offer from public.offers where key = p_offer and active;
  if not found or p_offer not in ('mcc_starter', 'mcc_full') then
    raise exception 'Not an MCC plan' using errcode = 'invalid_parameter_value';
  end if;
  if jsonb_typeof(coalesce(p_bots, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_bots, '[]'::jsonb)) > 100
     or jsonb_typeof(coalesce(p_fill, '{}'::jsonb)) <> 'object'
     or exists (select 1 from jsonb_array_elements(coalesce(p_bots, '[]'::jsonb)) b
                 where length(btrim(coalesce(b ->> 'name', ''))) not between 1 and 120
                    or length(btrim(coalesce(b ->> 'description', ''))) not between 1 and 1000
                    or b ? 'unit_price_cents') then
    raise exception 'Bad bot list' using errcode = 'invalid_parameter_value';
  end if;

  -- Only server steps may create an AI draft (the quote rules check this).
  perform set_config('app.agreements_server', 'on', true);
  insert into public.quotes (org_id, status, source, title, purpose, scope, timeline, deposit_percent,
                             created_by, intake_session_id)
  values (v_org, 'ai_draft', 'ai', v_offer.name,
          nullif(btrim(left(coalesce(p_fill ->> 'purpose', ''), 2000)), ''),
          nullif(btrim(left(coalesce(p_fill ->> 'scope', ''), 20000)), ''),
          nullif(btrim(left(coalesce(p_fill ->> 'timeline', ''), 20000)), ''),
          coalesce(v_offer.deposit_percent, 50), null, p_session)
  returning id into v_quote;
  -- The plan line first: it tells the bot rules whether this is Starter (at most 5).
  insert into public.quote_items (org_id, quote_id, offer_id, quantity, position)
  values (v_org, v_quote, v_offer.id, 1, 0);
  -- The bots, every one suggested (the bot guard also forces approved = false).
  -- A standard bot id that no longer exists is dropped to a plain suggestion.
  insert into public.quote_bots (org_id, quote_id, standard_bot_id, name, description, source, approved, position)
  select v_org, v_quote, s.id, btrim(b.v ->> 'name'), btrim(b.v ->> 'description'), 'suggested', false, b.n::integer
    from jsonb_array_elements(coalesce(p_bots, '[]'::jsonb)) with ordinality as b(v, n)
    left join public.standard_bots s on s.id::text = b.v ->> 'standard_bot_id';
  perform set_config('app.agreements_server', 'off', true);
  return v_quote;
end;
$$;
revoke all on function public.mcc_chat_quote_draft(uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.mcc_chat_quote_draft(uuid, text, jsonb, jsonb) to service_role;
