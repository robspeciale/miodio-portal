// The real outside world for runAiJob (src/lib/ai/run.ts): the database
// through the server's secret-key client, the providers through the AI SDK
// (src/lib/ai/providers.ts), and alerts through notify().
//
// The secret key is used because AI calls are server work ("Write: Server"
// in the Build spec): the person chatting never writes cost rows or
// conversations themselves. The database gives this key only the narrow
// rights listed in migration 20261212102000_ai_foundation.sql.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import { notify } from "../notifications/notify";
import { openProviderKey } from "./keys";
import { callModel } from "./providers";
import type { AiDeps, AiStore, ModelRow } from "./run";
import type { AiProvider } from "./jobs";

// Stops on a database error with its code only (never row data).
function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw new Error(`ai store: ${result.error.code ?? "db_error"}`);
  return result.data;
}

const MODEL_COLUMNS = "id, provider, api_model_id, name, active, input_micro_usd, output_micro_usd, cached_micro_usd, company:llm_companies(base_url)";

// The database hands the company's address over as { company: { base_url } };
// the rest of the code wants it on the model itself.
type RawModel = Omit<ModelRow, "base_url"> & { company: { base_url: string | null } | null };
const modelRow = ({ company, ...model }: RawModel): ModelRow => ({ ...model, base_url: company?.base_url ?? null });

export function supabaseAiStore(db: SupabaseClient): AiStore {
  return {
    async loadSettings() {
      const row = check(await db.from("ai_settings")
        .select("default_model_id, backup_model_id, saver_model_id, monthly_cap_cents, alert_percents, saver_percent, conversation_limit_cents")
        .single());
      if (!row) throw new Error("ai store: no settings row");
      return row;
    },
    async loadAssignment(job) {
      return check(await db.from("llm_assignments").select("model_id, backup_model_id, keep_own_on_saver")
        .eq("job", job).maybeSingle());
    },
    async loadModel(id) {
      const row = check(await db.from("llm_models").select(MODEL_COLUMNS).eq("id", id).maybeSingle()) as unknown as RawModel | null;
      return row && modelRow(row);
    },
    async loadMonth(month) {
      return check(await db.from("ai_monthly_spend").select("cost_micro_usd, events").eq("month", month).maybeSingle());
    },
    async loadConversation(id) {
      return check(await db.from("ai_conversations").select("id, job, model_id, saver, cost_micro_usd, is_practice")
        .eq("id", id).maybeSingle());
    },
    // The running split test of a job (at most one: a unique index).
    async loadExperiment(job) {
      return check(await db.from("ai_experiments").select("id, model_a_id, model_b_id, share_b_percent")
        .eq("job", job).eq("status", "running").maybeSingle());
    },
    async createConversation(row) {
      const data = check(await db.from("ai_conversations").insert(row).select("id").single());
      return (data as { id: string }).id;
    },
    async insertUsage(row) {
      const { inputTokens, cachedInputTokens, outputTokens, ...rest } = row;
      check(await db.from("ai_usage").insert({
        ...rest, input_tokens: inputTokens, cached_input_tokens: cachedInputTokens, output_tokens: outputTokens,
      }));
    },
    async recordCapEvent(month, event, spendMicro, capCents, projectedMicro) {
      const data = check(await db.rpc("ai_record_cap_event", {
        p_month: month, p_event: event, p_spend_micro_usd: spendMicro, p_cap_cents: capCents,
        p_projected_micro_usd: projectedMicro ?? null,
      }));
      return data === true;
    },
    async alertRecipients() {
      const rows = check(await db.rpc("ai_alert_recipients")) as { user_id: string }[] | null;
      return (rows ?? []).map((r) => r.user_id);
    },
    providerKey: (provider: AiProvider) => openProviderKey(db, provider),
  };
}

// Every active model, for the key test (it picks the provider's cheapest).
export async function listActiveModels(db: SupabaseClient): Promise<ModelRow[]> {
  return (check(await db.from("llm_models").select(MODEL_COLUMNS).eq("active", true)) as unknown as RawModel[]).map(modelRow);
}

// The real dependencies. Throws when the server's secret key is not set.
export function realAiDeps(): AiDeps {
  const db = createAdminClient();
  return {
    store: supabaseAiStore(db),
    callModel,
    // AI spending is a billing matter: the "billing" alert kind, which the
    // person's alert settings route to the portal, email and (when they
    // turned it on) push.
    notify: (userId, alert) => notify(userId, "billing", alert),
  };
}
