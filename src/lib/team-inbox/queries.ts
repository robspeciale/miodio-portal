// Data for the team inbox: the list of conversations (/team/messages), one
// conversation with its internal notes (/team/messages/<id>), the companies
// the person may write to, and the small number on "Messages" in the menu.
//
// Every query runs with the signed-in team member's own session, so the
// database's row-level security decides what comes back: a manager gets the
// companies assigned to them, admins get every company, and nobody on the
// team gets anything before passing two-factor. The list itself is built in
// the database (public.team_inbox, migration 20261208001900), which runs
// as the person too.
//
// Unlike the client screens (src/lib/messages/queries.ts), these queries DO
// ask for internal notes: the database gives them to the team only.
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { memberLookup } from "@/lib/approvals/queries";
import { getStaff, isUuid, type OrgStatus } from "@/lib/team/queries";

// Stops with a clear error when the database said no: an empty inbox when
// the real answer is unknown would be misleading.
function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Team inbox query failed: ${result.error.message}`);
  return result.data as T;
}

export type MessageKind = "client" | "staff" | "assistant" | "system";

// One line of the inbox.
export type InboxThread = {
  id: string;
  orgId: string;
  orgName: string | null;
  subject: string;
  status: "open" | "closed";
  // The newest message the client can see (notes skipped), for the preview.
  last: { body: string; kind: MessageKind; at: string } | null;
  lastActivity: string; // newest message of any kind, notes included
  needsReply: boolean;  // the client wrote last
  unread: boolean;      // someone else wrote since this person last looked
};

type InboxRow = {
  thread_id: string; org_id: string; org_name: string | null; subject: string; status: "open" | "closed";
  last_body: string | null; last_kind: MessageKind | null; last_at: string | null;
  last_activity: string; needs_reply: boolean; unread: boolean;
};

// The conversations, unread first, then newest activity first.
// orgId: only this company. needsReply: only those where the client wrote last.
export async function listInbox(filter: { orgId?: string; needsReply?: boolean } = {}): Promise<InboxThread[]> {
  const { supabase } = await getAuth();
  let query = supabase.rpc("team_inbox").select("*");
  if (filter.orgId && isUuid(filter.orgId)) query = query.eq("org_id", filter.orgId);
  if (filter.needsReply) query = query.eq("needs_reply", true);
  const rows = must(
    await query.order("unread", { ascending: false }).order("last_activity", { ascending: false }).limit(500),
  ) as InboxRow[];
  return rows.map((r) => ({
    id: r.thread_id,
    orgId: r.org_id,
    orgName: r.org_name,
    subject: r.subject,
    status: r.status,
    last: r.last_body !== null && r.last_kind && r.last_at ? { body: r.last_body, kind: r.last_kind, at: r.last_at } : null,
    lastActivity: r.last_activity,
    needsReply: r.needs_reply,
    unread: r.unread,
  }));
}

// The number on "Messages" in the team menu: conversations with something
// new for this person. The menu shows on every team page, so a failed count
// shows no number rather than breaking the page.
export const inboxUnreadCount = cache(async (): Promise<number> => {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("team_inbox").select("thread_id").eq("unread", true).limit(1000);
  return error || !data ? 0 : (data as unknown[]).length;
});

// The companies the person can reach, by name, for the client filter and
// the "new conversation" form (past clients are listed for the filter only).
export type InboxOrg = { id: string; name: string; status: OrgStatus };
export const listInboxOrgs = cache(async (): Promise<InboxOrg[]> => {
  const { supabase } = await getAuth();
  const rows = must(await supabase.from("organizations").select("id, name, status").order("name")) as InboxOrg[];
  return rows;
});

// One message as the team sees it.
export type TeamMessage = {
  id: string;
  kind: MessageKind;
  authorId: string | null;
  body: string;
  createdAt: string;
  internal: boolean; // a team-only note
};

export type TeamThread = {
  id: string;
  orgId: string;
  orgName: string | null;
  subject: string;
  status: "open" | "closed";
  messages: TeamMessage[]; // oldest first, notes included
  // Names to show: the team by full name, the client's people by display name.
  staffNames: Record<string, string>;
  clientNames: Record<string, string | null>;
  may: { reply: boolean; note: boolean }; // messages.use, messages.internal_notes
};

// One conversation with every message and note. null when it does not exist
// or the person may not open it (the database answers both the same way).
export async function getTeamThread(id: string): Promise<TeamThread | null> {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  const thread = must(
    await supabase.from("threads").select("id, org_id, subject, status").eq("id", id).maybeSingle(),
  ) as { id: string; org_id: string; subject: string; status: "open" | "closed" } | null;
  if (!thread) return null;

  const [messagesRes, orgRes, staff, members, reply, note] = await Promise.all([
    supabase.from("messages").select("id, kind, author_id, body, created_at, is_internal_note")
      .eq("thread_id", id).order("created_at"),
    supabase.from("organizations").select("name").eq("id", thread.org_id).maybeSingle(),
    getStaff(),
    memberLookup(thread.org_id),
    can("messages.use", thread.org_id),
    can("messages.internal_notes", thread.org_id),
  ]);
  const messages = must(messagesRes) as {
    id: string; kind: MessageKind; author_id: string | null; body: string; created_at: string; is_internal_note: boolean;
  }[];

  return {
    id: thread.id,
    orgId: thread.org_id,
    orgName: (orgRes.data?.name as string | undefined) ?? null,
    subject: thread.subject,
    status: thread.status,
    messages: messages.map((m) => ({
      id: m.id, kind: m.kind, authorId: m.author_id, body: m.body, createdAt: m.created_at, internal: m.is_internal_note,
    })),
    staffNames: Object.fromEntries(staff.map((s) => [s.userId, s.name])),
    clientNames: members.members,
    may: { reply, note },
  };
}
