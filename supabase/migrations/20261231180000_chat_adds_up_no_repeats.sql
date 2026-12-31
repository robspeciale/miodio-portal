-- Two changes to the website chat's instructions (Rob, 2026-12-31), after a
-- test on the live portal:
--   1. It never said what the missed calls add up to. It may now multiply the
--      two numbers the visitor gave ("up to $4,500 a week"), always with "up
--      to". The price guard (src/lib/ai/price-guard.ts) checks the sum.
--   2. It asked about scheduling and invoices twice. A topic it already asked
--      about is now used up.
--
-- As in 20261231040000, it copies the newest version, changes only these
-- sentences and saves that as a new version. So anything the team changed in
-- Team > AI > Prompts stays. A sentence the team rewrote is left alone, and
-- nothing is saved when none of them is found.
insert into public.ai_prompts (key, version, body, created_by)
select key, version + 1, changed, null
  from (
    select key, version, body,
      replace(replace(replace(replace(replace(body,
        $a$put their own numbers side by side ("four cleans a week, at $180 each") and move on$a$,
        $b$add it up for them out loud ("four cleans a week at $180 each, that's up to $720 a week") and move on$b$),
        $a$Keep the numbers true: a missed call is not always a lost job, so say "ten calls a week ring out, and a typical job is $450", not that all ten were jobs. Never state a dollar amount you worked out yourself, never guess a number for them,$a$,
        $b$Keep the numbers true: multiply only the two numbers they gave (how many, and what one is worth), keep their own time period, and always write "up to" right before the total, because a missed call is not always a lost job ("ten calls a week at about $450 a job, so up to $4,500 a week"). If they gave only one of the two, there is no total. Never work out any other dollar amount, never guess a number for them,$b$),
        $a$Say your guess and let them correct it.$a$,
        $b$Say your guess and let them correct it. Look back at your own questions too: once you have asked about a topic (such as scheduling or invoices), it is used up, even if their answer was short or was about something else. Ask about something new.$b$),
        $a$Name two or three likely spots for their kind of business that they have not mentioned$a$,
        $b$Name two or three likely spots for their kind of business that neither of you has brought up yet$b$),
        $a$You may repeat an amount the visitor typed, such as their budget.$a$,
        $b$You may repeat an amount the visitor typed, such as their budget, and the "up to" total of what their problem costs them.$b$) as changed
      from public.ai_prompts
     where key = 'intake_chat.fit_rules'
     order by version desc
     limit 1) newest
 where changed <> body;
