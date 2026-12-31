-- The free plan review is a 30-minute call (Rob, 2026-12-30). The calendar already
-- books 30 minutes; this makes the chat's instructions say the same.
--
-- It copies the newest version of the instructions, changes only the call length and
-- saves that as a new version. So anything the team changed in Team > AI > Prompts
-- stays, and the older versions stay in the history. Nothing is saved when the newest
-- version does not mention 20 minutes.
insert into public.ai_prompts (key, version, body, created_by)
select key, version + 1, regexp_replace(body, '\m20([ -])minute', '30\1minute', 'g'), null
  from (select key, version, body
          from public.ai_prompts
         where key = 'intake_chat.fit_rules'
         order by version desc
         limit 1) newest
 where body ~ '\m20[ -]minute';
