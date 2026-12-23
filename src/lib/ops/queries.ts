// Data for the ops dashboard (/team/dashboard).
//
// Every number comes from one of the database functions in migration
// 20261213101000_ops_dashboard.sql, called through the signed-in person's
// own Supabase session (never the secret key). Those functions check
// ops.view themselves and add up only rows the person may read, so this file
// does no permission filtering of its own: it only asks and reshapes.
//
// A failed call throws instead of returning nothing, so the screen never
// shows a made-up "$0" when the real answer is unknown.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import type { AttentionKind } from "./math";

// The database sends bigint sums as numbers or text; this makes them numbers.
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

// Calls one function and stops with a clear error when the database says no.
async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T[]> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(`Ops query ${fn} failed: ${error.message}`);
  return (data ?? []) as T[];
}

// ---------------------------------------------------------------------------
// Needs attention
// ---------------------------------------------------------------------------
export type AttentionItem = {
  kind: AttentionKind;
  id: string;
  orgId: string | null;
  orgName: string | null;
  title: string;
  amountCents: number | null; // what is due (payments) or the quote total
  since: string;
  days: number;
};

export async function listAttention(): Promise<AttentionItem[]> {
  const rows = await call<Record<string, unknown>>("ops_attention");
  return rows.map((r) => ({
    kind: r.kind as AttentionKind,
    id: r.id as string,
    orgId: (r.org_id as string | null) ?? null,
    orgName: (r.org_name as string | null) ?? null,
    title: r.title as string,
    amountCents: r.amount_cents === null ? null : num(r.amount_cents),
    since: r.since as string,
    days: num(r.days),
  }));
}

// ---------------------------------------------------------------------------
// Recurring revenue and money collected
// ---------------------------------------------------------------------------
export type Money = {
  mrrCents: number;
  payingPlans: number;
  trialingPlans: number;
  unpricedPlans: number;
  thisMonth: { collected: number; returned: number };
  lastMonth: { collected: number; returned: number };
  lastMonthToDate: { collected: number; returned: number };
};

export async function getMoney(): Promise<Money> {
  const [r] = await call<Record<string, unknown>>("ops_money");
  return {
    mrrCents: num(r?.mrr_cents),
    payingPlans: num(r?.paying_plans),
    trialingPlans: num(r?.trialing_plans),
    unpricedPlans: num(r?.unpriced_plans),
    thisMonth: { collected: num(r?.collected_this_month), returned: num(r?.returned_this_month) },
    lastMonth: { collected: num(r?.collected_last_month), returned: num(r?.returned_last_month) },
    lastMonthToDate: { collected: num(r?.collected_last_to_date), returned: num(r?.returned_last_to_date) },
  };
}

// ---------------------------------------------------------------------------
// Renewals in the next 14 days
// ---------------------------------------------------------------------------
export type Renewal = {
  id: string;
  orgId: string;
  orgName: string | null;
  planName: string | null;
  amountCents: number | null; // null when the plan has no offer price
  renewsAt: string;
  status: string;
  ending: boolean; // cancelled: it stops on that date instead of renewing
};

export async function listRenewals(): Promise<Renewal[]> {
  const rows = await call<Record<string, unknown>>("ops_renewals", { p_days: 14 });
  return rows.map((r) => ({
    id: r.id as string,
    orgId: r.org_id as string,
    orgName: (r.org_name as string | null) ?? null,
    planName: (r.plan_name as string | null) ?? null,
    amountCents: r.amount_cents === null ? null : num(r.amount_cents),
    renewsAt: r.renews_at as string,
    status: r.status as string,
    ending: r.ending === true,
  }));
}

// ---------------------------------------------------------------------------
// Pipeline summary
// ---------------------------------------------------------------------------
export type PipelineStage = {
  id: string;
  key: string;
  name: string;
  outcome: "open" | "won" | "lost";
  deals: number;
  valueCents: number;
  unpriced: number;
};

export async function listPipeline(): Promise<PipelineStage[]> {
  const rows = await call<Record<string, unknown>>("ops_pipeline");
  return rows.map((r) => ({
    id: r.stage_id as string,
    key: r.key as string,
    name: r.name as string,
    outcome: r.outcome as PipelineStage["outcome"],
    deals: num(r.deals),
    valueCents: num(r.value_cents),
    unpriced: num(r.unpriced),
  }));
}

// ---------------------------------------------------------------------------
// This week's sessions and calls
// ---------------------------------------------------------------------------
export type Session = {
  id: string;
  orgId: string | null;
  orgName: string | null;
  attendeeName: string;
  bookingType: "clarity_remote" | "clarity_onsite" | "kickoff" | "plan_review";
  startsAt: string;
  endsAt: string;
  status: "held" | "confirmed";
  hostName: string | null;
};

export async function listSessions(): Promise<Session[]> {
  const rows = await call<Record<string, unknown>>("ops_sessions");
  return rows.map((r) => ({
    id: r.id as string,
    orgId: (r.org_id as string | null) ?? null,
    orgName: (r.org_name as string | null) ?? null,
    attendeeName: r.attendee_name as string,
    bookingType: r.booking_type as Session["bookingType"],
    startsAt: r.starts_at as string,
    endsAt: r.ends_at as string,
    status: r.status as Session["status"],
    hostName: (r.host_name as string | null) ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Manager workload (a manager gets only their own row from the database)
// ---------------------------------------------------------------------------
export type Workload = {
  userId: string;
  name: string;
  role: "superadmin" | "admin" | "manager";
  clients: number;
  openDeals: number;
  openDealCents: number;
  waitingApprovals: number;
  overdueApprovals: number;
  sessionsThisWeek: number;
};

export async function listWorkload(): Promise<Workload[]> {
  const rows = await call<Record<string, unknown>>("ops_workload");
  return rows.map((r) => ({
    userId: r.user_id as string,
    name: r.name as string,
    role: r.role as Workload["role"],
    clients: num(r.clients),
    openDeals: num(r.open_deals),
    openDealCents: num(r.open_deal_cents),
    waitingApprovals: num(r.waiting_approvals),
    overdueApprovals: num(r.overdue_approvals),
    sessionsThisWeek: num(r.sessions_this_week),
  }));
}

// ---------------------------------------------------------------------------
// Money collected per month (the line chart on the dashboard)
// ---------------------------------------------------------------------------
// The last 6 New York months, oldest first; this month counts up to now.
export type MoneyMonth = { month: string; collectedCents: number; returnedCents: number };

export async function listMoneyByMonth(months = 6): Promise<MoneyMonth[]> {
  const list = await call<Record<string, unknown>>("ops_money_by_month", { p_months: months });
  return list.map((r) => ({
    month: String(r.month),
    collectedCents: num(r.collected_cents),
    returnedCents: num(r.returned_cents),
  }));
}
