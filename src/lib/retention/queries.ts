// Reading for the Data retention screen (/team/data-retention) and the
// export panel on Files. Every query runs with the signed-in person's own
// token, so row-level security decides what comes back: the retention
// tables only for retention.manage (superadmins), exports only for
// data.export on that company.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { RETENTION_CLASSES, type RetentionClass } from "./notices";

export type Period = { class: RetentionClass; days: number | null; next: { days: number; from: string } | null };
export type NoticeRow = { id: string; org_id: string; org_name: string | null; class: string; status: string; due_at: string;
  delete_after: string; sent_at: string | null; early: boolean; done_at: string | null;
  // The saved login's name, when the warning is about one login.
  item_name: string | null; counts: Record<string, number> };
// A hold is on a company (org_id) or on a referrer (referrer_id), never both.
export type HoldRow = { org_id: string | null; referrer_id: string | null; reason: string; set_at: string; name: string | null;
  // The superadmin who set it, or null when that account is gone.
  set_by_name: string | null };
export type ReferrerOption = { id: string; name: string };
export type RunRow = { id: string; started_at: string; finished_at: string | null; trigger: string; status: string;
  notices: number; counts: Record<string, number>; errors: { step: string; code: string }[] };
export type ExportRow = { id: string; org_id: string; status: string; created_at: string; expires_at: string; size_bytes: number | null };

// The period in force for each class, and a change waiting to take effect.
export async function listPeriods(now = new Date()): Promise<Period[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("retention_settings").select("class, days, effective_from, created_at")
    .order("effective_from", { ascending: false }).order("created_at", { ascending: false });
  const rows = (data ?? []) as { class: string; days: number; effective_from: string }[];
  return RETENTION_CLASSES.map((c) => {
    const mine = rows.filter((r) => r.class === c);
    const current = mine.find((r) => new Date(r.effective_from) <= now);
    const next = mine.find((r) => new Date(r.effective_from) > now);
    return { class: c, days: current?.days ?? null, next: next ? { days: next.days, from: next.effective_from } : null };
  });
}

// Warnings still counting down, and the latest finished ones.
export async function listNotices(): Promise<{ pending: NoticeRow[]; recent: NoticeRow[] }> {
  const supabase = await createClient();
  const cols = "id, org_id, org_name, class, status, due_at, delete_after, sent_at, early, done_at, item_name, counts";
  const [pending, recent] = await Promise.all([
    supabase.from("retention_notices").select(cols).eq("status", "pending").order("delete_after").limit(100),
    supabase.from("retention_notices").select(cols).eq("status", "done").order("done_at", { ascending: false }).limit(10),
  ]);
  return { pending: (pending.data ?? []) as NoticeRow[], recent: (recent.data ?? []) as NoticeRow[] };
}

// Clients and referrers on hold, with their names.
export async function listHolds(): Promise<HoldRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("retention_holds").select("org_id, referrer_id, reason, set_at, set_by").order("set_at", { ascending: false });
  const holds = (data ?? []) as (Omit<HoldRow, "name" | "set_by_name"> & { set_by: string | null })[];
  const [staff, names, referrers] = await Promise.all([
    supabase.from("staff_members").select("user_id, full_name").in("user_id", holds.flatMap((h) => (h.set_by ? [h.set_by] : []))),
    orgNames(holds.flatMap((h) => (h.org_id ? [h.org_id] : []))),
    listReferrers(),
  ]);
  const refNames = new Map(referrers.map((r) => [r.id, r.name]));
  const people = new Map(((staff.data ?? []) as { user_id: string; full_name: string | null }[]).map((s) => [s.user_id, s.full_name]));
  return holds.map(({ set_by, ...h }) => ({ ...h, set_by_name: people.get(set_by ?? "") ?? null, name: (h.org_id ? names.get(h.org_id) : refNames.get(h.referrer_id ?? "")) ?? null }));
}

// Every referrer (partners and client companies' referral programs), for
// the referrer hold picker. A partner shows its brand name; a client
// company its company name. Staff read referrers (row-level security).
export async function listReferrers(): Promise<ReferrerOption[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("referrers").select("id, type, brand_name, org_id").order("created_at").limit(1000);
  const rows = (data ?? []) as { id: string; type: string; brand_name: string | null; org_id: string | null }[];
  const names = await orgNames(rows.flatMap((r) => (r.org_id ? [r.org_id] : [])));
  // No brand and no company: the first 8 characters of the id tell partners apart.
  return rows.map((r) => ({ id: r.id, name: r.brand_name ?? (r.org_id ? names.get(r.org_id) : null) ?? `${r.type} ${r.id.slice(0, 8)}` }));
}

// The last few runs, newest first.
export async function listRuns(limit = 5): Promise<RunRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("retention_runs").select("id, started_at, finished_at, trigger, status, notices, counts, errors")
    .order("started_at", { ascending: false }).limit(limit);
  return (data ?? []) as RunRow[];
}

// Is deletion paused? (Staff read the settings table.)
export async function isPaused(): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.from("settings").select("value").eq("key", "retention").maybeSingle();
  return (data as { value?: { paused?: boolean } } | null)?.value?.paused === true;
}

// The clean-up of website chats with no account: is it on, and what
// would the next run delete? Counts only (see migration 20270102102000).
// Null when the count could not be read.
export type ChatCleanup = { on: boolean; to_delete: number; with_contact: number; oldest: string | null; kept_old: number };
export async function chatCleanup(): Promise<ChatCleanup | null> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("retention_chat_cleanup_preview");
  return (data as ChatCleanup | null) ?? null;
}

// The days MioDio's tax returns were filed, newest year first.
export type TaxFiling = { tax_year: number; filed_on: string };
export async function listTaxFilings(): Promise<TaxFiling[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("tax_filings").select("tax_year, filed_on").order("tax_year", { ascending: false });
  return (data ?? []) as TaxFiling[];
}

// Clients whose work has ended and who have business records, with the
// dates the 7 years are counted from. due_at is null while the filing date
// of that tax year is missing: those records are never deleted.
export type RecordsRow = { org_id: string; org_name: string; work_ended_at: string; last_payment_at: string | null;
  tax_year: number; filed_on: string | null; due_at: string | null };
export async function recordsOverview(): Promise<RecordsRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("retention_records_overview");
  return (data ?? []) as RecordsRow[];
}

// Every company the person can see, for the hold, early-deletion and export pickers.
export async function listCompanies(): Promise<{ id: string; name: string; status: string }[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("organizations").select("id, name, status").order("name").limit(1000);
  return (data ?? []) as { id: string; name: string; status: string }[];
}

async function orgNames(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const supabase = await createClient();
  const { data } = await supabase.from("organizations").select("id, name").in("id", ids);
  return new Map(((data ?? []) as { id: string; name: string }[]).map((o) => [o.id, o.name]));
}

// Recent exports the person may download (data.export decides which).
export async function listExports(orgId?: string): Promise<ExportRow[]> {
  const supabase = await createClient();
  let query = supabase.from("data_exports").select("id, org_id, status, created_at, expires_at, size_bytes")
    .order("created_at", { ascending: false }).limit(10);
  if (orgId) query = query.eq("org_id", orgId);
  const { data } = await query;
  return (data ?? []) as ExportRow[];
}
