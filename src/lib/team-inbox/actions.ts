"use server";
// Server actions for the team inbox: the team's reply or internal note in a
// conversation, starting a new conversation with a client, and marking a
// conversation read.
//
// They run with the team member's own sign-in cookies, so the database's
// rules apply to them as to anything else they do: it fills in the author
// (the signed-in person) and the kind ("staff"), refuses a note without
// messages.internal_notes, refuses everything before two-factor, and writes
// the audit entry. The permission checks here only give a clearer message.
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { markThreadRead } from "@/lib/messages/actions";
import { isUuid } from "@/lib/team/queries";

// The same limits as the database (migration 20261208000400).
const MAX_BODY = 20000;
const MAX_SUBJECT = 200;

type ErrorKey = "empty" | "tooLong" | "notAllowed" | "generic";

// What the reply box gets back. On an error the typed text comes back too,
// so nothing is lost. "sent" changes on every success, so the box clears.
export type TeamReplyState = { error?: ErrorKey; body?: string; sent?: number };

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Postgres code 42501: refused by a rule (no permission, no two-factor).
const errorFor = (code: string | undefined): ErrorKey => (code === "42501" ? "notAllowed" : "generic");

// The reply box under a conversation. The form sends: thread, body, and
// note ("on" for a team-only internal note, absent for a reply the client
// sees, shown to them as "The team").
export async function sendTeamMessage(_prev: TeamReplyState, form: FormData): Promise<TeamReplyState> {
  const threadId = text(form, "thread");
  const body = text(form, "body");
  const note = form.get("note") === "on";
  if (!isUuid(threadId)) return { error: "generic" };
  if (!body) return { error: "empty" };
  if (body.length > MAX_BODY) return { error: "tooLong", body };

  const { supabase } = await getAuth();
  // The company comes from the thread in the database, never from the form.
  const { data: thread } = await supabase.from("threads").select("org_id").eq("id", threadId).maybeSingle();
  const orgId = thread?.org_id as string | undefined;
  if (!orgId || !(await can(note ? "messages.internal_notes" : "messages.use", orgId))) {
    return { error: "notAllowed", body };
  }

  const { error } = await supabase
    .from("messages")
    .insert({ org_id: orgId, thread_id: threadId, body, is_internal_note: note });
  if (error) return { error: errorFor(error.code), body };

  // Writing in a conversation means it has been read; then show it again.
  await markThreadRead(threadId);
  refresh();
  return { sent: Date.now() };
}

// What the "new conversation" form gets back on an error (a success goes
// straight to the new conversation). The typed values come back too.
export type StartThreadState = {
  error?: ErrorKey | "noClient" | "noSubject" | "subjectTooLong";
  org?: string;
  subject?: string;
  body?: string;
};

// The "new conversation" form. It sends: org, subject, body.
// public.start_thread (migration 20261208001900) opens the conversation and
// posts the first message together, as the signed-in person.
export async function startTeamThread(_prev: StartThreadState, form: FormData): Promise<StartThreadState> {
  const org = text(form, "org");
  const subject = text(form, "subject");
  const body = text(form, "body");
  const typed = { org, subject, body };
  if (!isUuid(org)) return { error: "noClient", ...typed };
  if (!subject) return { error: "noSubject", ...typed };
  if (subject.length > MAX_SUBJECT) return { error: "subjectTooLong", ...typed };
  if (!body) return { error: "empty", ...typed };
  if (body.length > MAX_BODY) return { error: "tooLong", ...typed };
  if (!(await can("messages.use", org))) return { error: "notAllowed", ...typed };

  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("start_thread", { p_org: org, p_subject: subject, p_body: body });
  if (error || typeof data !== "string") return { error: errorFor(error?.code), ...typed };
  // redirect() ends the action here and opens the new conversation.
  redirect(`/team/messages/${data}`);
}

// Called by the conversation page once it has been shown: records "read up
// to now" (public.thread_reads), then asks for the page again so the number
// on "Messages" in the menu goes down at once.
export async function markTeamThreadRead(threadId: string): Promise<void> {
  if (!isUuid(threadId)) return;
  await markThreadRead(threadId);
  refresh();
}
