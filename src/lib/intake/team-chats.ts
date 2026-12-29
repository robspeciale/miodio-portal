// The website's chats, for the team (/team/leads/chats and a lead's page).
// Everything is read through the signed-in person's own session, so the
// database decides: admins see every chat, a manager only the chats of leads
// they work on, and a chat with no company yet is visible to admins only.
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/team/queries";
import type { TranscriptEntry } from "./chat";

const NEWEST = 100; // the list shows the newest chats; older ones stay on their lead's page

// What matters most about a chat right now, for the pill in the list.
export type ChatStatus = "booked" | "waiting" | "lead" | "open" | "done";
export type ChatRow = {
  id: string; orgId: string | null; name: string | null; email: string | null;
  first: string; status: ChatStatus; lastActivity: string;
};
export type ChatDetail = ChatRow & {
  phone: string | null; emailConfirmed: boolean; askedAt: string | null; reviewAt: string | null;
  source: string | null; transcript: TranscriptEntry[];
};

type Row = {
  id: string; org_id: string | null; status: string; email: string | null; email_confirmed_at: string | null;
  contact_name: string | null; contact_email: string | null; contact_phone: string | null; contact_requested_at: string | null;
  traffic_source: Record<string, unknown> | null; last_activity_at: string; first?: string | null; transcript?: unknown;
};
const COLUMNS = "id, org_id, status, email, email_confirmed_at, contact_name, contact_email, contact_phone, contact_requested_at, traffic_source, last_activity_at";

function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Chat query failed: ${result.error.message}`);
  return result.data as T;
}

export function chatStatus(row: Pick<Row, "org_id" | "status" | "contact_requested_at">, booked: boolean): ChatStatus {
  if (booked) return "booked";
  if (row.contact_requested_at) return "waiting";
  if (row.org_id) return "lead";
  return row.status === "in_progress" ? "open" : "done";
}

type Booking = { intake_session_id: string; starts_at: string; attendee_name: string | null };
async function reviews(ids: string[]): Promise<Map<string, Booking>> {
  if (!ids.length) return new Map();
  const { supabase } = await getAuth();
  const rows = must(await supabase.from("bookings").select("intake_session_id, starts_at, attendee_name")
    .in("intake_session_id", ids).eq("booking_type", "plan_review").eq("status", "confirmed")) as Booking[];
  return new Map(rows.map((b) => [b.intake_session_id, b]));
}

const toRow = (r: Row, review: Booking | undefined, first: string): ChatRow => ({
  id: r.id, orgId: r.org_id, name: r.contact_name ?? review?.attendee_name ?? null,
  email: r.contact_email ?? r.email, // the address they asked us to write to comes first
  first, status: chatStatus(r, !!review), lastActivity: r.last_activity_at,
});

export const listChats = cache(async (): Promise<ChatRow[]> => {
  const { supabase } = await getAuth();
  // "transcript->0->>text" reads only the first message, not the whole chat.
  const rows = must(await supabase.from("intake_sessions").select(`${COLUMNS}, first:transcript->0->>text`)
    .not("transcript->0", "is", null).order("last_activity_at", { ascending: false }).limit(NEWEST)) as unknown as Row[];
  const booked = await reviews(rows.map((r) => r.id));
  return rows.map((r) => toRow(r, booked.get(r.id), r.first ?? ""));
});

export const chatsOfLead = cache(async (orgId: string): Promise<{ id: string; lastActivity: string }[]> => {
  if (!isUuid(orgId)) return [];
  const { supabase } = await getAuth();
  // The lead's own chats, and the chat one of their calls was booked in (it
  // is not linked yet when nobody has confirmed the address typed there).
  const calls = must(await supabase.from("bookings").select("intake_session_id").eq("org_id", orgId)
    .not("intake_session_id", "is", null).limit(20)) as { intake_session_id: string }[];
  const own = [`org_id.eq.${orgId}`, ...(calls.length ? [`id.in.(${calls.map((b) => b.intake_session_id).join(",")})`] : [])];
  const rows = must(await supabase.from("intake_sessions").select("id, last_activity_at").or(own.join(","))
    .not("transcript->0", "is", null).order("last_activity_at", { ascending: false }).limit(20)) as { id: string; last_activity_at: string }[];
  return rows.map((r) => ({ id: r.id, lastActivity: r.last_activity_at }));
});

export const getChat = cache(async (id: string): Promise<ChatDetail | null> => {
  if (!isUuid(id)) return null;
  const { supabase } = await getAuth();
  const r = must(await supabase.from("intake_sessions").select(`${COLUMNS}, transcript`).eq("id", id).maybeSingle()) as unknown as Row | null;
  if (!r) return null;
  const review = (await reviews([id])).get(id);
  const transcript = Array.isArray(r.transcript) ? (r.transcript as TranscriptEntry[]).filter((e) => typeof e?.text === "string") : [];
  const source = Object.values(r.traffic_source ?? {}).filter((v): v is string => typeof v === "string" && v !== "").join(", ");
  return {
    ...toRow(r, review, transcript[0]?.text ?? ""), phone: r.contact_phone,
    // Only the account's email was ever confirmed, not another one typed in the form.
    emailConfirmed: r.email_confirmed_at !== null && (r.contact_email ?? r.email) === r.email,
    askedAt: r.contact_requested_at, reviewAt: review?.starts_at ?? null, source: source || null, transcript,
  };
});
