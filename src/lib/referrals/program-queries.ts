// What the account-closing page and the team's Program tab read, with the
// signed-in person's own session (migrations 20270102160000 and ...161000).
import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Ground } from "./code";

// ---------------------------------------------------------------------
// Closing an account (/account/close)
// ---------------------------------------------------------------------
// warning: the exact words the program terms promise to show. The database
// keeps them with the confirmation, so they come from there.
export type ClosePreview = { balance_cents: number; warning: string; closed_at: string | null;
  code_notice: string | null;   // what happens to their referral code; null without one
};

// Null when this person may not close it (not the Owner, not a partner).
export async function closePreview(kind: "client" | "partner", orgId: string | null): Promise<ClosePreview | null> {
  const { data, error } = await (await createClient()).rpc("account_close_preview", { p_kind: kind, p_org: orgId });
  if (error || !data) return null;
  const p = data as ClosePreview;
  return { ...p, balance_cents: Number(p.balance_cents) };
}

// ---------------------------------------------------------------------
// Team: Affiliates > Program
// ---------------------------------------------------------------------
export type ProgramState = { type: "partner" | "client"; version: string; ended_at: string | null; accepted: number; waiting: number };
export type Closing = {
  id: string; kind: "partner" | "client"; name: string; side: "holder" | "miodio"; reason: "fraud" | "breach" | "other" | null;
  note: string | null; balance_cents: number; credit_result: "ended" | "forfeited" | "notice"; confirmed_at: string; done_at: string | null;
};
export async function getProgramOverview(): Promise<{ programs: ProgramState[]; closings: Closing[] }> {
  const { data, error } = await (await createClient()).rpc("program_overview");
  if (error) console.error("program overview failed", error.code ?? "unknown");
  return (data ?? { programs: [], closings: [] }) as { programs: ProgramState[]; closings: Closing[] };
}

// The newest rewards that can still be taken back.
export type TeamReward = {
  id: string; referrer_id: string; amount_cents: number; status: "pending" | "payable" | "paid"; form: string | null;
  created_at: string; referrals: { organizations: { name: string } | null } | null;
};
export async function listRecentRewards(): Promise<TeamReward[]> {
  const { data, error } = await (await createClient()).from("reward_earnings")
    .select("id, referrer_id, amount_cents, status, form, created_at, referrals(organizations(name))")
    .neq("status", "reversed").order("created_at", { ascending: false }).limit(50);
  if (error) console.error("recent rewards failed", error.code ?? "unknown");
  return (data ?? []) as unknown as TeamReward[];
}

// Dropped referral codes whose 90 days are over: the team releases each one
// or keeps it blocked. owner is null once the owner's records are deleted.
export type DroppedCode = { code: string; review_from: string; reuse: "released" | "blocked" | null; name_like: boolean; owner: string | null };
export async function listDroppedCodes(): Promise<DroppedCode[]> {
  const { data, error } = await (await createClient()).rpc("referral_codes_to_review");
  if (error) console.error("dropped codes failed", error.code ?? "unknown");
  return (data ?? []) as DroppedCode[];
}

// "Never reuse this code" (migration 20270102163000).
export type MyCode = { code: string; in_use: boolean; request: "pending" | "approved" | "denied" | null; answer: string | null };
export async function listMyCodes(orgId: string | null): Promise<MyCode[]> {
  const { data, error } = await (await createClient()).rpc("referral_my_codes", { p_org: orgId });
  if (error) console.error("my codes failed", error.code ?? "unknown");
  return (data ?? []) as MyCode[];
}

export type CodeRequest = {
  id: string; code: string; owner: string | null; person: string | null; grounds: Ground[]; details: string | null;
  name_like: boolean; requested_at: string;
};
export async function listCodeRequests(): Promise<CodeRequest[]> {
  const { data, error } = await (await createClient()).rpc("referral_code_requests_waiting");
  if (error) console.error("code requests failed", error.code ?? "unknown");
  return (data ?? []) as CodeRequest[];
}

// Codes people chose: those that look like a name or a brand and wait for the
// team, and the ones chosen in the last 30 days that work now.
export type ChosenCodes = {
  waiting: { id: number; code: string; owner: string | null; matched: "brand" | "name"; at: string }[];
  recent: { code: string; owner: string | null; at: string }[];
};
export async function listChosenCodes(): Promise<ChosenCodes> {
  const { data, error } = await (await createClient()).rpc("referral_codes_chosen");
  if (error) console.error("chosen codes failed", error.code ?? "unknown");
  return (data ?? { waiting: [], recent: [] }) as ChosenCodes;
}
