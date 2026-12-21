// What the team screens read for the Intake Chat: a lead's newest brief and
// the staff notes beside it (/team/leads/[orgId]), and the two editable
// instructions with their versions (/team/ai/prompts).
// Every read goes through the signed-in person's own session, so row-level
// security decides: briefs and notes only for the team on that lead (never
// the lead), instructions for the team.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Brief } from "./brief";

function rows<T>(result: { data: T | null; error: { code?: string } | null }): T {
  if (result.error) throw new Error(`intake screens: ${result.error.code ?? "db_error"}`);
  return result.data as T;
}

export type BriefView = { id: string; version: number; model: string; promptVersion: string; createdAt: string; brief: Brief };
export type BriefNote = { id: string; body: string; authorName: string | null; briefVersion: number | null; createdAt: string };

// The newest brief of a lead and every note, newest first. Null brief when
// there is none yet (or the person may not see it).
export async function getLeadBrief(orgId: string): Promise<{ brief: BriefView | null; notes: BriefNote[] }> {
  const db = await createClient();
  const [briefRes, notesRes, versionsRes, staffRes] = await Promise.all([
    db.from("lead_briefs").select("id, version, model, prompt_version, created_at, brief")
      .eq("org_id", orgId).order("version", { ascending: false }).limit(1).maybeSingle(),
    db.from("lead_brief_notes").select("id, body, author_id, brief_id, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(100),
    db.from("lead_briefs").select("id, version").eq("org_id", orgId),
    db.from("staff_members").select("user_id, full_name"),
  ]);
  const b = rows(briefRes) as { id: string; version: number; model: string; prompt_version: string; created_at: string; brief: Brief } | null;
  const versions = new Map((rows(versionsRes) as { id: string; version: number }[]).map((v) => [v.id, v.version]));
  // Names of team members (a failed read just shows no name).
  const names = new Map(((staffRes.data ?? []) as { user_id: string; full_name: string | null }[]).map((s) => [s.user_id, s.full_name]));
  const notes = (rows(notesRes) as { id: string; body: string; author_id: string | null; brief_id: string | null; created_at: string }[])
    .map((n) => ({
      id: n.id, body: n.body, createdAt: n.created_at,
      authorName: n.author_id ? names.get(n.author_id) ?? null : null,
      briefVersion: n.brief_id ? versions.get(n.brief_id) ?? null : null,
    }));
  return {
    brief: b ? { id: b.id, version: b.version, model: b.model, promptVersion: b.prompt_version, createdAt: b.created_at, brief: b.brief } : null,
    notes,
  };
}

// The versioned AI instructions shown on Team > AI > Instructions, in page order.
export const PROMPT_KEYS = [
  "intake_chat.fit_rules", "intake_chat.brief", "assistant.instructions", "new_work.interview", "new_work.quote_draft",
  "translation.instructions", "mcc.bot_proposal",
] as const;
export type PromptKey = (typeof PROMPT_KEYS)[number];
export type PromptVersion = { version: number; body: string; createdAt: string; authorName: string | null };

// Every version of each instruction, newest first.
export async function listPrompts(): Promise<Record<PromptKey, PromptVersion[]>> {
  const db = await createClient();
  const [promptRes, staffRes] = await Promise.all([
    db.from("ai_prompts").select("key, version, body, created_at, created_by")
      .in("key", [...PROMPT_KEYS]).order("version", { ascending: false }),
    db.from("staff_members").select("user_id, full_name"),
  ]);
  const names = new Map(((staffRes.data ?? []) as { user_id: string; full_name: string | null }[]).map((s) => [s.user_id, s.full_name]));
  const out = Object.fromEntries(PROMPT_KEYS.map((k) => [k, [] as PromptVersion[]])) as Record<PromptKey, PromptVersion[]>;
  for (const p of rows(promptRes) as { key: PromptKey; version: number; body: string; created_at: string; created_by: string | null }[]) {
    out[p.key]?.push({ version: p.version, body: p.body, createdAt: p.created_at, authorName: p.created_by ? names.get(p.created_by) ?? null : null });
  }
  return out;
}
