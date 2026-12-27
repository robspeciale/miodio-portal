// What the AI screens (/team/ai/...) read. Every read goes through the
// signed-in person's own session, so the database's row-level security
// decides what they may see (llm.manage for everything; ops.view for the
// spending and cost pages, read-only). These functions only shape the rows.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/auth/permissions";
import { monthOf, projectMonth } from "./cap";
import { isAiJob, isUsageJob, type AiJob, type AiProvider, type UsageJob } from "./jobs";

// Who may open which AI page. manage: every page and every change.
// read: the Spending and Cost log pages, read-only.
export async function aiAccess() {
  const [manage, ops] = await Promise.all([can("llm.manage"), can("ops.view")]);
  return { manage, read: manage || ops };
}

// Stops on a database error with its code only.
function rows<T>(result: { data: T | null; error: { code?: string } | null }): T {
  if (result.error) throw new Error(`ai screens: ${result.error.code ?? "db_error"}`);
  return result.data as T;
}

export type ModelListRow = {
  id: string; provider: AiProvider; api_model_id: string; name: string; active: boolean;
  input_micro_usd: number; output_micro_usd: number; cached_micro_usd: number; prices_checked_on: string;
  company: { name: string; archived_at: string | null };
};

// Every model of the companies on the Providers page. all: also the models
// of companies that were removed, for pages about the past (the cost log
// and the results still name them).
export async function listModels({ all = false } = {}): Promise<ModelListRow[]> {
  const db = await createClient();
  const list = rows(await db.from("llm_models")
    .select("id, provider, api_model_id, name, active, input_micro_usd, output_micro_usd, cached_micro_usd, prices_checked_on, company:llm_companies(name, archived_at)")
    .order("provider").order("name")) as unknown as ModelListRow[];
  return all ? list : list.filter((m) => !m.company.archived_at);
}

// The Providers page: the AI companies, the three built-in ones first, then
// the added ones in the order they were added. Removed ones are left out.
export type CompanyRow = { provider: AiProvider; name: string; base_url: string | null; keys_url: string; built_in: boolean };
export async function listCompanies(): Promise<CompanyRow[]> {
  const db = await createClient();
  return rows(await db.from("llm_companies").select("provider, name, base_url, keys_url, built_in")
    .is("archived_at", null).order("built_in", { ascending: false }).order("created_at").order("provider"));
}

// The Providers page: which companies have a key (never the key itself).
export type ProviderKeyRow = {
  provider: AiProvider; key_last4: string; added_by_name: string | null; tested_at: string; updated_at: string;
};
export async function listProviderKeys(): Promise<ProviderKeyRow[]> {
  const db = await createClient();
  return rows(await db.rpc("llm_provider_list")) ?? [];
}

export type AssignmentRow = { job: AiJob; model_id: string | null; backup_model_id: string | null; keep_own_on_saver: boolean };
export async function listAssignments(): Promise<AssignmentRow[]> {
  const db = await createClient();
  const list = rows(await db.from("llm_assignments").select("job, model_id, backup_model_id, keep_own_on_saver")) as AssignmentRow[];
  return list.filter((r) => isAiJob(r.job));
}

export type SettingsView = {
  default_model_id: string; backup_model_id: string | null; saver_model_id: string;
  monthly_cap_cents: number; alert_percents: number[]; saver_percent: number; conversation_limit_cents: number;
};
export async function getSettings(): Promise<SettingsView | null> {
  const db = await createClient();
  return rows(await db.from("ai_settings")
    .select("default_model_id, backup_model_id, saver_model_id, monthly_cap_cents, alert_percents, saver_percent, conversation_limit_cents")
    .maybeSingle());
}

// This month's spend, calls and projection (calendar month, UTC).
export async function getMonth(now = new Date()) {
  const db = await createClient();
  const row = rows(await db.from("ai_monthly_spend").select("cost_micro_usd, calls, events")
    .eq("month", monthOf(now)).maybeSingle()) as { cost_micro_usd: number; calls: number; events: string[] } | null;
  const spend = row?.cost_micro_usd ?? 0;
  return { month: monthOf(now), spend, calls: row?.calls ?? 0, events: row?.events ?? [], projected: projectMonth(spend, now) };
}

