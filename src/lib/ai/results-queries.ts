// What the AI Results, Split tests and Practice screens read
// (/team/ai/results, /team/ai/split-tests, /team/ai/practice). Every read
// goes through the signed-in person's own session, so row-level security
// decides what they may see; the pages themselves are for llm.manage only.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { monthOf } from "./cap";
import { foldArms, foldResults, toResultRows, type Goal, type Totals } from "./results";
import type { AiJob } from "./jobs";
import type { PracticeJob } from "./practice";

function rows<T>(result: { data: T | null; error: { code?: string } | null }): T {
  if (result.error) throw new Error(`ai results: ${result.error.code ?? "db_error"}`);
  return result.data as T;
}

// The periods the results page offers: this month, the last 3 or 12
// calendar months (UTC). Results need volume, so longer periods help.
export const PERIODS = [1, 3, 12] as const;
export type Period = (typeof PERIODS)[number];
export function parsePeriod(v: string | string[] | undefined): Period {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return (PERIODS as readonly number[]).includes(n) ? (n as Period) : 3;
}

// The start of the period and the start of next month, as ISO times.
export function periodRange(period: Period, now = new Date()): { from: string; to: string } {
  const from = monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (period - 1), 1)));
  const to = monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)));
  return { from: `${from}T00:00:00Z`, to: `${to}T00:00:00Z` };
}

// Results per job and model for the period (conversations STARTED in it).
export async function listResults(period: Period, now = new Date()) {
  const db = await createClient();
  const { from, to } = periodRange(period, now);
  const raw = rows(await db.rpc("ai_results", { p_from: from, p_to: to, p_experiment: null })) as Record<string, unknown>[] | null;
  return foldResults(toResultRows(raw));
}

export type ExperimentRow = {
  id: string; job: AiJob; model_a_id: string; model_b_id: string; share_b_percent: number; outcome: Goal;
  status: "running" | "ended"; started_at: string; ended_at: string | null; winner_model_id: string | null;
};

// Every split test, newest first, with each side's totals so far.
export async function listExperiments(): Promise<(ExperimentRow & { a: Totals; b: Totals })[]> {
  const db = await createClient();
  const list = rows(await db.from("ai_experiments")
    .select("id, job, model_a_id, model_b_id, share_b_percent, outcome, status, started_at, ended_at, winner_model_id")
    .order("started_at", { ascending: false }).limit(50)) as ExperimentRow[];
  return Promise.all(list.map(async (e) => {
    // Every conversation the test placed, from its start (a far end date
    // covers a running test).
    const raw = rows(await db.rpc("ai_results", {
      p_from: e.started_at, p_to: "9999-01-01T00:00:00Z", p_experiment: e.id,
    })) as Record<string, unknown>[] | null;
    return { ...e, ...foldArms(toResultRows(raw), e.id) };
  }));
}

export type PracticeSetRow = { id: string; name: string; job: PracticeJob; messages: string[]; updated_at: string };

export async function listPracticeSets(): Promise<PracticeSetRow[]> {
  const db = await createClient();
  const list = rows(await db.from("ai_practice_sets").select("id, name, job, messages, updated_at")
    .order("job").order("name")) as { id: string; name: string; job: PracticeJob; messages: unknown; updated_at: string }[];
  return list.map((s) => ({
    ...s, messages: Array.isArray(s.messages) ? s.messages.filter((m): m is string => typeof m === "string") : [],
  }));
}
