// Data for the assistant panel on the team's conversation page
// (/team/messages/<id>): whether the assistant is on in the thread, when it
// was switched off, and the handoffs nobody has claimed yet.
//
// Runs with the team member's own sign-in, so row-level security decides:
// only team members who may use messages for that company read handoffs
// (policy "ai_handoffs: staff read", migration 20261212104000).
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/team/queries";
import type { HandoffReason } from "./answer";

export type OpenHandoff = { id: string; reason: HandoffReason; summary: string; createdAt: string };

export type AssistantPanel = {
  on: boolean;
  pausedAt: string | null;   // when it was last switched off
  handoffs: OpenHandoff[];   // unclaimed, newest first
};

// null when the thread does not exist or the person may not open it.
export async function getAssistantPanel(threadId: string): Promise<AssistantPanel | null> {
  if (!isUuid(threadId)) return null;
  const { supabase } = await getAuth();
  const [threadRes, handoffRes] = await Promise.all([
    supabase.from("threads").select("assistant_on, assistant_paused_at").eq("id", threadId).maybeSingle(),
    supabase.from("ai_handoffs").select("id, reason, summary, created_at")
      .eq("thread_id", threadId).is("claimed_by", null).order("created_at", { ascending: false }).limit(10),
  ]);
  const thread = threadRes.data as { assistant_on: boolean; assistant_paused_at: string | null } | null;
  if (!thread) return null;
  const rows = (handoffRes.data ?? []) as { id: string; reason: HandoffReason; summary: string; created_at: string }[];
  return {
    on: thread.assistant_on,
    pausedAt: thread.assistant_paused_at,
    handoffs: rows.map((r) => ({ id: r.id, reason: r.reason, summary: r.summary, createdAt: r.created_at })),
  };
}