// The cost log: the newest 200 calls, optionally for one job and/or one
// model, plus totals per model for the same filter over the whole month
// (summed by the database: public.ai_usage_totals).
export type UsageListRow = {
  id: number; at: string; job: UsageJob; model_id: string; input_tokens: number; cached_input_tokens: number;
  output_tokens: number; first_reply_ms: number | null; is_backup: boolean; is_saver: boolean; cost_micro_usd: number;
};
export type UsageFilters = { job?: UsageJob; model?: string; month: string };
export const USAGE_PAGE = 200;

export function parseUsageFilters(params: Record<string, string | string[] | undefined>, now = new Date()): UsageFilters {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const job = one(params.job);
  const model = one(params.model);
  const month = one(params.month);
  return {
    job: isUsageJob(job) ? job : undefined,
    model: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(model) ? model : undefined,
    month: /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? `${month}-01` : monthOf(now),
  };
}

// The first day of the month after "YYYY-MM-01".
function nextMonth(month: string): string {
  const d = new Date(`${month}T00:00:00Z`);
  return monthOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)));
}

export type ModelTotal = {
  model_id: string; calls: number; input_tokens: number; cached_input_tokens: number; output_tokens: number; cost_micro_usd: number;
};

export async function listUsage(filters: UsageFilters) {
  const db = await createClient();
  const from = `${filters.month}T00:00:00Z`;
  const to = `${nextMonth(filters.month)}T00:00:00Z`;
  let query = db.from("ai_usage")
    .select("id, at, job, model_id, input_tokens, cached_input_tokens, output_tokens, first_reply_ms, is_backup, is_saver, cost_micro_usd")
    .gte("at", from).lt("at", to)
    .order("at", { ascending: false }).limit(USAGE_PAGE);
  if (filters.job) query = query.eq("job", filters.job);
  if (filters.model) query = query.eq("model_id", filters.model);
  const [list, totals, jobs] = await Promise.all([
    query,
    db.rpc("ai_usage_totals", { p_from: from, p_to: to, p_job: filters.job ?? null, p_model: filters.model ?? null }),
    // Cost per job for the donut (migration 20261213110000_chart_series.sql).
    db.rpc("ai_usage_by_job", { p_from: from, p_to: to, p_model: filters.model ?? null }),
  ]);
  // Big sums arrive as text from the database (bigint); turn them into numbers.
  const byModel = (rows(totals) as Record<string, string | number>[] | null ?? []).map((r) => ({
    model_id: String(r.model_id), calls: Number(r.calls), input_tokens: Number(r.input_tokens),
    cached_input_tokens: Number(r.cached_input_tokens), output_tokens: Number(r.output_tokens),
    cost_micro_usd: Number(r.cost_micro_usd),
  })) satisfies ModelTotal[];
  const byJob = (rows(jobs) as Record<string, string | number>[] | null ?? [])
    .filter((r) => isUsageJob(String(r.job)))
    .map((r) => ({ job: String(r.job) as UsageJob, calls: Number(r.calls), cost_micro_usd: Number(r.cost_micro_usd) }));
  return {
    list: rows(list) as UsageListRow[],
    byModel,
    byJob,
    total: byModel.reduce((sum, m) => sum + m.cost_micro_usd, 0),
  };
}

// AI calls and cost per UTC day of one month ("YYYY-MM-01"), only days
// with calls (migration 20261213110000_chart_series.sql). The spending
// page turns this into a running total with src/lib/charts/series.ts.
export async function usageByDay(month: string) {
  const db = await createClient();
  const res = await db.rpc("ai_usage_by_day", { p_from: `${month}T00:00:00Z`, p_to: `${nextMonth(month)}T00:00:00Z` });
  return (rows(res) as Record<string, string | number>[] | null ?? []).map((r) => ({
    day: String(r.day), calls: Number(r.calls), cost: Number(r.cost_micro_usd),
  }));
}
