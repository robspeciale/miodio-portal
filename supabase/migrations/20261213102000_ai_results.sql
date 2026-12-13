-- =====================================================================
-- Stage 3: AI results by model, split tests and practice runs
-- (Build spec flow 11 steps 9 to 11, tables ai_conversations,
-- ai_experiments and ai_practice_sets; plan "AI costs and results").
--
-- What this file sets up, in plain words:
--   1. public.ai_experiments   a split test: one job, model A, model B, the
--                              share of NEW conversations sent to B, the
--                              outcome it is judged on, running or ended,
--                              and the winner a superadmin picked. Nothing
--                              switches by itself: only "End the test"
--                              (public.ai_experiment_end) changes the job's
--                              model, and only to the winner a person chose.
--   2. Three columns on ai_conversations:
--        experiment_id, arm     which split test (and which side, a or b)
--                               placed this conversation. Set once, when
--                               the conversation starts (src/lib/ai/picking.ts),
--                               so every later reply keeps the same model.
--        draft_fingerprint      for a quote draft: a fingerprint of the
--                               AI's draft as it was saved, so "sent as
--                               written" and "sent after edits" can be told
--                               apart when the quote is sent.
--   3. public.ai_practice_sets saved pretend visitors for practice runs: a
--                              name, the job, and the messages they send.
--   4. Outcome hooks: small triggers that write a conversation's outcome
--      when something happens elsewhere (flow 11 step 9):
--        intake_sessions  status finished / left_early -> the chat's outcome
--        bookings         a Clarity Session held -> session_booked,
--                         confirmed (paid) -> session_paid
--        threads          closed with no handoff -> the assistant "answered"
--        new_work_requests interview sent to the team -> "sent"
--        quotes           an AI draft sent as written -> "sent", sent after
--                         edits -> "sent_after_edits", withdrawn -> "discarded"
--      (The assistant's "handed_off" is already written by
--      src/lib/assistant/answer.ts.) Practice conversations never get an
--      outcome: they belong to no chat, thread, request or quote.
--   5. public.ai_results: the results screen's numbers, summed by the
--      database, with the CALLER's rights (row-level security applies).
--
-- Practice runs: ai_conversations.is_practice and ai_usage.is_practice
-- already exist (20261212102000). A practice run counts toward the monthly
-- cap like any call; the results screen leaves it out of every result.
--
-- Tests: tests/db/ai-results.test.ts. Numbering: this worker's range is
-- 20261213102000 to 20261213102999.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Split tests
-- ---------------------------------------------------------------------

