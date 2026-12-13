"use server";
// Server actions for the pipeline board (/team/pipeline) and its column
// settings (/team/pipeline/stages).
//
// Same pattern as src/lib/team/actions.ts:
//   1. Read and check the form (ids must be ids, text within its limits).
//   2. Ask the database whether the person holds the permission (crm.manage
//      for the board, settings.manage for the columns). The database checks
//      AGAIN when the row is written (row-level security and triggers), so
//      this early check only gives a clearer message.
//   3. Write through the person's own session, never the secret key, so the
//      audit log records THEIR name. Every move of a card is recorded twice
//      by the database itself: the audit trigger on deals and a stage_change
//      entry on the deal's timeline (with the won / lost reason).
//   4. Go back to the page with a short message key (?ok=... or ?error=...),
//      keeping the board's filters. The words live in messages/en.json under
//      pipeline.notices. The way back is always built here, never taken from
//      the form.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getStages } from "@/lib/team/queries";
import { boardPath, checkMove, isUuid, parseFilters, stageKeyFrom, type BoardFilters, type BoardStage } from "./logic";
import type { PipelineError, PipelineOk } from "./notices";

const STAGES_PATH = "/team/pipeline/stages";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// The board's filters, carried through the form so the page comes back as it was.
const filtersOf = (form: FormData): BoardFilters => parseFilters((name) => form.get(name) as string | null);

// Back to the board (with its filters) or the settings page, with a message.
// redirect() ends the action here.
function backToBoard(filters: BoardFilters, notice: { ok?: PipelineOk; error?: PipelineError }): never {
  redirect(boardPath(filters, notice));
}
function backToStages(notice: { ok?: PipelineOk; error?: PipelineError }): never {
  const query = new URLSearchParams(notice);
  redirect(`${STAGES_PATH}?${query}`);
}

// A database refusal as a message key. Postgres codes: 42501 not allowed,
// 23514 a rule on the data (such as "a reason is needed"), 23503 a column
// still holding deals, 23505 a duplicate, 22xxx a value of the wrong shape.
function errorFor(error: { code?: string } | null): PipelineError {
  switch (error?.code) {
    case "42501": return "notAllowed";
    case "23514": return "rule";
    case "23503": return "stageInUse";
    case "23505": case "22P02": case "22023": case "22001": return "invalid";
  }
  return "generic";
}

// ---------------------------------------------------------------------------
// The board (crm.manage)
// ---------------------------------------------------------------------------

// Move a card to another column. Form: deal, stage, reason (needed for a won
// or lost column), and the board's filters (owner, source).
// Used by the "Move to" form on each card (keyboard and no-JavaScript path)
// and by drag-and-drop (the board builds the same form in the browser).
export async function moveDeal(form: FormData) {
  const filters = filtersOf(form);
  const dealId = text(form, "deal");
  const stageId = text(form, "stage");
  if (!isUuid(dealId) || !isUuid(stageId)) backToBoard(filters, { error: "invalid" });
  if (!(await can("crm.manage"))) backToBoard(filters, { error: "notAllowed" });

  const { supabase } = await getAuth();
  // The current column, read through the person's session: a deal they may
  // not see reads as missing, which we report as "not allowed".
  const { data: current } = await supabase.from("deals").select("stage_id").eq("id", dealId).maybeSingle();
  if (!current) backToBoard(filters, { error: "notAllowed" });
  const target = ((await getStages()) as BoardStage[]).find((s) => s.id === stageId);
  const check = checkMove(target, (current as { stage_id: string }).stage_id, text(form, "reason"));
  if (!check.ok) {
    // Dropped back on its own column: nothing to do, no message needed.
    if (check.error === "sameStage") backToBoard(filters, {});
    backToBoard(filters, { error: check.error });
  }

  // One update: the database's trigger sets the time in the column and the
  // closed date, refuses won / lost without a reason, and logs the move.
  const { data, error } = await supabase.from("deals")
    .update({ stage_id: stageId, close_reason: check.reason }).eq("id", dealId).select("id");
  if (error) backToBoard(filters, { error: errorFor(error) });
  if (!data || data.length === 0) backToBoard(filters, { error: "notAllowed" });
  backToBoard(filters, { ok: target!.outcome === "won" ? "won" : target!.outcome === "lost" ? "lost" : "moved" });
}

