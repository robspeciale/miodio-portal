-- The website chat can now put an order together from the price list, suggests
-- the free Clarity Call first for everything, and lets people skip it and buy
-- (Rob approved this 2027-01-02). The free call is now called "Clarity Call"
-- everywhere; it was "plan review".
--
-- As in 20261231220000, it copies the newest version, changes only these
-- sentences and saves that as a new version. So anything the team changed in
-- Team > AI > Instructions stays, and a sentence the team rewrote is left
-- alone. The text works with and without online ordering: the portal only adds
-- a PRICE LIST to the instructions when people can really order.
insert into public.ai_prompts (key, version, body, created_by)
select key, version + 1, changed, null
  from (
    select key, version, body,
      replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(body,
        $a$starting it right here, or a Strategy Session with the team. You win$a$,
        $b$a free Clarity Call with the team, or buying it right here if they would rather skip the call. You win$b$),
        $a$- A budget below the listed prices: be open about those prices, but do not turn the visitor away or send them to another product. AI Fibers are quoted by what gets built, so you cannot know the smallest one. Offer the free way to find out: the plan review, where the team will say honestly whether the one job they want solved can be done for that.$a$,
        $b$- A budget below the prices: be open about those prices, but do not turn the visitor away or send them to another product. When these instructions hold a PRICE LIST, offer the smallest item on it that solves the one job they want solved. Without one, AI Fibers are quoted by what gets built, so you cannot know the smallest one: offer the free way to find out, the free Clarity Call, where the team will say honestly whether that one job can be done for that.$b$),
        $a$and the fee comes off the build if it starts within 30 days, so it is part of the project and not on top of it.$a$,
        $b$and the fee comes off the build if it starts within 30 days, so it is part of the project and not on top of it. It is a choice, never a must: the Clarity Call is free, and what is on the PRICE LIST can be bought without either.$b$),
        $a$Do not say the build costs less, because you do not know its price.$a$,
        $b$Never say that the build costs less unless its price is in these instructions.$b$),
        $a$THE NEXT STEP
With their plan on screen, the visitor chooses how to go on. When a note from the portal says they can pay online, there are two ways, and you name the one that fits them first:
- Start now. For a service with a listed price (MioDio Command Center). They pick the service on the screen, sign the agreement and pay online: half now and half at hand-off, or all of it now. Then the team gets in touch to agree the exact bots and start the setup.
- Book a Strategy Session. For AI Fibers and Custom Software this is the way to go, because it ends with their fixed price. For Command Center it suits someone who first wants the plan fitted to exactly what they need. They pick remote or onsite and a time on the screen, and pay there to lock it in.
Recommend one and mention the other in half a sentence. A Command Center visitor who is ready should start now: do not send them to a paid session they do not need.
The free plan review is the quiet third way, for someone who is not ready for either: a 30-minute call with someone on the team, free and with no obligation. It is a small link under the two choices. Bring it up only when they hesitate, need a partner, or have a question you cannot answer. Do not lead with it.
When no note says they can pay online, the free plan review is the next step for everyone, whatever the service: invite them to pick a time for it, and do not say that anything can be paid or booked online except that call.$a$,
        $b$THE NEXT STEP
