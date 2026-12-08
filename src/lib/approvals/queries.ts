// Reading approvals for the client screens (/approvals and /approvals/[id]).
//
// Every query runs with the signed-in person's own sign-in token, so the
// database's row-level security decides what comes back: a client only ever
// gets their own organization's items (supabase/migrations/..._0400).
// These functions only shape the rows for the pages.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";

export type ApprovalStatus = "waiting" | "approved" | "changes_requested" | "withdrawn";

// One row in the inbox list.
export type ApprovalListItem = {
  id: string;
  title: string;
  type: string;
  status: ApprovalStatus;
  dueDate: string | null;
  currentVersion: number;
  commentCount: number;
  // The newest decision, for decided items ("Dec 3, version 3").
  lastDecision: { decision: string; decidedAt: string; email: string | null } | null;
  createdAt: string;
};

// Where a comment is pinned: a stretch of the version's text, counted in
// characters from the start (end not included). Other anchor shapes (a point
// on a picture) may exist; the text view simply shows them as general comments.
export type TextAnchor = { type: "text"; start: number; end: number };

export type ApprovalComment = {
  id: string;
  versionId: string;
  parentId: string | null;
  authorId: string | null;
  body: string;
  anchor: TextAnchor | null;
  resolved: boolean;
  createdAt: string;
};

export type ApprovalVersion = {
  id: string;
  version: number;
  content: string | null;
  fileName: string | null; // set when the version is a file instead of text
  changeNote: string | null;
  createdAt: string;
};

export type ApprovalDecision = {
  id: string;
  versionId: string;
  decision: "approved" | "changes_requested";
  note: string | null;
  email: string | null;
  decidedAt: string;
};

export type ApprovalDetail = {
  id: string;
  orgId: string;
  title: string;
  type: string;
  status: ApprovalStatus;
  dueDate: string | null;
  currentVersion: number;
  versions: ApprovalVersion[]; // oldest first
  comments: ApprovalComment[]; // oldest first
  decisions: ApprovalDecision[]; // newest first
  // Who wrote what, for labels: "you", someone at the client, or the team.
  authors: AuthorLookup;
  // What the signed-in person may do here.
  canDecide: boolean;
  canComment: boolean;
};

// Turns an author id into a label key the page can translate.
//  self:      the signed-in person ("You")
//  member:    someone in the client's organization, with their display name if set
//  team:      anyone else (the MioDio team). Clients cannot read staff names,
//             and the portal says "the team" anyway.
export type AuthorLookup = { me: string | null; members: Record<string, string | null> };
export type AuthorLabel = { kind: "self" } | { kind: "member"; name: string | null } | { kind: "team" };

export function authorLabel(lookup: AuthorLookup, authorId: string | null): AuthorLabel {
  if (authorId && authorId === lookup.me) return { kind: "self" };
  if (authorId && authorId in lookup.members) return { kind: "member", name: lookup.members[authorId] };
  return { kind: "team" };
}

// The people of one organization and their display names (both readable by
// the organization's own people under the database rules).
export async function memberLookup(orgId: string): Promise<AuthorLookup> {
  const { supabase, claims } = await getAuth();
  const me = (claims?.sub as string | undefined) ?? null;
  const { data: members } = await supabase.from("org_members").select("user_id").eq("org_id", orgId);
  const ids = (members ?? []).map((m) => m.user_id as string);
  const names: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]));
  if (ids.length) {
    const { data: profiles } = await supabase.from("profiles").select("user_id, display_name").in("user_id", ids);
    for (const p of profiles ?? []) names[p.user_id as string] = (p.display_name as string | null) ?? null;
  }
  return { me, members: names };
}

// Accepts only a well-formed text anchor; anything else counts as "not pinned".
export function readTextAnchor(value: unknown): TextAnchor | null {
  const a = value as { type?: unknown; start?: unknown; end?: unknown } | null;
  if (a?.type !== "text" || !Number.isInteger(a.start) || !Number.isInteger(a.end)) return null;
  const start = a.start as number;
  const end = a.end as number;
  return start >= 0 && end > start ? { type: "text", start, end } : null;
}

