"use server";
// Server actions for split tests and practice runs (/team/ai/split-tests,
// /team/ai/practice). Superadmins only (llm.manage, after two-factor).
//
// How they work (the same pattern as src/lib/ai/actions.ts):
//   1. Read and check the form.
//   2. Write through the signed-in person's own session, so the database
//      checks llm.manage and writes THEIR name in the audit log.
//   3. Go back to the page with a short message key (?ok=... or ?error=...)
//      from the list in ./results-notices.ts.
// The practice run is different: it answers in place (useActionState) with
// the transcript, because a run's replies are not saved anywhere.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/approvals/queries";
import { isAiJob } from "./jobs";
import { isGoalFor } from "./results";
import { runAiJob } from "./run";
import { PRACTICE_MAX_MESSAGES, isPracticeJob, loadPracticeSetup, runPractice, type PracticeEntry, type PracticeResult } from "./practice";
import { RESULTS_ERROR_KEYS, RESULTS_OK_KEYS, type ResultsErrorKey, type ResultsOkKey } from "./results-notices";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

type Page = "split-tests" | "practice";
function back(page: Page, notice: { ok?: ResultsOkKey; error?: ResultsErrorKey }): never {
  const query = new URLSearchParams();
  if (notice.ok && RESULTS_OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && RESULTS_ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  redirect(`/team/ai/${page}${query.size ? `?${query}` : ""}`);
}

// A database refusal as a message key.
function errorFor(error: { code?: string } | null): ResultsErrorKey {
  if (error?.code === "42501") return "notAllowed";
  if (error?.code === "23505") return "alreadyRunning";   // one running test per job
  if (error?.code === "23514" || error?.code?.startsWith("22")) return "invalid";
  return "generic";
}

// ---------------------------------------------------------------------
// Split tests
// ---------------------------------------------------------------------

// Starts a split test. Form: job, modelA, modelB, share (percent to B),
// outcome. Only new conversations are placed; running ones keep their model.
export async function startExperimentAction(form: FormData): Promise<void> {
  const job = text(form, "job");
  const a = text(form, "modelA");
  const b = text(form, "modelB");
  const share = /^\d{1,2}$/.test(text(form, "share")) ? Number(text(form, "share")) : 0;
  const outcome = text(form, "outcome");
  if (!isAiJob(job) || !isUuid(a) || !isUuid(b) || a === b || share < 1 || share > 99 || !isGoalFor(job, outcome)) {
    back("split-tests", { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("ai_experiments")
    .insert({ job, model_a_id: a, model_b_id: b, share_b_percent: share, outcome }).select("id");
  if (error || !data?.length) back("split-tests", { error: error ? errorFor(error) : "notAllowed" });
  back("split-tests", { ok: "testStarted" });
}

// Ends a running test. Form: id, winner ("a", "b" or "none"). A winner
// becomes the job's model in Assignments; "none" changes no model.
export async function endExperimentAction(form: FormData): Promise<void> {
  const id = text(form, "id");
  const winner = text(form, "winner");
  if (!isUuid(id) || !["a", "b", "none"].includes(winner)) back("split-tests", { error: "invalid" });
  const { supabase } = await getAuth();
  // The winner's model id comes from the test itself, never from the form.
  const { data: test } = await supabase.from("ai_experiments").select("model_a_id, model_b_id")
    .eq("id", id).eq("status", "running").maybeSingle();
  if (!test) back("split-tests", { error: "notAllowed" });
  const winnerId = winner === "a" ? test.model_a_id : winner === "b" ? test.model_b_id : null;
  const { error } = await supabase.rpc("ai_experiment_end", { p_experiment: id, p_winner: winnerId });
  if (error) back("split-tests", { error: errorFor(error) });
  back("split-tests", { ok: winnerId ? "testEndedWinner" : "testEnded" });
}

// ---------------------------------------------------------------------
// Practice sets
// ---------------------------------------------------------------------

// One message per line in the form's text box; blank lines are dropped.
function readMessages(value: string): string[] {
  return value.split(/\r?\n/).map((m) => m.trim()).filter(Boolean);
}

// Adds a practice set, or changes one (form field id). Form: id?, name,
// job, messages (one per line, 1 to 10, each up to 2,000 characters).
export async function savePracticeSetAction(form: FormData): Promise<void> {
  const id = text(form, "id");
  const name = text(form, "name");
  const job = text(form, "job");
  const messages = readMessages(String(form.get("messages") ?? ""));
  if ((id && !isUuid(id)) || name.length < 1 || name.length > 120 || !isPracticeJob(job)
      || messages.length < 1 || messages.length > PRACTICE_MAX_MESSAGES || messages.some((m) => m.length > 2000)) {
    back("practice", { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const row = { name, job, messages };
  const { data, error } = id
    ? await supabase.from("ai_practice_sets").update(row).eq("id", id).select("id")
    : await supabase.from("ai_practice_sets").insert(row).select("id");
  if (error || !data?.length) back("practice", { error: error ? errorFor(error) : "notAllowed" });
  back("practice", { ok: "setSaved" });
}

// Removes a practice set. Form: id.
export async function deletePracticeSetAction(form: FormData): Promise<void> {
  const id = text(form, "id");
  if (!isUuid(id)) back("practice", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("ai_practice_sets").delete().eq("id", id).select("id");
  if (error || !data?.length) back("practice", { error: error ? errorFor(error) : "notAllowed" });
  back("practice", { ok: "setRemoved" });
}

// ---------------------------------------------------------------------
// Practice runs
// ---------------------------------------------------------------------

export type PracticeState = (PracticeResult & { job: string; modelId: string; error?: undefined })
  | { error: ResultsErrorKey; transcript?: PracticeEntry[]; job?: string; modelId?: string; conversationId?: string | null };

// Reads the earlier transcript the page sent back (to continue a free
// chat). Only the shape is trusted; the words go to the model, not anywhere
// else, and the model, cost and flags are shown back to the same person.
function readHistory(value: string): PracticeEntry[] | null {
  if (!value) return [];
  try {
    const list = JSON.parse(value) as unknown;
    if (!Array.isArray(list) || list.length > 40) return null;
    return list.filter((e): e is PracticeEntry =>
      !!e && typeof e === "object" && (e.role === "visitor" || e.role === "model") && typeof e.text === "string"
      && e.text.length <= 20000);
  } catch {
    return null;
  }
}

// Runs a practice: a saved set (form field set) or one typed message
// (field message, continuing conversation + history when given) against
// the chosen job and model. Form: job, model, set?, message?,
// conversation?, history?.
export async function runPracticeAction(_prev: PracticeState | null, form: FormData): Promise<PracticeState> {
  const job = text(form, "job");
  const modelId = text(form, "model");
  const setId = text(form, "set");
  const message = text(form, "message");
  const conversation = text(form, "conversation");
  const history = readHistory(String(form.get("history") ?? ""));
  if (!isPracticeJob(job) || !isUuid(modelId) || (setId && !isUuid(setId)) || (conversation && !isUuid(conversation))
      || history === null || (!setId && !message) || message.length > 2000) {
    return { error: "invalid" };
  }
  // Superadmins only, and never while viewing as a client (a practice run
  // spends money).
  const { supabase, state } = await getAuth();
  if (state.viewingAs || !(await can("llm.manage"))) return { error: "notAllowed" };

  let messages = [message];
  if (setId) {
    const { data: set } = await supabase.from("ai_practice_sets").select("job, messages").eq("id", setId).maybeSingle();
    if (!set || set.job !== job || !Array.isArray(set.messages)) return { error: "invalid" };
    messages = (set.messages as unknown[]).filter((m): m is string => typeof m === "string");
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return { error: "notConfigured" };
  }
  const setup = await loadPracticeSetup(job, admin);
  if (!setup) return { error: "noInstructions" };
  const result = await runPractice(
    { job, modelId, conversationId: setId ? undefined : conversation || undefined, history: setId ? [] : history, messages },
    { setup, runAi: (input) => runAiJob(input) },
  );
  return { ...result, job, modelId };
}
