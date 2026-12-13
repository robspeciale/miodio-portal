-- =====================================================================
-- Pipeline board (stage 3)
--
-- The tables were built in stage 1 (20261208000500_leads_crm_capture.sql):
-- pipeline_stages (the columns), deals (the cards) and crm_activities (the
-- log on each deal). Their row-level security already says who sees what:
--   * admins and superadmins see every deal (crm.manage for every company);
--   * a manager sees the deals of companies assigned to them, plus the deals
--     they own ("managers see only their own leads");
--   * clients and leads never see a deal;
--   * the columns are read by the whole team and changed by settings.manage.
-- This file adds only what the board needs on top:
--   1. deals.stage_entered_at: when the card entered its current column, so
--      the board can say "4 days in this column".
--   2. deals.close_reason: why a deal was won or lost. Required when a team
--      member moves a deal into a won or lost column.
--   3. A trigger that keeps those two (and the existing closed_at) right
--      whenever a deal changes column, however it was moved.
--   4. The stage-change entry in the deal's log now carries the reason.
--   5. Safety rules for editing the columns: a column's key never changes,
--      and the two columns that server code moves deals into by key
--      (new_lead and session_booked) cannot be deleted or turned into a
--      won or lost column.
--   6. public.move_pipeline_stage: moves a column one place left or right
--      (two rows swap positions, which must happen in one transaction).
--
-- Every move is audited twice over: the audit trigger on deals records the
-- changed row (who, when, old and new column), and the stage_change entry in
-- crm_activities shows it on the lead's timeline.
-- Tests: tests/db/pipeline.test.ts.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1 and 2. The new columns on deals
-- ---------------------------------------------------------------------
alter table public.deals
  add column stage_entered_at timestamptz not null default now(),
  add column close_reason     text check (length(close_reason) <= 500);

-- Existing deals: they entered their column at their last recorded stage
-- change, or when they were created if they never moved.
update public.deals d
   set stage_entered_at = coalesce(
     (select max(a.created_at) from public.crm_activities a
       where a.deal_id = d.id and a.kind = 'stage_change'),
     d.created_at);

-- Before this file nothing set closed_at, so deals already sitting in a won
-- or lost column count as closed from the day they entered it (the board
-- hides closed deals after 90 days, counted from closed_at).
update public.deals d
   set closed_at = d.stage_entered_at
  from public.pipeline_stages s
 where s.id = d.stage_id and s.outcome <> 'open' and d.closed_at is null;

-- The reason is free text a person typed (it may name people or money), so
-- the audit log keeps only "changed", never the words themselves.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('deals', 'close_reason');

-- ---------------------------------------------------------------------
-- 3. Keeping the column bookkeeping right on every move
-- ---------------------------------------------------------------------
-- Runs before a deal is saved with a new column:
--   * stage_entered_at becomes now;
--   * into an open column: closed_at and close_reason are cleared (the deal
--     is open again);
--   * into a won or lost column: closed_at becomes now, and a team member
--     must give a reason. The server (no signed-in user, for example a
--     payment webhook) may close a deal without one.
create function private.deals_stage_bookkeeping() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_outcome text;
begin
  select outcome into v_outcome from public.pipeline_stages where id = new.stage_id;
  new.stage_entered_at := now();
  if v_outcome = 'open' then
    new.closed_at := null;
    new.close_reason := null;
  else
    new.closed_at := now();
    new.close_reason := nullif(btrim(new.close_reason), '');
    if new.close_reason is null and (select auth.uid()) is not null then
      raise exception 'A reason is needed to mark a deal won or lost' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
create trigger deals_stage_bookkeeping before update of stage_id on public.deals
  for each row when (old.stage_id is distinct from new.stage_id)
  execute function private.deals_stage_bookkeeping();

-- ---------------------------------------------------------------------
-- 4. The stage-change log entry now carries the won / lost reason
-- ---------------------------------------------------------------------
-- Same as stage 1, plus the body: the reason when the deal was closed
-- (null for a move between open columns, which crm_activities allows for
-- stage changes).
create or replace function private.deals_log_stage_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.crm_activities (deal_id, org_id, kind, body, from_stage_id, to_stage_id, author_id)
  values (new.id, new.org_id, 'stage_change', new.close_reason, old.stage_id, new.stage_id, (select auth.uid()));
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Safety rules for editing the columns
-- ---------------------------------------------------------------------
-- Server code finds two columns by their key: new_lead (where new leads
-- start) and session_booked (where a booked Clarity Session moves a deal).
-- They may be renamed and moved, but not deleted or made a won/lost column.
-- No column's key ever changes, so code that names a key keeps working.
create function private.pipeline_stages_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.key in ('new_lead', 'session_booked') then
      raise exception 'This column is used by the portal and cannot be deleted' using errcode = 'check_violation';
    end if;
    return old;
  end if;
  if new.key is distinct from old.key then
    raise exception 'A column''s key cannot change' using errcode = 'check_violation';
  end if;
  if old.key in ('new_lead', 'session_booked') and new.outcome <> 'open' then
    raise exception 'This column is used by the portal and must stay open' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger pipeline_stages_guard before update or delete on public.pipeline_stages
  for each row execute function private.pipeline_stages_guard();

-- ---------------------------------------------------------------------
-- 6. Moving a column left or right
-- ---------------------------------------------------------------------
-- p_direction: 'left' (earlier) or 'right' (later). Swaps the column with
-- its neighbour. Runs with the caller's own rights (security invoker), so
-- the pipeline_stages policies decide: only settings.manage can change
-- anything, and nothing changes while viewing as a client. The position
-- rule is checked at the end of the transaction, so the swap is allowed.
-- Returns true when the column moved, false when it was already at the end
-- (or the caller may not change columns, which RLS turns into "no rows").
create function public.move_pipeline_stage(p_stage uuid, p_direction text) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  v_me    public.pipeline_stages;
  v_other public.pipeline_stages;
begin
  if p_direction is null or p_direction not in ('left', 'right') then
    raise exception 'The direction must be left or right' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_me from public.pipeline_stages where id = p_stage;
  if not found then
    return false;
  end if;
  if p_direction = 'left' then
    select * into v_other from public.pipeline_stages where position < v_me.position order by position desc limit 1;
  else
    select * into v_other from public.pipeline_stages where position > v_me.position order by position limit 1;
  end if;
  if not found then
    return false;
  end if;
  update public.pipeline_stages set position = v_other.position where id = v_me.id;
  if not found then
    return false;    -- not allowed to change columns (RLS hid the row)
  end if;
  update public.pipeline_stages set position = v_me.position where id = v_other.id;
  return true;
end;
$$;

revoke all on function public.move_pipeline_stage(uuid, text) from public, anon;
grant execute on function public.move_pipeline_stage(uuid, text) to authenticated;

-- The board shows each column's cards newest-in-column first.
create index deals_stage_entered_idx on public.deals (stage_id, stage_entered_at desc);
