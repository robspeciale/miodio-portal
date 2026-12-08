// Reading the audit log for the team's audit screen and its CSV export.
//
// Everything reads through the signed-in person's own Supabase session, so
// the database decides: only audit.view holders (admins and superadmins,
// after two-factor) get any rows (policy "audit: read", migration
// 20261208000100). Nothing here uses the secret key.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { type AuditFilters, type Cursor, escapeLike, nextDay, olderThan, startOfDayIn } from "./filters";

// The time zone the team reads dates in (same as src/i18n/request.ts).
export const TEAM_TIME_ZONE = "America/New_York";

export type AuditRow = {
  id: number;
  at: string;
  actor_id: string | null;
  actor_email: string | null;
  actor_role: string | null;
  org_id: string | null;
  action: string;
  target_table: string | null;
  target_id: string | null;
  summary: string;
  ip: string | null;
  ip_source: string | null;
  user_agent: string | null;
  details: unknown;
};

const COLUMNS =
  "id, at, actor_id, actor_email, actor_role, org_id, action, target_table, target_id, summary, ip, ip_source, user_agent, details";

// One page of entries, newest first, starting after `cursor` (if given).
// Asks for one extra row to know whether another page follows.
export async function listAuditEntries(filters: AuditFilters, cursor: Cursor | null, size: number) {
  const supabase = await createClient();
  let query = supabase.from("audit_log").select(COLUMNS);
  if (filters.org) query = query.eq("org_id", filters.org);
  if (filters.person) query = query.ilike("actor_email", `%${escapeLike(filters.person)}%`);
  if (filters.action) query = query.like("action", `${escapeLike(filters.action)}%`);
  if (filters.from) query = query.gte("at", startOfDayIn(filters.from, TEAM_TIME_ZONE));
  if (filters.to) query = query.lt("at", startOfDayIn(nextDay(filters.to), TEAM_TIME_ZONE));
  if (cursor) query = query.or(olderThan(cursor));
  const { data, error } = await query
    .order("at", { ascending: false })
    .order("id", { ascending: false })
    .limit(size + 1);
  if (error) throw new Error(`Audit log query failed: ${error.message}`);
  const rows = (data ?? []) as AuditRow[];
  return { rows: rows.slice(0, size), more: rows.length > size };
}

// Names for the ids on a page: team members by user id, companies by id.
// Client people have no row here; the screen shows their email instead.
export async function lookupNames(rows: AuditRow[]) {
  const supabase = await createClient();
  const people = [...new Set(rows.map((r) => r.actor_id).filter((v): v is string => !!v))];
  const orgs = [...new Set(rows.map((r) => r.org_id).filter((v): v is string => !!v))];
  const [staff, companies] = await Promise.all([
    people.length ? supabase.from("staff_members").select("user_id, full_name").in("user_id", people) : null,
    orgs.length ? supabase.from("organizations").select("id, name").in("id", orgs) : null,
  ]);
  return {
    staff: new Map(((staff?.data ?? []) as { user_id: string; full_name: string }[]).map((s) => [s.user_id, s.full_name])),
    orgs: new Map(((companies?.data ?? []) as { id: string; name: string }[]).map((o) => [o.id, o.name])),
  };
}

// Every company, for the company filter (admins read them all).
export async function listCompanies() {
  const supabase = await createClient();
  const { data } = await supabase.from("organizations").select("id, name").order("name").limit(2000);
  return (data ?? []) as { id: string; name: string }[];
}

// Every team member's email, offered as suggestions in the person filter.
export async function listTeamEmails() {
  const supabase = await createClient();
  const { data } = await supabase.from("staff_members").select("email, full_name").order("full_name").limit(500);
  return (data ?? []) as { email: string; full_name: string }[];
}
