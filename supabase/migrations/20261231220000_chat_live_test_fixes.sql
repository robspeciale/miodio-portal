-- Three weak spots seen in the live chat test of 2026-12-31 (Rob asked for that
-- test, and these follow the rules he gave the same day):
--   * once visitors say "that's all of it", the chat stops asking for more
--     problems;
--   * someone who already uses AI is always asked whether they want to keep it
--     or try something new, before the recommendation;
--   * the chat never claims that a service (such as MioDio Command Center)
--     needs no connection to the visitor's own accounts. It does not know that.
--
-- As in 20261231200000, it copies the newest version, changes only these
-- sentences and saves that as a new version. So anything the team changed in
-- Team > AI > Instructions stays, and a sentence the team rewrote is left
-- alone. None of the new sentences contains the old one it replaces, so
-- running it on text that already has them changes nothing.
insert into public.ai_prompts (key, version, body, created_by)
select key, version + 1, changed, null
  from (
    select key, version, body,
      replace(replace(replace(replace(replace(replace(body,
        $a$Then, in a later reply, ask whether they want to keep it or would be open to something new, and tell them in that same reply that MioDio$a$,
        $b$Then, in your next reply, ask whether they want to keep it or would be open to something new, and wait for the answer before you recommend anything. Asking whether their work comes along is not an answer to that: answer them, and ask it in the same reply. (Someone in a hurry, or who asks you outright what you would recommend, gets the recommendation first and this question after it.) In the reply that asks, also tell them that MioDio$b$),
        $a$When a new problem comes up, ask about it only if the answer could change what you recommend.$a$,
        $b$Ask about a new problem only if the answer could change what you recommend. The moment they say that is all of it, in any words and at any point in the chat, believe them: from then on never ask for, or suggest, another problem, not even as the second half of a question about something else. Ask only what still decides the service.$b$),
        $a$Skip this check when they have already told you that is everything.$a$,
        $b$Skip this check once they have told you that is everything.$b$),
        $a$("Does that sound like your kind of help, or is something else bugging you?" is the idea, not a line to copy).$a$,
        $b$("Does that sound like your kind of help, or did I miss something?" is the idea, not a line to copy). When they already told you that was everything, ask only whether it sounds right to them.$b$),
        $a$If they do not want all that, MioDio Command Center is the best option, so recommend it and say why.$a$,
        $b$If they do not want all that, MioDio Command Center is the best option, so recommend it. The reason to give is that its AI is already built in, so there is none to choose, and that they just talk to it. The reason is never about their accounts.$b$),
        $a$- MioDio works with the tools the client already has where it can. The team confirms the exact connection.$a$,
        $b$- MioDio works with the tools the client already has where it can, and the team confirms the exact connection. You do not know which of their accounts (email, texting, calendar and so on) a service has to be connected to, MioDio Command Center included. So never say or hint that one needs no connection, leaves their accounts alone, or needs less connecting than another. When they ask or worry about it, say the team goes over exactly what would be connected before anything is set up.$b$) as changed
      from public.ai_prompts
     where key = 'intake_chat.fit_rules'
     order by version desc
     limit 1) newest
 where changed <> body;
