"use server";
// Server actions for the message screens: posting a reply and marking a
// thread as read. They run with the person's own sign-in cookies, so the
// database's rules apply to them as to anything else they do.
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/approvals/queries";
import { refusalKey } from "@/lib/view-as/session";
import { alertAfter } from "@/lib/alerts/dispatch";
import { agreedToAiNotice } from "@/lib/ai-notice/agreement";
import { assistantAfter } from "@/lib/assistant/schedule";

// body comes back with an error, so the typed text is not lost.
// "readOnly": a superadmin viewing as the client tried to reply (the
// database refuses every change while viewing as).
export type ReplyState = { error?: "empty" | "tooLong" | "notAllowed" | "readOnly" | "generic"; sent?: number; body?: string };

// Records "I have read this thread up to now" for the signed-in person.
// One row per person per thread (public.thread_reads): update it if it is
// there, add it if not. Only last_read_at may be changed in an existing row,
// which is why this is not a single "upsert".
async function markRead(threadId: string, orgId: string): Promise<boolean> {
  const { supabase, claims } = await getAuth();
  const me = claims?.sub as string | undefined;
  if (!me) return false;
  const now = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("thread_reads")
    .update({ last_read_at: now })
    .eq("thread_id", threadId)
    .eq("user_id", me)
    .select("thread_id");
  if (error) return false;
  if (updated?.length) return true;
  const { error: insertError } = await supabase
    .from("thread_reads")
    .insert({ thread_id: threadId, org_id: orgId, last_read_at: now });
  // 23505: another tab added the row a moment ago. That is fine.
  return !insertError || insertError.code === "23505";
}

// Called by the thread page once it has been shown.
export async function markThreadRead(threadId: string): Promise<void> {
  if (!isUuid(threadId)) return;
  const { supabase } = await getAuth();
  const { data: thread } = await supabase.from("threads").select("org_id").eq("id", threadId).maybeSingle();
  if (!thread) return;
  await markRead(threadId, thread.org_id as string);
}

// The reply box. The form sends: thread (the thread id) and body.
// The database fills in the author (the signed-in person) and the kind
// ("client" for clients, "staff" for the team); a reply from here is never an
// internal note.
export async function postMessage(_prev: ReplyState, form: FormData): Promise<ReplyState> {
  const threadId = String(form.get("thread") ?? "");
  const body = String(form.get("body") ?? "").trim();
  if (!isUuid(threadId)) return { error: "generic" };
  if (!body) return { error: "empty" };
  if (body.length > 20000) return { error: "tooLong", body };

  const { supabase, claims, state } = await getAuth();
  // The organization comes from the thread in the database, never from the form.
  const { data: thread } = await supabase.from("threads").select("org_id, assistant_on").eq("id", threadId).maybeSingle();
  if (!thread || !(await can("messages.use", thread.org_id as string))) return { error: "notAllowed", body };

  const { data: saved, error } = await supabase
    .from("messages")
    .insert({ org_id: thread.org_id, thread_id: threadId, body })
    .select("id")
    .single();
  if (error) return { error: error.code === "42501" ? await refusalKey() : "generic", body };

  // The AI Assistant answers a client's message when it is on in this
  // thread and the writer agreed to the AI notice. It runs after the response, so this message shows at once
  // (src/lib/assistant/schedule.ts).
  assistantAfter({
    threadId, messageId: (saved?.id as string | undefined) ?? null, orgId: thread.org_id as string,
    fromTeam: state.staffRole !== null, assistantOn: thread.assistant_on === true,
    agreed: thread.assistant_on === true && (await agreedToAiNotice()),
  });

  // Alert the other side, after the answer has gone back: the company's
  // people for a team reply, the assigned managers for a client's. (The
  // database marks the message "staff" exactly when the writer is on the team.)
  alertAfter({
    type: "message", orgId: thread.org_id as string, threadId, fromTeam: state.staffRole !== null,
    actorId: (claims?.sub as string | undefined) ?? null,
  });

  // Your own message counts as read, then show the thread again.
  await markRead(threadId, thread.org_id as string);
  refresh();
  // A changing number, so the form knows to clear itself.
  return { sent: Date.now() };
}