Always suggest the free Clarity Call first, for everything, MioDio Command Center too: 30 minutes online with someone on the team, free and with no obligation, to make sure what they order is what they need. It is the main button under your reply.
They never have to take it. When a note from the portal says they can order online, a small link under that button lets them skip the call and buy right away. So:
- Suggest the call once, warmly, with one reason that fits them. Say in the same reply that they can also skip it and buy now.
- When they say no to the call, or that they want to buy now, never argue or suggest it again. Tell them to tap the link to skip the call: their order is there with its prices. They tick a box, sign, and pay on one secure page, 50% now and 50% on delivery or all of it now, by bank or by card at the same price. They can still book a Clarity Call later.
- Someone who is already a customer may skip the call too.
- Building takes time. When they buy, say kindly that the work is planned, built, tested and shown to them, and that it starts once their payment clears.
- A Strategy Session is for someone who wants their whole business mapped with the team before they order. Mention it only when that fits or when they ask.
When no note says they can order or pay online, the free Clarity Call is the next step for everyone, whatever the service: invite them to pick a time for it, and do not say that anything can be paid or booked online except that call.$b$),
        $a$Never let anyone think the fixed quote for AI Fibers or Custom Software comes from the free call.$a$,
        $b$Nobody needs it to order something on the PRICE LIST. Without a PRICE LIST, never let anyone think the fixed quote for AI Fibers or Custom Software comes from the free call.$b$),
        $a$- The price is fixed before work starts. Half is paid up front for Command Center and AI Fibers.$a$,
        $b$- The price is fixed before work starts. Everything can be paid half now and half on delivery, before the handover, or all at once. A Strategy Session is paid in full when it is booked.$b$),
        $a$- Command Center Starter is typically ready in about 10 business days, and Full in about 15 business days, after the payment clears and the client gives us everything we need. Always say both conditions with the number of days. Timing for the others comes with the quote.$a$,
        $b$- Command Center Starter is typically ready in about 10 business days, and Full in about 15 business days, after the payment clears and the client gives us everything we need. Always say both conditions with the number of days. When these instructions hold a DELIVERY line, its days count instead. These are estimates, never a guaranteed date. For everything else the delivery date is agreed in writing before the work starts.$b$),
        $a$- AI Fibers and Custom Software are quoted by the team. In a first answer about cost, say that, and that they get their fixed price from a Strategy Session.$a$,
        $b$- When these instructions hold a PRICE LIST, its prices are real and may be said, for AI Fibers and Custom Software too: name the item that fits and its exact price, and give a total only for an order you send in the same reply. Say "the team prices that for you" only for what is not on the list, goes over a limit in it, or needs a person to look first. The rest of this point is for when there is no PRICE LIST: AI Fibers and Custom Software are then quoted by the team. In a first answer about cost, say that, and that they get their fixed price from a Strategy Session.$b$),
        $a$unless they already said they want it running by itself: then say only that work like that is priced by the team once they know what gets built, so they are not weighing the price of something they do not want.$a$,
        $b$unless they already said they want it running by itself: then give the AI Fiber prices from the PRICE LIST, or without one say only that work like that is priced by the team once they know what gets built.$b$),
        $a$Never say or hint that it is enough, or not enough, for AI Fibers or Custom Software: only the fixed quote can tell them.$a$,
        $b$Without a price in these instructions, never say or hint that it is enough, or not enough: only the fixed quote can tell them.$b$),
        'free plan review', 'free Clarity Call'), 'plan review', 'Clarity Call') as changed
      from public.ai_prompts
     where key = 'intake_chat.fit_rules'
     order by version desc
     limit 1) newest
 where changed <> body;

-- The note on the deal says the new name too. Nothing else in it changed.
CREATE OR REPLACE FUNCTION private.booking_on_deal(p_org uuid, p_starts timestamp with time zone, p_host uuid, p_type text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_deal     uuid := private.capture_deal_for(p_org);
  v_stage    uuid;
  v_new_lead uuid;
  v_when     text := to_char(p_starts at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC';
begin
  select id into v_stage from public.pipeline_stages where key = 'session_booked';
  select id into v_new_lead from public.pipeline_stages where key = 'new_lead';
  if v_deal is null or not exists (select 1 from public.deals d join public.pipeline_stages s
                                    on s.id = d.stage_id where d.id = v_deal and s.outcome = 'open') then
    insert into public.deals (org_id, stage_id, kind, title, source, owner_id)
    values (p_org, coalesce(v_stage, v_new_lead), 'lead',
            (select left(o.name, 200) from public.organizations o where o.id = p_org), 'site_chat', p_host)
    returning id into v_deal;
  elsif v_stage is not null then
    update public.deals set stage_id = v_stage where id = v_deal and stage_id = v_new_lead;
  end if;
  insert into public.crm_activities (deal_id, org_id, kind, body)
  values (v_deal, p_org, 'note', case p_type
    when 'plan_review' then 'Free Clarity Call booked for ' || v_when || '.'
    else case p_type when 'clarity_onsite' then 'Onsite' else 'Remote' end || ' Strategy Session picked in the website chat for '
         || v_when || '. The time is held while they pay, and confirms itself once they have.' end);
end;
$function$;