// The inbox: items waiting on the client first (soonest due date first),
// then decided items (newest decision first). Withdrawn items (pulled back
// by the team) are left out: there is nothing for the client to do or read.
export async function listApprovals(): Promise<ApprovalListItem[]> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase
    .from("approval_items")
    .select(
      "id, title, type, status, due_date, current_version, created_at, " +
        // Comment ids, to count them (no aggregate needed from the data API).
        "approval_comments(id), " +
        "approval_decisions(decision, decided_at, decided_by_email)",
    )
    .neq("status", "withdrawn")
    .order("decided_at", { referencedTable: "approval_decisions", ascending: false })
    .limit(1, { referencedTable: "approval_decisions" });
  if (error || !data) return [];

  type Row = {
    id: string; title: string; type: string; status: ApprovalStatus; due_date: string | null;
    current_version: number; created_at: string;
    approval_comments: { id: string }[];
    approval_decisions: { decision: string; decided_at: string; decided_by_email: string | null }[];
  };
  const items = (data as unknown as Row[]).map((r) => {
    const d = r.approval_decisions[0];
    return {
      id: r.id,
      title: r.title,
      type: r.type,
      status: r.status,
      dueDate: r.due_date,
      currentVersion: r.current_version,
      commentCount: r.approval_comments.length,
      lastDecision: d ? { decision: d.decision, decidedAt: d.decided_at, email: d.decided_by_email } : null,
      createdAt: r.created_at,
    };
  });

  const waiting = items
    .filter((i) => i.status === "waiting")
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || b.createdAt.localeCompare(a.createdAt));
  const decided = items
    .filter((i) => i.status !== "waiting")
    .sort((a, b) => (b.lastDecision?.decidedAt ?? b.createdAt).localeCompare(a.lastDecision?.decidedAt ?? a.createdAt));
  return [...waiting, ...decided];
}

// One item with every version, comment and decision. null when the item does
// not exist or the person may not see it (the database answers the same for both).
export async function getApproval(id: string): Promise<ApprovalDetail | null> {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  const { data: item } = await supabase
    .from("approval_items")
    .select("id, org_id, title, type, status, due_date, current_version")
    .eq("id", id)
    .maybeSingle();
  if (!item) return null;

  // The three lists, fetched at the same time.
  const [versions, comments, decisions, authors, canDecide, canComment] = await Promise.all([
    supabase
      .from("approval_versions")
      .select("id, version, content, change_note, created_at, file:files(name)")
      .eq("item_id", id)
      .order("version"),
    supabase
      .from("approval_comments")
      .select("id, version_id, parent_id, author_id, body, anchor, resolved, created_at")
      .eq("item_id", id)
      .order("created_at"),
    supabase
      .from("approval_decisions")
      .select("id, version_id, decision, note, decided_by_email, decided_at")
      .eq("item_id", id)
      .order("decided_at", { ascending: false }),
    memberLookup(item.org_id as string),
    can("approvals.decide", item.org_id as string),
    can("approvals.comment", item.org_id as string),
  ]);

  return {
    id: item.id as string,
    orgId: item.org_id as string,
    title: item.title as string,
    type: item.type as string,
    status: item.status as ApprovalStatus,
    dueDate: item.due_date as string | null,
    currentVersion: item.current_version as number,
    versions: (versions.data ?? []).map((v) => ({
      id: v.id as string,
      version: v.version as number,
      content: v.content as string | null,
      fileName: ((v.file as unknown as { name: string } | null)?.name) ?? null,
      changeNote: v.change_note as string | null,
      createdAt: v.created_at as string,
    })),
    comments: (comments.data ?? []).map((c) => ({
      id: c.id as string,
      versionId: c.version_id as string,
      parentId: c.parent_id as string | null,
      authorId: c.author_id as string | null,
      body: c.body as string,
      anchor: readTextAnchor(c.anchor),
      resolved: c.resolved as boolean,
      createdAt: c.created_at as string,
    })),
    decisions: (decisions.data ?? []).map((d) => ({
      id: d.id as string,
      versionId: d.version_id as string,
      decision: d.decision as ApprovalDecision["decision"],
      note: d.note as string | null,
      email: d.decided_by_email as string | null,
      decidedAt: d.decided_at as string,
    })),
    authors,
    canDecide,
    canComment,
  };
}

// Ids are UUIDs. Checking the shape first avoids a pointless database error
// for a made-up address like /approvals/abc.
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

// A due date is a calendar day ("2026-12-09") with no time. Reading it as noon
// UTC keeps it on the same day in every time zone the portal shows.
export function calendarDay(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}
