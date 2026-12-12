// What the new-work screens read. Every read goes through the signed-in
// person's own session, so row-level security decides: a client reads only
// their own company's requests; the team reads the companies they reach
// (after two-factor). Another company's request simply is not there.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Scope, TranscriptEntry } from "./format";
import { scopeOf } from "./store";

export type RequestStatus = "interviewing" | "submitted" | "quoted";

export type RequestSummary = {
  id: string;
  orgId: string;
  orgName: string | null;
  status: RequestStatus;
  mode: "ai" | "form";
  scope: Scope;
  createdAt: string;
  submittedAt: string | null;
};

export type RequestDetail = RequestSummary & {
  requestedBy: string | null;
  transcript: TranscriptEntry[];
  quoteId: string | null;
  quoteDraftPausedAt: string | null;
};

type Row = {
  id: string; org_id: string; status: RequestStatus; mode: "ai" | "form"; scope: unknown;
  created_at: string; submitted_at: string | null; organizations?: { name: string } | null;
};

function rows<T>(result: { data: T | null; error: { code?: string } | null }): T {
  if (result.error) throw new Error(`new work screens: ${result.error.code ?? "db_error"}`);
  return result.data as T;
}

const summary = (r: Row): RequestSummary => ({
  id: r.id, orgId: r.org_id, orgName: r.organizations?.name ?? null, status: r.status, mode: r.mode,
  scope: scopeOf(r.scope), createdAt: r.created_at, submittedAt: r.submitted_at,
});

const LIST = "id, org_id, status, mode, scope, created_at, submitted_at, organizations(name)";

// One company's requests, newest first (the client's list).
export async function listOrgRequests(orgId: string): Promise<RequestSummary[]> {
  const db = await createClient();
  return (rows(await db.from("new_work_requests").select(LIST).eq("org_id", orgId)
    .order("created_at", { ascending: false }).limit(100)) as unknown as Row[]).map(summary);
}

// Every request the team member reaches that was sent (or quoted), newest
// first. Requests still being answered stay with the client.
export async function listTeamRequests(): Promise<RequestSummary[]> {
  const db = await createClient();
  return (rows(await db.from("new_work_requests").select(LIST).in("status", ["submitted", "quoted"])
    .order("submitted_at", { ascending: false }).limit(200)) as unknown as Row[]).map(summary);
}

// One request, or null when it is not there for this person.
export async function getRequest(id: string): Promise<RequestDetail | null> {
  const db = await createClient();
  const r = rows(await db.from("new_work_requests")
    .select(`${LIST}, requested_by, transcript, quote_id, quote_draft_paused_at`).eq("id", id).maybeSingle()) as unknown as
    (Row & { requested_by: string | null; transcript: unknown; quote_id: string | null; quote_draft_paused_at: string | null }) | null;
  if (!r) return null;
  const transcript = Array.isArray(r.transcript)
    ? (r.transcript as TranscriptEntry[]).filter((e) => e && (e.role === "user" || e.role === "assistant") && typeof e.text === "string")
    : [];
  return {
    ...summary(r), requestedBy: r.requested_by, transcript, quoteId: r.quote_id, quoteDraftPausedAt: r.quote_draft_paused_at,
  };
}

// Offer names by key, for showing the proposed offer. Names only: the
// client never sees a price on these screens.
export async function offerNames(): Promise<Record<string, string>> {
  const db = await createClient();
  const list = rows(await db.from("offers").select("key, name").eq("active", true)) as { key: string; name: string }[];
  return Object.fromEntries(list.map((o) => [o.key, o.name]));
}