-- The outcome a test is judged on depends on the job:
--   intake_chat         session_booked (booked or paid) or session_paid
--   assistant           answered (the thread closed with no handoff)
--   new_work_interview  sent (the client sent the request to the team)
--   quote_draft         sent (the AI's draft went out as written)
-- Background jobs and session briefs have no outcome, so no split test.
create table public.ai_experiments (
  id              uuid primary key default gen_random_uuid(),
  job             text not null check (job in ('intake_chat', 'assistant', 'new_work_interview', 'quote_draft')),
  model_a_id      uuid not null references public.llm_models (id) on delete restrict,
  model_b_id      uuid not null references public.llm_models (id) on delete restrict,
  -- Percent of NEW conversations placed on model B (the rest go to A).
  share_b_percent integer not null default 50 check (share_b_percent between 1 and 99),
  outcome         text not null,
  status          text not null default 'running' check (status in ('running', 'ended')),
  started_at      timestamptz not null default now(),
  started_by      uuid default auth.uid() references auth.users (id) on delete set null,
  ended_at        timestamptz,
  ended_by        uuid references auth.users (id) on delete set null,
  -- The model a superadmin picked when ending the test. Null = ended with
  -- no winner (the job's model stays as it was).
  winner_model_id uuid references public.llm_models (id) on delete restrict,
  check (model_a_id <> model_b_id),
  check ((job = 'intake_chat' and outcome in ('session_booked', 'session_paid'))
      or (job = 'assistant' and outcome = 'answered')
      or (job in ('new_work_interview', 'quote_draft') and outcome = 'sent')),
  -- An ended test has an end time; a running one has neither end nor winner.
  check ((status = 'running') = (ended_at is null)),
  check (status = 'ended' or winner_model_id is null),
  check (winner_model_id is null or winner_model_id in (model_a_id, model_b_id))
);
-- At most one running test per job: a conversation can only be split one way.
create unique index ai_experiments_one_running on public.ai_experiments (job) where status = 'running';
create index ai_experiments_started_idx on public.ai_experiments (started_at desc);

-- ---------------------------------------------------------------------
-- 2. New columns on conversations
-- ---------------------------------------------------------------------
alter table public.ai_conversations
  add column experiment_id     uuid references public.ai_experiments (id) on delete set null,
  add column arm               text check (arm in ('a', 'b')),
  add column draft_fingerprint text check (draft_fingerprint ~ '^[0-9a-f]{32}$');
create index ai_conversations_experiment_idx on public.ai_conversations (experiment_id, arm);
create index ai_conversations_created_idx on public.ai_conversations (created_at desc);

-- ---------------------------------------------------------------------
-- 3. Practice sets (saved pretend visitors)
-- ---------------------------------------------------------------------

-- messages: the pretend visitor's messages, in order, as a JSON list of
-- strings (1 to 10 of them). Practice runs exist for the jobs that hold a
-- conversation with a person.
create table public.ai_practice_sets (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 120),
  job        text not null check (job in ('intake_chat', 'assistant', 'new_work_interview')),
  messages   jsonb not null check (jsonb_typeof(messages) = 'array'
                                   and jsonb_array_length(messages) between 1 and 10),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger ai_practice_sets_touch before update on public.ai_practice_sets
  for each row execute function private.touch_updated_at();

-- Every message must be text of 1 to 2,000 characters. (A check constraint
-- cannot look inside a list, so a trigger does it.)
create function private.ai_practice_set_check() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if exists (select 1 from jsonb_array_elements(new.messages) m
              where jsonb_typeof(m) <> 'string' or length(btrim(m #>> '{}')) not between 1 and 2000) then
    raise exception 'Each practice message must be 1 to 2000 characters of text' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger ai_practice_sets_check before insert or update on public.ai_practice_sets
  for each row execute function private.ai_practice_set_check();

-- ---------------------------------------------------------------------
-- 4. Ending a split test
-- ---------------------------------------------------------------------

-- A superadmin ends a running test and, optionally, picks the winner, which
-- becomes the job's model in llm_assignments. Both changes happen together
-- or not at all. Runs with the CALLER's rights, so row-level security
-- (llm.manage, two-factor, not while viewing as a client) decides, and the
-- audit log names the person. p_winner: model A, model B, or null.
create function public.ai_experiment_end(p_experiment uuid, p_winner uuid default null) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_job text;
begin
  if (select private.viewing_org()) is not null or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage split tests' using errcode = 'insufficient_privilege';
  end if;
  update public.ai_experiments
     set status = 'ended', ended_at = now(), ended_by = (select auth.uid()), winner_model_id = p_winner
   where id = p_experiment and status = 'running'
  returning job into v_job;
  if v_job is null then
    raise exception 'No running split test with that id' using errcode = 'no_data_found';
  end if;
  if p_winner is not null then
    update public.llm_assignments set model_id = p_winner where job = v_job;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Outcome hooks (flow 11 step 9). Each runs as the owner, because the
--    person whose action set it off (a visitor, a client, a team member)
--    has no write rights on ai_conversations.
-- ---------------------------------------------------------------------

-- The site chat's outcomes go one way only: left early < finished <
-- session booked < session paid. A later event never lowers an outcome.
create function private.ai_intake_rank(p_outcome text) returns integer
language sql immutable set search_path = ''
as $$
  select case p_outcome when 'left_early' then 1 when 'finished' then 2
                        when 'session_booked' then 3 when 'session_paid' then 4 else 0 end
$$;

-- Raises the outcome of the Intake Chat conversations of these chats.
create function private.ai_intake_outcome(p_sessions uuid[], p_outcome text) returns void
language sql security definer set search_path = ''
as $$
  update public.ai_conversations c
     set outcome = p_outcome
   where c.job = 'intake_chat' and not c.is_practice
     and c.intake_session_id = any (p_sessions)
     and private.ai_intake_rank(c.outcome) < private.ai_intake_rank(p_outcome)
$$;

-- a) The chat itself finished (the visitor gave an email for their plan)
--    or was marked left early.
create function private.ai_outcome_from_intake() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status in ('finished', 'left_early') and new.status is distinct from old.status then
    perform private.ai_intake_outcome(array[new.id], new.status);
  end if;
  return null;
end;
$$;
create trigger ai_outcome after update of status on public.intake_sessions
  for each row execute function private.ai_outcome_from_intake();

-- b) A Clarity Session was booked (held while it waits for payment) or
--    confirmed (a Clarity Session is confirmed once it is paid). The
--    credit goes to the chat the booking came from, or else to the
--    company's chats that started before the booking. A booking often
--    learns its company later (when the lead confirms an email), so the
--    trigger also runs when org_id or intake_session_id is filled in.
create function private.ai_outcome_from_booking() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_outcome text;
begin
  if new.booking_type not in ('clarity_remote', 'clarity_onsite') then
    return null;
  end if;
  v_outcome := case new.status when 'held' then 'session_booked' when 'confirmed' then 'session_paid' end;
  if v_outcome is null then
    return null;   -- released or cancelled: the outcome already reached stays
  end if;
  perform private.ai_intake_outcome(array(
    select s.id from public.intake_sessions s
     where s.id = new.intake_session_id
        or (new.org_id is not null and s.org_id = new.org_id and s.created_at <= new.created_at)), v_outcome);
  return null;
end;
$$;
create trigger ai_outcome after insert or update of status, org_id, intake_session_id on public.bookings
  for each row execute function private.ai_outcome_from_booking();

-- c) A client thread was closed and the assistant never handed it over:
--    the assistant answered it. (A handoff already set "handed_off".)
create function private.ai_outcome_from_thread() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'closed' and old.status <> 'closed' then
    update public.ai_conversations
       set outcome = 'answered'
     where job = 'assistant' and thread_id = new.id and outcome is null and not is_practice;
  end if;
  return null;
end;
$$;
create trigger ai_outcome after update of status on public.threads
  for each row execute function private.ai_outcome_from_thread();

-- d) The client sent a new-work request to the team after the AI
--    interview: the interview's outcome is "sent".
create function private.ai_outcome_from_new_work() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'submitted' and old.status = 'interviewing' then
    update public.ai_conversations
       set outcome = 'sent'
     where job = 'new_work_interview' and outcome is null and not is_practice
       and (id = new.ai_conversation_id or new_work_request_id = new.id);
  end if;
  return null;
end;
$$;
create trigger ai_outcome after update of status on public.new_work_requests
  for each row execute function private.ai_outcome_from_new_work();

-- e) Quote drafts. The fingerprint covers the words a person would edit:
--    the title, the scope, and each line's offer, description and quantity.
--    Prices are left out on purpose: a person must price every quoted line
--    (AI Fibers, custom software) anyway, so pricing is not an edit.
create function private.quote_fingerprint(p_quote uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select md5(coalesce(q.title, '') || E'\x1f' || coalesce(q.scope, '') || E'\x1f' || coalesce((
           select string_agg(i.offer_id::text || E'\x1e' || coalesce(i.description, '') || E'\x1e' || i.quantity,
                             E'\x1d' order by i.position, i.id)
             from public.quote_items i where i.quote_id = q.id), ''))
    from public.quotes q where q.id = p_quote
$$;

-- When a quote draft's conversation is linked to its quote (the moment the
-- AI's draft is saved, public.new_work_quote_draft), remember its
-- fingerprint. Runs before the update, so it is saved in the same step.
create function private.ai_draft_fingerprint() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.job = 'quote_draft' and new.quote_id is not null and new.quote_id is distinct from old.quote_id then
    new.draft_fingerprint := private.quote_fingerprint(new.quote_id);
  end if;
  return new;
end;
$$;
create trigger ai_draft_fingerprint before update of quote_id on public.ai_conversations
  for each row execute function private.ai_draft_fingerprint();

-- Sent: as written, or after edits. Withdrawn before it was sent: discarded.
create function private.ai_outcome_from_quote() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_now text;
begin
  if new.status = 'sent' and old.status <> 'sent' then
    v_now := private.quote_fingerprint(new.id);
    update public.ai_conversations
       set outcome = case when draft_fingerprint = v_now then 'sent' else 'sent_after_edits' end
     where job = 'quote_draft' and quote_id = new.id and outcome is null;
  elsif new.status = 'void' and old.status in ('ai_draft', 'draft', 'approved') then
    update public.ai_conversations
       set outcome = 'discarded'
     where job = 'quote_draft' and quote_id = new.id and outcome is null;
  end if;
  return null;
end;
$$;
create trigger ai_outcome after update of status on public.quotes
  for each row execute function private.ai_outcome_from_quote();

-- ---------------------------------------------------------------------
-- 6. The results screen's numbers
-- ---------------------------------------------------------------------

-- Conversations started in [p_from, p_to), optionally of one split test,
-- grouped by job, model, practice or not, split test and side, and outcome:
-- how many, what they cost, and the average time to the first reply (over
-- the calls the model itself answered, not its backup). timed = how many of
-- the conversations have a time, so averages can be combined fairly.
-- Runs with the CALLER's rights: only llm.manage and ops.view see rows.
create function public.ai_results(p_from timestamptz, p_to timestamptz, p_experiment uuid default null)
returns table (job text, model_id uuid, is_practice boolean, experiment_id uuid, arm text, outcome text,
               conversations bigint, cost_micro_usd bigint, timed bigint, first_reply_ms integer)
language sql stable security invoker set search_path = ''
as $$
  with c as (
    select c.id, c.job, c.model_id, c.is_practice, c.experiment_id, c.arm, c.outcome, c.cost_micro_usd
      from public.ai_conversations c
     where c.created_at >= p_from and c.created_at < p_to
       and (p_experiment is null or c.experiment_id = p_experiment)
  ), speed as (
    select u.conversation_id, avg(u.first_reply_ms) as ms
      from public.ai_usage u join c on c.id = u.conversation_id
     where not u.is_backup and u.first_reply_ms is not null
     group by u.conversation_id
  )
  select c.job, c.model_id, c.is_practice, c.experiment_id, c.arm, c.outcome,
         count(*), coalesce(sum(c.cost_micro_usd), 0)::bigint, count(s.ms), round(avg(s.ms))::integer
    from c left join speed s on s.conversation_id = c.id
   group by c.job, c.model_id, c.is_practice, c.experiment_id, c.arm, c.outcome
$$;

-- ---------------------------------------------------------------------
-- 7. Who may call the functions
-- ---------------------------------------------------------------------
revoke all on function public.ai_experiment_end(uuid, uuid), public.ai_results(timestamptz, timestamptz, uuid)
  from public, anon;
grant execute on function public.ai_experiment_end(uuid, uuid), public.ai_results(timestamptz, timestamptz, uuid)
  to authenticated;
-- The server reads results too (the same rows it may read anyway).
grant execute on function public.ai_results(timestamptz, timestamptz, uuid) to service_role;

revoke all on function private.ai_intake_rank(text), private.ai_intake_outcome(uuid[], text),
  private.ai_outcome_from_intake(), private.ai_outcome_from_booking(), private.ai_outcome_from_thread(),
  private.ai_outcome_from_new_work(), private.quote_fingerprint(uuid), private.ai_draft_fingerprint(),
  private.ai_outcome_from_quote(), private.ai_practice_set_check()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. Rights on the new tables. Nothing relies on defaults.
-- ---------------------------------------------------------------------
revoke all on public.ai_experiments, public.ai_practice_sets from public, anon, authenticated, service_role;

-- The team reads both; llm.manage writes (the policies below narrow it).
grant select on public.ai_experiments, public.ai_practice_sets to authenticated;
-- Starting a test: the person picks these; the rest has fixed starting
-- values. Ending goes through public.ai_experiment_end, which needs these
-- update rights (it runs with the caller's rights).
grant insert (job, model_a_id, model_b_id, share_b_percent, outcome) on public.ai_experiments to authenticated;
grant update (status, ended_at, ended_by, winner_model_id) on public.ai_experiments to authenticated;
grant insert (name, job, messages), update (name, job, messages), delete on public.ai_practice_sets to authenticated;

-- The server picks models (it reads the running test) and runs practice
-- sets.
grant select on public.ai_experiments, public.ai_practice_sets to service_role;

alter table public.ai_experiments   enable row level security;
alter table public.ai_practice_sets enable row level security;

create policy "ai_experiments: team reads" on public.ai_experiments for select to authenticated
  using ((select private.is_staff()));
create policy "ai_experiments: start" on public.ai_experiments for insert to authenticated
  with check ((select private.has_permission('llm.manage', null)));
create policy "ai_experiments: end" on public.ai_experiments for update to authenticated
  using ((select private.has_permission('llm.manage', null)))
  with check ((select private.has_permission('llm.manage', null)));

create policy "ai_practice_sets: team reads" on public.ai_practice_sets for select to authenticated
  using ((select private.is_staff()));
create policy "ai_practice_sets: add" on public.ai_practice_sets for insert to authenticated
  with check ((select private.has_permission('llm.manage', null)));
create policy "ai_practice_sets: change" on public.ai_practice_sets for update to authenticated
  using ((select private.has_permission('llm.manage', null)))
  with check ((select private.has_permission('llm.manage', null)));
create policy "ai_practice_sets: remove" on public.ai_practice_sets for delete to authenticated
  using ((select private.has_permission('llm.manage', null)));

-- The two safety locks on every new table:
--   * staff see and change nothing until the session has passed two-factor;
--   * every insert, update or delete is refused while viewing as a client.
do $$
declare
  t text;
begin
  foreach t in array array['ai_experiments', 'ai_practice_sets'] loop
    execute format($f$
      create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all to authenticated
        using (not (select private.is_staff()) or (select private.is_aal2()))
        with check (not (select private.is_staff()) or (select private.is_aal2()));
      create policy "%1$s: read-only while viewing as (insert)" on public.%1$I as restrictive for insert
        to authenticated with check ((select private.viewing_org()) is null);
      create policy "%1$s: read-only while viewing as (update)" on public.%1$I as restrictive for update
        to authenticated using ((select private.viewing_org()) is null);
      create policy "%1$s: read-only while viewing as (delete)" on public.%1$I as restrictive for delete
        to authenticated using ((select private.viewing_org()) is null);
    $f$, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 9. Audit: starting and ending a split test changes which model answers
--    people, and practice sets are AI settings too, so both are recorded.
--    A practice set's messages are free text (they may quote a real
--    visitor), so they are hidden in the audit log.
-- ---------------------------------------------------------------------
create trigger audit after insert or update or delete on public.ai_experiments
  for each row execute function private.audit_row_change();
create trigger audit after insert or update or delete on public.ai_practice_sets
  for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('ai_practice_sets', 'messages');
