"use server";
// Server actions for the AI screens (/team/ai/...): provider keys, model
// prices, which model each job uses, and the spending settings.
//
// How every action works (the same pattern as src/lib/team/actions.ts):
//   1. Read and check the form.
//   2. Write through the signed-in person's own session, so the database
//      checks llm.manage (superadmins, after two-factor) and writes THEIR
//      name in the audit log. The secret-key client is used only for the
//      key test's cost row and to register the vault's public key.
//   3. Go back to the page with a short message key (?ok=... or ?error=...),
//      shown from messages/en.json (ai.notices). The page is built here,
//      never taken from the form.
// A pasted API key is never logged, never put in an error and never sent
// back to the browser.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/approvals/queries";
import { parseDollarsToCents, parsePricePerMillion } from "./cost";
import { isAiJob, isAiProvider } from "./jobs";
import { removeProviderKey, saveProviderKey } from "./keys";
import { callModel } from "./providers";
import { testProviderKey } from "./run";
import { listActiveModels, supabaseAiStore } from "./store";
import { AI_ERROR_KEYS, AI_OK_KEYS, type AiErrorKey, type AiOkKey } from "./notices";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Goes back to an AI page with a message. redirect() ends the action here.
type Page = "providers" | "models" | "assignments" | "spending";
function back(page: Page, notice: { ok?: AiOkKey; error?: AiErrorKey }): never {
  const query = new URLSearchParams();
  if (notice.ok && AI_OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && AI_ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  redirect(`/team/ai/${page}${query.size ? `?${query}` : ""}`);
}

// A database refusal as a message key (42501 not allowed; 23514 and 22xxx
// a value the database's rules refuse).
function errorFor(error: { code?: string } | null): AiErrorKey {
  if (error?.code === "42501") return "notAllowed";
  if (error?.code === "23514" || error?.code?.startsWith("22")) return "invalid";
  return "generic";
}

// ---------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------

// Adds or replaces a provider's key: one tiny real call checks it, then it
// is sealed and saved. Form: provider, key.
export async function saveProviderKeyAction(form: FormData): Promise<void> {
  const provider = text(form, "provider");
  if (!isAiProvider(provider)) back("providers", { error: "invalid" });
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    back("providers", { error: "notConfigured" });
  }
  const { supabase } = await getAuth();
  const result = await saveProviderKey(supabase, admin, { provider, key: String(form.get("key") ?? "") },
    async (p, key) => testProviderKey(
      { callModel, store: supabaseAiStore(admin), models: await listActiveModels(admin) }, p, key));
  if (!result.ok) {
    const map = { invalid: "invalid", key_failed: "keyFailed", not_allowed: "notAllowed",
      not_configured: "notConfigured", failed: "generic" } as const;
    back("providers", { error: map[result.code] });
  }
  back("providers", { ok: result.value === "replace" ? "keyReplaced" : "keyAdded" });
}

// Removes a provider's key. Form: provider.
export async function removeProviderKeyAction(form: FormData): Promise<void> {
  const provider = text(form, "provider");
  if (!isAiProvider(provider)) back("providers", { error: "invalid" });
  const { supabase } = await getAuth();
  const result = await removeProviderKey(supabase, provider);
  if (!result.ok) back("providers", { error: result.code === "not_allowed" ? "notAllowed" : "generic" });
  back("providers", { ok: "keyRemoved" });
}

// ---------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------

// Saves a model's prices (dollars per million tokens), the day they were
// checked, and whether it may be used. Old cost rows keep the prices they
// were worked out with. Form: id, input, output, cached, checked, active.
export async function saveModelPricesAction(form: FormData): Promise<void> {
  const id = text(form, "id");
  const input = parsePricePerMillion(text(form, "input"));
  const output = parsePricePerMillion(text(form, "output"));
  const cached = parsePricePerMillion(text(form, "cached"));
  const checked = text(form, "checked");
  if (!isUuid(id) || input === null || output === null || cached === null
      || !/^\d{4}-\d{2}-\d{2}$/.test(checked) || Number.isNaN(Date.parse(checked))) {
    back("models", { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("llm_models")
    .update({ input_micro_usd: input, output_micro_usd: output, cached_micro_usd: cached,
              prices_checked_on: checked, active: form.get("active") === "on" })
    .eq("id", id).select("id");
  // No row back and no error: row-level security hid it (no llm.manage).
  if (error || !data?.length) back("models", { error: error ? errorFor(error) : "notAllowed" });
  back("models", { ok: "pricesSaved" });
}

// ---------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------

// Saves one job's model, backup and "keep own model when saver is on".
// An empty model means the fallback in the spending settings.
// Form: job, model, backup, keepOwn.
export async function saveAssignmentAction(form: FormData): Promise<void> {
  const job = text(form, "job");
  const model = text(form, "model");
  const backup = text(form, "backup");
  if (!isAiJob(job) || (model && !isUuid(model)) || (backup && !isUuid(backup))) back("assignments", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("llm_assignments")
    .update({ model_id: model || null, backup_model_id: backup || null, keep_own_on_saver: form.get("keepOwn") === "on" })
    .eq("job", job).select("job");
  if (error || !data?.length) back("assignments", { error: error ? errorFor(error) : "notAllowed" });
  back("assignments", { ok: "assignmentSaved" });
}

// ---------------------------------------------------------------------
// Spending settings
// ---------------------------------------------------------------------

// Reads "50, 80" as [50, 80]: 1 to 5 whole percents between 1 and 99.
function parsePercents(value: string): number[] | null {
  const parts = value.split(/[\s,]+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 5 || !parts.every((p) => /^\d{1,2}$/.test(p))) return null;
  const list = [...new Set(parts.map(Number))].sort((a, b) => a - b);
  return list.every((p) => p >= 1 && p <= 99) ? list : null;
}

// Saves the cap, alert points, saver point, per-conversation limit and the
// fallback and saver models. Form: cap, alerts, saverPercent, limit,
// defaultModel, backupModel, saverModel.
export async function saveSpendingAction(form: FormData): Promise<void> {
  const cap = parseDollarsToCents(text(form, "cap"));
  const limit = parseDollarsToCents(text(form, "limit"));
  const alerts = parsePercents(text(form, "alerts"));
  const saverText = text(form, "saverPercent");
  const saver = /^\d{1,2}$/.test(saverText) ? Number(saverText) : 0;
  const defaultModel = text(form, "defaultModel");
  const backupModel = text(form, "backupModel");
  const saverModel = text(form, "saverModel");
  if (cap === null || cap < 100 || limit === null || limit < 1 || !alerts || saver < 1 || saver > 99
      || !isUuid(defaultModel) || !isUuid(saverModel) || (backupModel && !isUuid(backupModel))) {
    back("spending", { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("ai_settings")
    .update({ monthly_cap_cents: cap, conversation_limit_cents: limit, alert_percents: alerts, saver_percent: saver,
              default_model_id: defaultModel, backup_model_id: backupModel || null, saver_model_id: saverModel })
    .eq("id", true).select("id");
  if (error || !data?.length) back("spending", { error: error ? errorFor(error) : "notAllowed" });
  back("spending", { ok: "settingsSaved" });
}