// Give a card an owner. Form: deal, new_owner (a team member's id, or
// "none"), and the board's filters ("owner" there is the filter, hence the
// different name). Admins may give a deal to anyone or to nobody;
// a manager may only take it themselves (the database's deals_guard enforces
// this, and the board only offers managers a "Take it" button).
export async function assignDealOwner(form: FormData) {
  const filters = filtersOf(form);
  const dealId = text(form, "deal");
  const owner = text(form, "new_owner");
  if (!isUuid(dealId) || (owner !== "none" && !isUuid(owner))) backToBoard(filters, { error: "invalid" });
  if (!(await can("crm.manage"))) backToBoard(filters, { error: "notAllowed" });

  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("deals")
    .update({ owner_id: owner === "none" ? null : owner }).eq("id", dealId).select("id");
  if (error) backToBoard(filters, { error: errorFor(error) });
  if (!data || data.length === 0) backToBoard(filters, { error: "notAllowed" });
  backToBoard(filters, { ok: "ownerSet" });
}

// ---------------------------------------------------------------------------
// The columns (settings.manage)
// ---------------------------------------------------------------------------

const OUTCOMES = ["open", "won", "lost"] as const;
type Outcome = (typeof OUTCOMES)[number];
const outcomeOf = (value: string): Outcome | null => (OUTCOMES as readonly string[]).includes(value) ? value as Outcome : null;

// Add a column at the end. Form: name, outcome. Its key is made from the
// name and never changes afterwards (server code may refer to it).
export async function addStage(form: FormData) {
  const name = text(form, "name");
  const outcome = outcomeOf(text(form, "outcome") || "open");
  if (!name || name.length > 60 || !outcome) backToStages({ error: "invalid" });
  if (!(await can("settings.manage"))) backToStages({ error: "notAllowed" });

  const { supabase } = await getAuth();
  const stages = (await getStages()) as BoardStage[];
  const position = Math.max(0, ...stages.map((s) => s.position)) + 1;
  const key = stageKeyFrom(name, stages.map((s) => s.key));
  const { error } = await supabase.from("pipeline_stages").insert({ key, name, position, outcome });
  if (error) backToStages({ error: errorFor(error) });
  backToStages({ ok: "stageAdded" });
}

// Rename a column or change whether it is open, won or lost.
// Form: stage, name, outcome.
export async function saveStage(form: FormData) {
  const stageId = text(form, "stage");
  const name = text(form, "name");
  const outcome = outcomeOf(text(form, "outcome"));
  if (!isUuid(stageId) || !name || name.length > 60 || !outcome) backToStages({ error: "invalid" });
  if (!(await can("settings.manage"))) backToStages({ error: "notAllowed" });

  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("pipeline_stages").update({ name, outcome }).eq("id", stageId).select("id");
  if (error) backToStages({ error: errorFor(error) });
  if (!data || data.length === 0) backToStages({ error: "notAllowed" });
  backToStages({ ok: "stageSaved" });
}

// Move a column one place left or right. Form: stage, direction.
// public.move_pipeline_stage swaps two positions in one transaction.
export async function moveStage(form: FormData) {
  const stageId = text(form, "stage");
  const direction = text(form, "direction");
  if (!isUuid(stageId) || (direction !== "left" && direction !== "right")) backToStages({ error: "invalid" });
  if (!(await can("settings.manage"))) backToStages({ error: "notAllowed" });

  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("move_pipeline_stage", { p_stage: stageId, p_direction: direction });
  if (error) backToStages({ error: errorFor(error) });
  backToStages({ ok: "stageMoved" });
}

// Delete an empty column. Form: stage. The database refuses a column that
// still holds deals (23503) and the two columns the portal relies on (23514).
export async function deleteStage(form: FormData) {
  const stageId = text(form, "stage");
  if (!isUuid(stageId)) backToStages({ error: "invalid" });
  if (!(await can("settings.manage"))) backToStages({ error: "notAllowed" });

  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("pipeline_stages").delete().eq("id", stageId).select("id");
  if (error) backToStages({ error: error.code === "23514" ? "stageProtected" : errorFor(error) });
  if (!data || data.length === 0) backToStages({ error: "notAllowed" });
  backToStages({ ok: "stageDeleted" });
}
