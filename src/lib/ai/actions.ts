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
//   3. Most go back to the page with a short message key (?ok=... or ?error=...),
//      shown from messages/en.json (ai.notices). The page is built here,
//      never taken from the form.
// A pasted API key is never logged, never put in an error and never sent
// back to the browser.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/approvals/queries";
import { parseDollarsToCents, parsePricePerMillion } from "./cost";
import { isAiJob, isAiProvider } from "./jobs";
import { removeProviderKey, saveProviderKey } from "./keys";
import { callModel } from "./providers";
import { modelsInUse } from "./picking";
import { listAssignments } from "./queries";
import { testProviderKey, type KeyTestFailure } from "./run";
import { COMPANY_PRESETS, checkBaseUrl, checkKeysUrl, customSlug, isApiModelId, looksLikeApiKey } from "./companies";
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

// A database refusal as a message key (42501 not allowed; 23505 already
// there; 23503 still used somewhere; 23514 and 22xxx a value the database's
// rules refuse).
function errorFor(error: { code?: string } | null): AiErrorKey {
  if (error?.code === "42501") return "notAllowed";
  if (error?.code === "23505") return "exists";
  if (error?.code === "23503") return "stillUsed";
  if (error?.code === "23514" || error?.code?.startsWith("22")) return "invalid";
  return "generic";
}

// ---------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------

// What the key form gets back. It stays on the page (no redirect), because
// the card itself shows how the test ended (src/components/ai/key-form.tsx).
// The words are in messages/en.json (ai.providers.keyErrors).
export type SaveKeyAnswer =
  | { ok: true; replaced: boolean }
  | { ok: false; error: "invalid" | "notAllowed" | "notConfigured" | "generic" | KeyTestFailure };

// Adds or replaces a provider's key: one tiny real call checks it, then it
// is sealed and saved. Form: provider, key.
export async function saveProviderKeyAction(form: FormData): Promise<SaveKeyAnswer> {
  const provider = text(form, "provider");
  if (!isAiProvider(provider)) return { ok: false, error: "invalid" };
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return { ok: false, error: "notConfigured" };
  }
  try {
    const { supabase } = await getAuth();
    const result = await saveProviderKey(supabase, admin, { provider, key: String(form.get("key") ?? "") },
      async (p, key) => testProviderKey(
        {
          callModel, store: supabaseAiStore(admin), models: await listActiveModels(admin),
          inUse: modelsInUse(await listAssignments()),
        }, p, key));
    if (!result.ok) {
      if (result.code === "key_failed") return { ok: false, error: result.reason };
      const map = { invalid: "invalid", not_allowed: "notAllowed", not_configured: "notConfigured", failed: "generic" } as const;
      return { ok: false, error: map[result.code] };
    }
    revalidatePath("/team/ai/providers");   // the card behind the form now shows the new key
    return { ok: true, replaced: result.value === "replace" };
  } catch {
    console.error("ai key save failed", provider);
    return { ok: false, error: "generic" };
  }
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

// Reads the model part of a form: modelId, modelName, input, output and
// cached (dollars per million tokens). An empty cached price means the
// company gives no discount for repeated input, so it equals the input
// price. Null when something is missing or not a price.
function readModel(form: FormData) {
  const apiModelId = text(form, "modelId");
  const name = text(form, "modelName") || apiModelId.slice(0, 80);
  const input = parsePricePerMillion(text(form, "input"));
  const output = parsePricePerMillion(text(form, "output"));
  const cached = text(form, "cached") ? parsePricePerMillion(text(form, "cached")) : input;
  if (!isApiModelId(apiModelId) || name.length > 80 || input === null || output === null || cached === null) return null;
  return { apiModelId, name, input, output, cached };
}

// True when an API key was pasted as the model's id or name. Nothing of the
// form is saved or logged then.
const keyInModelFields = (form: FormData) =>
  looksLikeApiKey(text(form, "modelId")) || looksLikeApiKey(text(form, "modelName"));

// Adds an AI company with its first model. For a well-known one (preset) the
// addresses come from our own list, never from the form.
// Form: preset ("custom" or an id from companies.ts), name, baseUrl,
// keysUrl, and the model fields above. On success it goes back to the page;
// on a problem it answers with the message key, so nothing typed is lost.
export async function addCompanyAction(form: FormData): Promise<{ error: AiErrorKey }> {
  const preset = COMPANY_PRESETS.find((p) => p.slug === text(form, "preset"));
  const name = preset?.name ?? text(form, "name");
  const slug = preset?.slug ?? customSlug(name);
  const baseUrl = preset?.baseUrl ?? checkBaseUrl(text(form, "baseUrl"));
  const keysUrl = preset?.keysUrl ?? checkKeysUrl(text(form, "keysUrl"));
  if (keyInModelFields(form)) return { error: "keyAsModel" };
  const model = readModel(form);
  if (!slug || name.length > 60 || !baseUrl || !keysUrl || !model) return { error: "invalid" };
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("llm_company_add", {
    p_provider: slug, p_name: name, p_base_url: baseUrl, p_keys_url: keysUrl,
    p_api_model_id: model.apiModelId, p_model_name: model.name,
    p_input_micro_usd: model.input, p_output_micro_usd: model.output, p_cached_micro_usd: model.cached,
  });
  if (error) return { error: errorFor(error) };
  back("providers", { ok: "providerAdded" });
}

// Removes an added AI company with its key. Form: provider.
export async function removeCompanyAction(form: FormData): Promise<void> {
  const provider = text(form, "provider");
  if (!isAiProvider(provider)) back("providers", { error: "invalid" });
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("llm_company_remove", { p_provider: provider });
  back("providers", error ? { error: errorFor(error) } : { ok: "providerRemoved" });
}

// Adds one more model to an AI company. Form: provider and the model fields.
export async function addModelAction(form: FormData): Promise<{ error: AiErrorKey }> {
  const provider = text(form, "provider");
  if (keyInModelFields(form)) return { error: "keyAsModel" };
  const model = readModel(form);
  if (!isAiProvider(provider) || !model) return { error: "invalid" };
  const { supabase } = await getAuth();
  const { error } = await supabase.from("llm_models").insert({
    provider, api_model_id: model.apiModelId, name: model.name, input_micro_usd: model.input,
    output_micro_usd: model.output, cached_micro_usd: model.cached, prices_checked_on: new Date().toISOString().slice(0, 10),
  });
  if (error) return { error: errorFor(error) };
  back("providers", { ok: "modelAdded" });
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
