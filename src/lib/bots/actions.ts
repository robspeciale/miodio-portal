"use server";
// Server actions for MCC bots: the standard list (Team settings) and the bots
// on one quote. Same pattern as src/lib/agreements/team-actions.ts:
//   1. Check the form (ids must be ids, words must fit).
//   2. Write with the person's own session, so the database decides who may
//      (settings.manage for the standard list, quotes.draft for a quote's
//      bots) and keeps the rules: MCC Starter at most 5 bots, bots locked once
//      the quote is approved, the Deliverables text rebuilt from the bots.
//   3. Go back to the page with a short message key (?ok= / ?error=).
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/agreements/queries";
import { ERROR_KEYS, OK_KEYS, errorFor, type ErrorKey, type OkKey } from "@/lib/agreements/notices";
import { can } from "@/lib/auth/permissions";
import { runAiJob } from "@/lib/ai/run";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanNotes, readNotes, type NotesResult } from "./notes-file";
import { chatNotes } from "./chat-notes";
import { BOT_PROMPT_KEY, emptyDraftNotice, proposeBotsFromNotes } from "./propose";
import { STARTER_MAX, mccPlan } from "./rules";

const SETTINGS = "/team/settings";
const quotePath = (id: string) => `/team/quotes/${id}`;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
// A bot's name and what it does must fit the database's limits.
const fits = (name: string, description: string) =>
  name.length >= 1 && name.length <= 120 && description.length >= 1 && description.length <= 1000;

