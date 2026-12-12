// Reading message threads for the client screens (/messages and /messages/[id]).
//
// Every query runs with the signed-in person's own sign-in token, so the
// database's row-level security decides what comes back. In particular the
// database never gives a client a staff-only internal note
// (policy "messages: read" in supabase/migrations/..._0400). The queries below
// ALSO ask only for messages that are not internal notes, as a second fence:
// these are client screens, so even a team member opening them sees only
// what the client sees.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { memberLookup, isUuid, type AuthorLookup } from "@/lib/approvals/queries";
import type { AiSource } from "@/lib/assistant/context";

export type MessageKind = "client" | "staff" | "assistant" | "system";

// One row in the thread list.
export type ThreadListItem = {
  id: string;
  subject: string;
  status: "open" | "closed";
  // The newest message, for the preview line and the time.
  last: { body: string; kind: MessageKind; authorId: string | null; createdAt: string } | null;
  unread: boolean;
  lastActivity: string;
};

export type Message = {
  id: string;
  kind: MessageKind;
  authorId: string | null;
  body: string;
  createdAt: string;
  // On an AI Assistant reply: what it was given to answer from ("What I used").
  sources: AiSource[] | null;
};

export type ThreadDetail = {
  id: string;
  orgId: string;
  subject: string;
  status: "open" | "closed";
  messages: Message[]; // oldest first
  authors: AuthorLookup;
  assistantOn: boolean; // the AI Assistant answers in this thread
  canPost: boolean;
};

// Is there something newer than the person's last visit? Their own messages
// never count as unread.
function isUnread(
  last: ThreadListItem["last"],
  me: string | null,
  lastReadAt: string | null,
): boolean {
  if (!last || last.authorId === me) return false;
  return !lastReadAt || new Date(last.createdAt) > new Date(lastReadAt);
}

// Every thread the person can see, newest activity first, each with its last
// message and an unread flag (from thread_reads, the person's own last-read times).
export async function listThreads(): Promise<ThreadListItem[]> {
  const { supabase, claims } = await getAuth();
  const me = (claims?.sub as string | undefined) ?? null;
  const { data, error } = await supabase
    .from("threads")
    .select(
      "id, subject, status, created_at, " +
        "messages(body, kind, author_id, created_at), " +
        "thread_reads(user_id, last_read_at)",
    )
    // Only the newest client-visible message of each thread.
    .eq("messages.is_internal_note", false)
    .order("created_at", { referencedTable: "messages", ascending: false })
    .limit(1, { referencedTable: "messages" });
  if (error || !data) return [];

  type Row = {
    id: string; subject: string; status: "open" | "closed"; created_at: string;
    messages: { body: string; kind: MessageKind; author_id: string | null; created_at: string }[];
    thread_reads: { user_id: string; last_read_at: string }[];
  };
  return (data as unknown as Row[])
    .map((t) => {
      const m = t.messages[0];
      const last = m ? { body: m.body, kind: m.kind, authorId: m.author_id, createdAt: m.created_at } : null;
      // The database returns only the person's own read marks; match on the id anyway.
      const read = t.thread_reads.find((r) => r.user_id === me)?.last_read_at ?? null;
      return {
        id: t.id,
        subject: t.subject,
        status: t.status,
        last,
        unread: isUnread(last, me, read),
        lastActivity: last?.createdAt ?? t.created_at,
      };
    })
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
}

// One thread with its messages (internal notes never included). null when
// the thread does not exist or the person may not see it.
export async function getThread(id: string): Promise<ThreadDetail | null> {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  const { data: thread } = await supabase
    .from("threads")
    .select("id, org_id, subject, status, assistant_on")
    .eq("id", id)
    .maybeSingle();
  if (!thread) return null;

  const [messages, authors, canPost] = await Promise.all([
    supabase
      .from("messages")
      .select("id, kind, author_id, body, created_at, ai_sources")
      .eq("thread_id", id)
      .eq("is_internal_note", false)
      .order("created_at"),
    memberLookup(thread.org_id as string),
    can("messages.use", thread.org_id as string),
  ]);

  return {
    id: thread.id as string,
    orgId: thread.org_id as string,
    subject: thread.subject as string,
    status: thread.status as ThreadDetail["status"],
    messages: (messages.data ?? []).map((m) => ({
      id: m.id as string,
      kind: m.kind as MessageKind,
      authorId: m.author_id as string | null,
      body: m.body as string,
      createdAt: m.created_at as string,
      sources: (m.ai_sources as AiSource[] | null) ?? null,
    })),
    authors,
    assistantOn: thread.assistant_on === true,
    canPost,
  };
}
