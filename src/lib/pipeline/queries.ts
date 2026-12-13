// Data for the pipeline board (/team/pipeline) and its column settings
// (/team/pipeline/stages).
//
// Everything is read through the signed-in team member's own session, so the
// database's row-level security decides what comes back (see
// supabase/migrations/20261208000500_leads_crm_capture.sql):
//   * admins and superadmins see every deal;
//   * a manager sees the deals of companies assigned to them, plus the deals
//     they own: "managers see only their own leads", with no filtering here;
//   * clients and leads see nothing (they never reach /team anyway).
// A failed query throws: an empty board when the real answer is unknown
// would mislead.
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { getStaff, getStages, type StaffMember } from "@/lib/team/queries";
import {
  CLOSED_SHOWN_DAYS, buildColumns, daysInStage, nextSession,
  type BoardFilters, type BoardStage, type Column, type DealSource, type SessionStatus,
} from "./logic";

// One card on the board. Plain data, so the page can hand it to the
// browser-side board (src/components/pipeline/board.tsx).
export type BoardCard = {
  id: string;
  orgId: string;
  company: string;            // the company's name, or the deal's title when the person may not open the company
  title: string;              // the deal's own title ("Client A care plan")
  kind: "lead" | "upsell";
  stageId: string;
  stageEnteredAt: string;
  daysInStage: number;
  valueCents: number | null;  // null: no price yet ("To quote")
  source: DealSource;
  ownerId: string | null;
  ownerName: string | null;
  nextStep: string | null;
  closeReason: string | null;
  hasBrief: boolean;          // a session brief is waiting on the lead page
  session: { id: string; status: SessionStatus; startsAt: string; type: string } | null;
};

export type Board = {
  columns: Column<BoardCard>[];
  staff: StaffMember[];
  total: number;
};

const must = <T,>(result: { data: T | null; error: { message: string } | null }): T => {
  if (result.error) throw new Error(`Pipeline query failed: ${result.error.message}`);
  return result.data as T;
};

type DealRow = {
  id: string; org_id: string; title: string; kind: "lead" | "upsell"; stage_id: string; stage_entered_at: string;
  value_cents: number | null; source: DealSource; owner_id: string | null; next_step: string | null;
  close_reason: string | null;
};

// The whole board, with the filters from the page address applied.
export const getBoard = cache(async (filters: BoardFilters): Promise<Board> => {
  const { supabase } = await getAuth();
  const now = new Date();
  const [stages, staff] = await Promise.all([getStages(), getStaff()]);

  // Open deals, and closed ones from the last CLOSED_SHOWN_DAYS days.
  const cutoff = new Date(now.getTime() - CLOSED_SHOWN_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let query = supabase.from("deals")
    .select("id, org_id, title, kind, stage_id, stage_entered_at, value_cents, source, owner_id, next_step, close_reason")
    .or(`closed_at.is.null,closed_at.gte.${cutoff}`)
    .limit(1000);
  if (filters.owner === "none") query = query.is("owner_id", null);
  else if (filters.owner) query = query.eq("owner_id", filters.owner);
  if (filters.source) query = query.eq("source", filters.source);
  const deals = must(await query) as DealRow[];

  // Company names, upcoming sessions and briefs for the companies on the board.
  const orgIds = [...new Set(deals.map((d) => d.org_id))];
  const [orgsRes, bookingsRes, briefsRes] = orgIds.length === 0 ? [null, null, null] : await Promise.all([
    supabase.from("organizations").select("id, name").in("id", orgIds),
    supabase.from("bookings").select("id, org_id, booking_type, status, starts_at")
      .in("org_id", orgIds).in("status", ["held", "confirmed"]).gte("starts_at", now.toISOString()),
    supabase.from("lead_briefs").select("org_id").in("org_id", orgIds),
  ]);
  const orgNames = new Map((orgsRes ? must(orgsRes) as { id: string; name: string }[] : []).map((o) => [o.id, o.name]));
  type BookingRow = { id: string; org_id: string; booking_type: string; status: SessionStatus; starts_at: string };
  const bookings = (bookingsRes ? must(bookingsRes) as BookingRow[] : [])
    .map((b) => ({ id: b.id, orgId: b.org_id, status: b.status, startsAt: b.starts_at, type: b.booking_type }));
  const briefOrgs = new Set((briefsRes ? must(briefsRes) as { org_id: string }[] : []).map((b) => b.org_id));
  const names = new Map(staff.map((s) => [s.userId, s.name]));

  const cards: BoardCard[] = deals.map((d) => {
    const session = nextSession(bookings.filter((b) => b.orgId === d.org_id), now);
    return {
      id: d.id,
      orgId: d.org_id,
      company: orgNames.get(d.org_id) ?? d.title,
      title: d.title,
      kind: d.kind,
      stageId: d.stage_id,
      stageEnteredAt: d.stage_entered_at,
      daysInStage: daysInStage(d.stage_entered_at, now),
      valueCents: d.value_cents,
      source: d.source,
      ownerId: d.owner_id,
      ownerName: d.owner_id ? names.get(d.owner_id) ?? null : null,
      nextStep: d.next_step,
      closeReason: d.close_reason,
      hasBrief: briefOrgs.has(d.org_id),
      session: session ? { id: session.id, status: session.status, startsAt: session.startsAt, type: session.type } : null,
    };
  });

  return { columns: buildColumns(stages as BoardStage[], cards), staff, total: cards.length };
});

// The columns with how many deals sit in each (all time, open or closed),
// for the settings page: a column with deals in it cannot be deleted.
export const getStageSettings = cache(async (): Promise<(BoardStage & { deals: number })[]> => {
  const { supabase } = await getAuth();
  const stages = (await getStages()) as BoardStage[];
  const counts = await Promise.all(stages.map(async (s) => {
    const { count, error } = await supabase.from("deals").select("id", { count: "exact", head: true }).eq("stage_id", s.id);
    if (error) throw new Error(`Pipeline query failed: ${error.message}`);
    return count ?? 0;
  }));
  return stages.map((s, i) => ({ ...s, deals: counts[i] }));
});
