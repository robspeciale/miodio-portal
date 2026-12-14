-- Rob (2026-12-14): the "Clarity Session" is now called the "Strategy
-- Session" everywhere. Only the words people read change here. Internal
-- keys stay the same so nothing that points at them breaks:
-- offer keys clarity_remote / clarity_onsite, booking types, the credit
-- and invoice kind 'clarity_session' and the clarity_credit_days setting.

-- 1. The offer catalog: names and descriptions.
update public.offers
   set name = replace(name, 'Clarity Session', 'Strategy Session'),
       description = replace(description, 'Clarity Session', 'Strategy Session')
 where name like '%Clarity Session%' or description like '%Clarity Session%';

-- 2. Permission descriptions shown on the team's roles screen.
update public.permissions
   set description = replace(description, 'Clarity Session', 'Strategy Session')
 where description like '%Clarity Session%';

-- 3. The description of the billing setting.
update public.settings
   set description = replace(description, 'Clarity Session', 'Strategy Session')
 where description like '%Clarity Session%';

-- 4. The note the deal's owner sees for a held session (same body as
--    before, new name).
create or replace function private.capture_held_note(p_starts timestamptz) returns text
language sql stable set search_path = ''
as $$
  select 'Strategy Session requested for '
      || to_char(p_starts at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC and held. '
      || 'Send the payment link by hand, then confirm or decline the booking in the leads list.'
$$;

-- 5. AI instructions (site chat, brief, translation and the rest): each
--    save is a new version and old rows are never edited, so add a new
--    version of every instruction whose newest text still says
--    "Clarity Session". created_by stays empty: a migration made it.
insert into public.ai_prompts (key, version, body, created_by)
select p.key, p.version + 1, replace(p.body, 'Clarity Session', 'Strategy Session'), null
  from public.ai_prompts p
 where p.version = (select max(v.version) from public.ai_prompts v where v.key = p.key)
   and p.body like '%Clarity Session%';
