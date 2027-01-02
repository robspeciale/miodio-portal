-- The website chat's AI says the same as the corrected website (answer A11 of
-- the legal review): when a build is ready, how many bots each size has, who
-- owns what, and that reminders go out only after the client turned them on.
--
-- As in 20261231220000, it copies the newest version of the instructions,
-- changes only these sentences and saves that as a new version. So anything the
-- team changed in Team > AI > Instructions stays, and a sentence the team
-- rewrote is left alone. Running it twice changes nothing.
insert into public.ai_prompts (key, version, body, created_by)
select key, version + 1, changed, null
  from (
    select key, version, body,
      replace(replace(replace(replace(replace(body,
        $a$- Command Center Starter is usually live in about a week. Timing for the others comes with the quote.$a$,
        $b$- Command Center Starter is typically ready in about 10 business days, and Full in about 15 business days, after the payment clears and the client gives us everything we need. Always say both conditions with the number of days. Timing for the others comes with the quote.$b$),
        $a$- The client owns everything MioDio builds for them.$a$,
        $b$- Once the client has paid in full, they own the custom work MioDio creates specifically for them. MioDio's general tools and materials are licensed to them as part of it. Never say they own everything.$b$),
        $a$(they own what is built, the price is fixed before work starts,$a$,
        $b$(they own the custom work made for them once it is paid in full, the price is fixed before work starts,$b$),
        $a$Starter is for a few core jobs (up to 5 bots) and can be upgraded to Full any time. Full is for AI across the whole business.$a$,
        $b$Starter is for a few core jobs: it includes up to 5 AI agent bots, and can be upgraded to Full any time. Full is for AI across the whole business: it includes as many bots as the business needs during setup. Each bot is listed by name in the Proposal before work starts, and any bot added after the client signs off on the build is a new order. Never call the number of bots unlimited.$b$),
        $a$AI Fibers can send routine messages, such as reminders, by themselves, using wording and rules the client approved first.$a$,
        $b$AI Fibers can send routine messages, such as reminders, by themselves, but only after the client turns them on and approves how they work.$b$) as changed
      from public.ai_prompts
     where key = 'intake_chat.fit_rules'
     order by version desc
     limit 1) newest
 where changed <> body;