// Goes back to a page with a message (only known keys). redirect() ends the action.
function back(path: string, notice: { ok?: OkKey; error?: ErrorKey } = {}, hash = ""): never {
  const query = new URLSearchParams();
  if (notice.ok && OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  redirect(`${path}${query.size ? `?${query}` : ""}${hash}`);
}

// ---------------------------------------------------------------------------
// Standard bots (Team settings)
// ---------------------------------------------------------------------------

// Add a standard bot at the end of the list. Form: name, description.
export async function addStandardBot(form: FormData) {
  const name = text(form, "name");
  const description = text(form, "description");
  if (!fits(name, description)) back(SETTINGS, { error: "invalid" });
  const { supabase } = await getAuth();
  const { data: last } = await supabase.from("standard_bots").select("position").order("position", { ascending: false }).limit(1).maybeSingle();
  const { error } = await supabase.from("standard_bots").insert({ name, description, position: (last?.position ?? 0) + 1 });
  back(SETTINGS, error ? { error: errorFor(error) } : { ok: "standardBotAdded" }, "#bots");
}

// Change a standard bot's words, or turn it off/on. Form: bot, name, description, active.
// Quotes that already have it keep their own copy, so nothing issued changes.
export async function saveStandardBot(form: FormData) {
  const id = text(form, "bot");
  const name = text(form, "name");
  const description = text(form, "description");
  if (!isUuid(id) || !fits(name, description)) back(SETTINGS, { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("standard_bots")
    .update({ name, description, active: form.get("active") === "on" }).eq("id", id).select("id");
  // No row back means the database refused quietly (no right to change it).
  back(SETTINGS, error ? { error: errorFor(error) } : data?.length ? { ok: "standardBotSaved" } : { error: "notAllowed" }, "#bots");
}

// Delete a standard bot. Quotes keep their copy of it.
export async function deleteStandardBot(form: FormData) {
  const id = text(form, "bot");
  if (!isUuid(id)) back(SETTINGS, { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("standard_bots").delete().eq("id", id).select("id");
  back(SETTINGS, error ? { error: errorFor(error) } : data?.length ? { ok: "standardBotRemoved" } : { error: "notAllowed" }, "#bots");
}

// ---------------------------------------------------------------------------
// Bots on a quote
// ---------------------------------------------------------------------------

// The quote's company and the next free position (bots are added at the end).
async function quoteAndNext(quoteId: string) {
  const { supabase } = await getAuth();
  const { data: quote } = await supabase.from("quotes").select("org_id").eq("id", quoteId).maybeSingle();
  if (!quote) back("/team/quotes", { error: "notAllowed" });
  const { data: last } = await supabase.from("quote_bots").select("position").eq("quote_id", quoteId)
    .order("position", { ascending: false }).limit(1).maybeSingle();
  return { supabase, orgId: quote.org_id as string, next: (last?.position ?? 0) + 1 };
}

// Tick standard bots onto a quote. Form: quote, standard (one per ticked box).
// Each is copied (name and words), so later edits to the list don't change it.
export async function addStandardBotsToQuote(form: FormData) {
  const quoteId = text(form, "quote");
  const ids = form.getAll("standard").map(String).filter(isUuid);
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  if (ids.length === 0) back(quotePath(quoteId), { error: "invalid" }, "#bots");
  const { supabase, orgId, next } = await quoteAndNext(quoteId);
  const { data: picked } = await supabase.from("standard_bots").select("id, name, description, position").in("id", ids).order("position");
  if (!picked?.length) back(quotePath(quoteId), { error: "invalid" }, "#bots");
  // One insert for all of them: the database refuses the whole set if it would
  // take an MCC Starter past 5 bots, so nothing is half added.
  const { error } = await supabase.from("quote_bots").insert(picked.map((b, i) => ({
    org_id: orgId, quote_id: quoteId, standard_bot_id: b.id, name: b.name, description: b.description,
    source: "standard", position: next + i,
  })));
  back(quotePath(quoteId), error ? { error: errorFor(error) } : { ok: "botsAdded" }, "#bots");
}

// Add a custom bot the team typed. Form: quote, name, description.
export async function addCustomBot(form: FormData) {
  const quoteId = text(form, "quote");
  const name = text(form, "name");
  const description = text(form, "description");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  if (!fits(name, description)) back(quotePath(quoteId), { error: "invalid" }, "#bots");
  const { supabase, orgId, next } = await quoteAndNext(quoteId);
  const { error } = await supabase.from("quote_bots").insert({
    org_id: orgId, quote_id: quoteId, name, description, source: "custom", position: next,
  });
  back(quotePath(quoteId), error ? { error: errorFor(error) } : { ok: "botsAdded" }, "#bots");
}

// Change one bot on a quote. Form: quote, bot, and one of:
//   do=save    name, description (new words; a suggested bot stays suggested)
//   do=approve a person approves a suggested bot
//   do=remove  take it off the quote
//   do=up / do=down  move it one place
export async function changeQuoteBot(form: FormData) {
  const quoteId = text(form, "quote");
  const botId = text(form, "bot");
  const what = text(form, "do");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  if (!isUuid(botId)) back(quotePath(quoteId), { error: "invalid" }, "#bots");
  const { supabase } = await getAuth();
  const mine = supabase.from("quote_bots");
  let result: { error: { code?: string; message?: string } | null; data?: unknown[] | null };
  let ok: OkKey = "botSaved";

  if (what === "save") {
    const name = text(form, "name");
    const description = text(form, "description");
    if (!fits(name, description)) back(quotePath(quoteId), { error: "invalid" }, "#bots");
    result = await mine.update({ name, description }).eq("id", botId).eq("quote_id", quoteId).select("id");
  } else if (what === "approve") {
    result = await mine.update({ approved: true }).eq("id", botId).eq("quote_id", quoteId).select("id");
    ok = "botApproved";
  } else if (what === "remove") {
    result = await mine.delete().eq("id", botId).eq("quote_id", quoteId).select("id");
    ok = "botRemoved";
  } else if (what === "up" || what === "down") {
    // Swap places with the neighbour above or below.
    const { data: all } = await supabase.from("quote_bots").select("id, position").eq("quote_id", quoteId)
      .order("position").order("created_at");
    const list = all ?? [];
    const i = list.findIndex((b) => b.id === botId);
    const j = what === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= list.length) back(quotePath(quoteId), {}, "#bots");
    // Positions are renumbered 1..n first, so two bots never share one.
    const order = list.map((b) => b.id);
    [order[i], order[j]] = [order[j], order[i]];
    result = { error: null, data: [1] };
    for (const [n, id] of order.entries()) {
      const { error } = await supabase.from("quote_bots").update({ position: n + 1 }).eq("id", id);
      if (error) { result = { error }; break; }
    }
    ok = "botMoved";
  } else {
    back(quotePath(quoteId), { error: "invalid" }, "#bots");
  }
  back(quotePath(quoteId), result.error ? { error: errorFor(result.error) } : result.data?.length ? { ok } : { error: "notAllowed" }, "#bots");
}

// ---------------------------------------------------------------------------
// Bots from Strategy Session notes (part 2)
// ---------------------------------------------------------------------------

// Upload (or paste) the notes from a Strategy Session; the AI proposes the
// bots and fills the empty purpose, scope and timeline (src/lib/bots/propose.ts).
// Form: quote, notes (a .txt, .md or .docx file) and/or pasted (text).
// Every bot lands as "suggested": a person approves or removes each one.
// The notes are not kept.
export async function draftBotsFromNotes(form: FormData) {
  const quoteId = text(form, "quote");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  function here(notice: { ok?: OkKey; error?: ErrorKey }): never { return back(quotePath(quoteId), notice, "#bots"); }

  // The notes: the file if one was picked, else the pasted text.
  const file = form.get("notes");
  let notes: NotesResult;
  if (file instanceof File && file.size > 0) notes = readNotes(file.name, new Uint8Array(await file.arrayBuffer()));
  else notes = cleanNotes(String(form.get("pasted") ?? ""));
  if (!notes.ok) here({ error: notesError(notes.reason) });
  await draftBots(quoteId, notes.text, "notes");
}

// Part 3 (Rob 2026-12-21): the same, from the client's own website chat.
// The newest chat of the quote's client is read with the person's own
// session, so only the team on that lead can use it (row-level security).
export async function draftBotsFromChat(form: FormData) {
  const quoteId = text(form, "quote");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  function here(notice: { ok?: OkKey; error?: ErrorKey }): never { return back(quotePath(quoteId), notice, "#bots"); }
  const { supabase } = await getAuth();
  const { data: quote } = await supabase.from("quotes").select("org_id").eq("id", quoteId).maybeSingle();
  if (!quote) back("/team/quotes", { error: "notAllowed" });
  const { data: chat } = await supabase.from("intake_sessions").select("transcript, answers")
    .eq("org_id", quote.org_id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!chat) here({ error: "noChat" });
  const notes = chatNotes(chat.transcript, chat.answers);
  if (!notes.ok) here({ error: "noChat" });
  await draftBots(quoteId, notes.text, "chat");
}

const notesError = (reason: "unsupported" | "tooBig" | "empty" | "unreadable"): ErrorKey =>
  reason === "unsupported" ? "notesUnsupported" : reason === "tooBig" ? "notesTooBig" : reason === "empty" ? "notesEmpty" : "notesUnreadable";

// Shared by both: checks the quote, asks the AI, saves the suggested bots.
async function draftBots(quoteId: string, notesText: string, source: "notes" | "chat") {
  function here(notice: { ok?: OkKey; error?: ErrorKey }): never { return back(quotePath(quoteId), notice, "#bots"); }
  // 1. The quote as it stands (the person's own session: the database decides what they reach).
  const { supabase } = await getAuth();
  const { data: quote } = await supabase.from("quotes")
    .select("id, org_id, status, purpose, scope, timeline, quote_items(offers(key))").eq("id", quoteId).maybeSingle();
  if (!quote) back("/team/quotes", { error: "notAllowed" });
  if (!(await can("quotes.draft", quote.org_id))) here({ error: "notAllowed" });
  if (quote.status !== "draft" && quote.status !== "ai_draft") here({ error: "locked" });
  const items = (quote.quote_items ?? []) as unknown as { offers: { key: string } | null }[];
  const plan = mccPlan(items.map((i) => i.offers?.key));
  if (!plan) here({ error: "notMcc" });
  const [{ data: standard }, { data: existing }, { data: last }] = await Promise.all([
    supabase.from("standard_bots").select("id, name, description").eq("active", true).order("position"),
    supabase.from("quote_bots").select("name, standard_bot_id").eq("quote_id", quoteId),
    supabase.from("quote_bots").select("position").eq("quote_id", quoteId).order("position", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (plan === "starter" && (existing?.length ?? 0) >= STARTER_MAX) here({ error: "tooManyBots" });

  // 2. Ask the AI (through runAiJob: model choice, monthly cap and cost log).
  const admin = createAdminClient();
  const result = await proposeBotsFromNotes({
    orgId: quote.org_id, plan, notes: notesText, source, standard: standard ?? [], existing: existing ?? [],
    current: { purpose: quote.purpose, scope: quote.scope, timeline: quote.timeline },
  }, {
    runAi: (input) => runAiJob(input),
    loadInstructions: async () => {
      const { data } = await admin.from("ai_prompts").select("body").eq("key", BOT_PROMPT_KEY)
        .order("version", { ascending: false }).limit(1).maybeSingle();
      return (data?.body as string | undefined) ?? null;
    },
  });
  if ("paused" in result) here({ error: "aiPaused" });
  // Nothing to save. Every bot the AI found was already on the proposal
  // (skipped): say "nothing new". The AI found no bots at all: say so.
  // Nothing to save: "nothing new" when the proposal already has its bots,
  // otherwise "found no bots" (see emptyDraftNotice).
  const empty = emptyDraftNotice(result, existing?.length ?? 0);
  if (empty === "noNewBots") here({ ok: "noNewBots" });
  if (empty === "noBotsFound") here({ error: "noBotsFound" });

  // 3. Save: the bots as suggested (one insert, so a refusal adds none), then the empty fields.
  if (result.bots.length) {
    const start = (last?.position ?? 0) + 1;
    const { error } = await supabase.from("quote_bots").insert(result.bots.map((b, i) => ({
      org_id: quote.org_id, quote_id: quoteId, standard_bot_id: b.standard_bot_id, name: b.name, description: b.description,
      source: "suggested", position: start + i,
    })));
    if (error) here({ error: errorFor(error) });
  }
  if (Object.keys(result.fill).length) {
    const { error } = await supabase.from("quotes").update(result.fill).eq("id", quoteId);
    if (error) here({ error: errorFor(error) });
  }
  // Say plainly when every bot the AI found was already on the proposal
  // (bots on the quote are never changed or replaced, only new ones added).
  if (result.bots.length === 0) here({ ok: "noNewBots" });
  here({ ok: source === "chat" ? "botsSuggestedChat" : "botsSuggested" });
}
