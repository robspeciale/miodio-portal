// Data for the team screens: the dashboard, the leads list, a lead's page,
// the clients list and one client's workspace.
//
// Every function reads through the signed-in team member's own Supabase
// session (the publishable key), so the database's row-level security
// decides what comes back:
//   * admins and superadmins see every company;
//   * a manager sees the companies assigned to them, plus any lead whose deal
//     they own or whose Strategy Session they host;
//   * nobody on the team sees anything before passing two-factor.
// The secret key is never used here. So a manager's dashboard counts only
// their own clients, without any extra filtering in this file.
//
// Each function is wrapped in React's cache(), so when the layout and the
// page ask for the same thing during one page load, the database is asked once.
// A failed query throws instead of returning nothing: showing "0 approvals"
// when the real answer is unknown would be a made-up number.
//
// Names of companies are looked up in a separate small query (orgInfo below)
// instead of joining tables in one request. That keeps every request simple,
// and a company the person may not open just shows no name.
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import type { Milestone, Project } from "@/lib/client/queries";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// Ids look like 8-4-4-4-12 hex digits; anything else cannot be a row id.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

// Stops with a clear error when the database said no (see the note at the top).
function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Team query failed: ${result.error.message}`);
  return result.data as T;
}

// The signed-in person's database session and user id (read once per page load).
const viewer = cache(async () => {
  const { supabase, claims } = await getAuth();
  return { supabase, userId: (claims?.sub as string | undefined) ?? null };
});

const DAY = 24 * 60 * 60 * 1000;

// Whole days between a moment and now (0 for today).
export const daysSince = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY));

// The newest of several moments (ISO strings compare correctly as text).
const newest = (...values: (string | null | undefined)[]) =>
  values.filter((v): v is string => !!v).sort().at(-1) ?? "";

// ---------------------------------------------------------------------------
// The team and the companies
// ---------------------------------------------------------------------------

export type StaffRole = "superadmin" | "admin" | "manager";
export type StaffMember = { userId: string; name: string; role: StaffRole; active: boolean };

// Every team member (the whole team may read this list), by name.
export const getStaff = cache(async (): Promise<StaffMember[]> => {
  const { supabase } = await viewer();
  const rows = must(
    await supabase.from("staff_members").select("user_id, full_name, role, active").order("full_name"),
  ) as { user_id: string; full_name: string; role: StaffRole; active: boolean }[];
  return rows.map((r) => ({ userId: r.user_id, name: r.full_name, role: r.role, active: r.active }));
});

// The signed-in team member (name and role), or null if not on the team.
export const getMe = cache(async (): Promise<StaffMember | null> => {
  const { userId } = await viewer();
  return (await getStaff()).find((s) => s.userId === userId) ?? null;
});

// The signed-in team member's own photo, or null when they have none.
// A photo is only decoration, so a problem reading it never breaks the page:
// the person then sees their initials.
export const getMyPhoto = cache(async (): Promise<string | null> => {
  const { supabase, userId } = await viewer();
  const { data } = await supabase.from("staff_photos").select("photo").eq("user_id", userId ?? "").maybeSingle();
  return (data as { photo: string } | null)?.photo ?? null;
});

// A quick way to name a team member by id ("" when unknown).
async function staffNames(): Promise<Map<string, string>> {
  return new Map((await getStaff()).map((s) => [s.userId, s.name]));
}

export type OrgStatus = "lead" | "client" | "past";
export type OrgInfo = { name: string; status: OrgStatus };

// Name and status of each company in ids that the person may open.
async function orgInfo(ids: (string | null)[]): Promise<Map<string, OrgInfo>> {
  const unique = [...new Set(ids.filter(isUuid))];
  if (unique.length === 0) return new Map();
  const { supabase } = await viewer();
  const rows = must(await supabase.from("organizations").select("id, name, status").in("id", unique)) as
    { id: string; name: string; status: OrgStatus }[];
  return new Map(rows.map((r) => [r.id, { name: r.name, status: r.status }]));
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

// An approval the team sent that the client has not decided yet.
export type WaitingApproval = {
  id: string;
  orgId: string;
  orgName: string | null;
  title: string;
  version: number;
  sentAt: string; // when the current version was posted
  daysWaiting: number;
};

// Every approval waiting on a client (version 1 or later posted), the one
// waiting longest first.
export const listWaitingApprovals = cache(async (): Promise<WaitingApproval[]> => {
  const { supabase } = await viewer();
  const rows = must(
    await supabase
      .from("approval_items")
      .select("id, org_id, title, current_version, created_at, versions:approval_versions(version, created_at)")
      .eq("status", "waiting")
      .gte("current_version", 1),
  ) as unknown as {
    id: string; org_id: string; title: string; current_version: number; created_at: string;
    versions: { version: number; created_at: string }[];
  }[];
  const orgs = await orgInfo(rows.map((r) => r.org_id));
  return rows
    .map((r) => {
      const sentAt = r.versions.find((v) => v.version === r.current_version)?.created_at ?? r.created_at;
      return {
        id: r.id, orgId: r.org_id, orgName: orgs.get(r.org_id)?.name ?? null, title: r.title,
        version: r.current_version, sentAt, daysWaiting: daysSince(sentAt),
      };
    })
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt));
});

// A conversation whose newest message is from the client and that the
// signed-in team member has not opened since.
export type UnreadThread = {
  id: string;
  orgId: string;
  org: OrgInfo | null;
  subject: string;
  preview: string;
  at: string;
};

export const listUnreadClientThreads = cache(async (): Promise<UnreadThread[]> => {
  const { supabase, userId } = await viewer();
  if (!userId) throw new Error("Team query needs a signed-in person");
  // For each open thread: its newest message that the client can see (team
  // notes are skipped: a note does not answer the client) and this person's
  // own last-read time.
  const rows = must(
    await supabase
      .from("threads")
      .select("id, org_id, subject, messages(body, kind, created_at), thread_reads(user_id, last_read_at)")
      .eq("status", "open")
      .eq("messages.is_internal_note", false)
      .order("created_at", { referencedTable: "messages", ascending: false })
      .limit(1, { referencedTable: "messages" })
      .eq("thread_reads.user_id", userId),
  ) as unknown as {
    id: string; org_id: string; subject: string;
    messages: { body: string; kind: string; created_at: string }[];
    thread_reads: { user_id: string; last_read_at: string }[];
  }[];

  const unread = rows.filter((t) => {
    const last = t.messages[0];
    if (!last || last.kind !== "client") return false;
    const read = t.thread_reads.find((r) => r.user_id === userId);
    return !read || Date.parse(last.created_at) > Date.parse(read.last_read_at);
  });
  const orgs = await orgInfo(unread.map((t) => t.org_id));
  return unread
    .map((t) => ({
      id: t.id, orgId: t.org_id, org: orgs.get(t.org_id) ?? null, subject: t.subject,
      preview: t.messages[0].body, at: t.messages[0].created_at,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
});

export type BookingType = "clarity_remote" | "clarity_onsite" | "kickoff" | "plan_review";
export type BookingStatus = "held" | "confirmed" | "released" | "cancelled";

// A Cal.com booking as the team screens show it.
export type Booking = {
  id: string;
  orgId: string | null;
  orgName: string | null;
  type: BookingType;
  status: BookingStatus;
  startsAt: string;
  attendeeName: string;
  attendeeEmail: string;
  hostName: string | null;
  decidedAt: string | null;
  createdAt: string;
};

const BOOKING_COLUMNS =
  "id, org_id, booking_type, status, starts_at, attendee_name, attendee_email, host_name, decided_at, created_at";
type BookingRow = {
  id: string; org_id: string | null; booking_type: BookingType; status: BookingStatus; starts_at: string;
  attendee_name: string; attendee_email: string; host_name: string | null; decided_at: string | null; created_at: string;
};
const toBooking = (r: BookingRow, orgs: Map<string, OrgInfo>): Booking => ({
  id: r.id, orgId: r.org_id, orgName: r.org_id ? orgs.get(r.org_id)?.name ?? null : null, type: r.booking_type,
  status: r.status, startsAt: r.starts_at, attendeeName: r.attendee_name, attendeeEmail: r.attendee_email,
  hostName: r.host_name, decidedAt: r.decided_at, createdAt: r.created_at,
});

// Held Strategy Sessions: the team must send the payment link by hand and
// then confirm or decline (stage 1 has no timer). Soonest first.
export const listHeldSessions = cache(async (): Promise<Booking[]> => {
  const { supabase } = await viewer();
  const rows = must(
    await supabase.from("bookings").select(BOOKING_COLUMNS)
      .eq("status", "held").in("booking_type", ["clarity_remote", "clarity_onsite"]).order("starts_at"),
  ) as BookingRow[];
  const orgs = await orgInfo(rows.map((r) => r.org_id));
  return rows.map((r) => toBooking(r, orgs));
});

// One line in the dashboard's "Recent activity" feed. "kind" picks the
// sentence (messages/en.json team.activity.*); the page builds the link.
export type ActivityItem = {
  at: string;
  kind: "approved" | "changes_requested" | "clientMessage" | "booking";
  orgId: string | null;
  org: OrgInfo | null;
  subject: string; // the approval's title, the thread's subject or the attendee's name
};

// The newest client decisions, client messages and Cal.com bookings, mixed
// and newest first. Built from the work itself (not the audit log), so every
// team member sees the activity of the clients they work on.
export const listRecentActivity = cache(async (limit = 10): Promise<ActivityItem[]> => {
  const { supabase } = await viewer();
  const [decisions, messages, bookings] = await Promise.all([
    supabase.from("approval_decisions").select("org_id, decision, decided_at, item:approval_items(title)")
      .order("decided_at", { ascending: false }).limit(limit),
    supabase.from("messages").select("org_id, created_at, thread:threads(subject)")
      .eq("kind", "client").order("created_at", { ascending: false }).limit(limit),
    supabase.from("bookings").select("org_id, attendee_name, created_at")
      .order("created_at", { ascending: false }).limit(limit),
  ]);
  const d = must(decisions) as unknown as
    { org_id: string; decision: "approved" | "changes_requested"; decided_at: string; item: { title: string } | null }[];
  const m = must(messages) as unknown as { org_id: string; created_at: string; thread: { subject: string } | null }[];
  const b = must(bookings) as { org_id: string | null; attendee_name: string; created_at: string }[];

  const items: Omit<ActivityItem, "org">[] = [
    ...d.map((r) => ({ at: r.decided_at, kind: r.decision, orgId: r.org_id, subject: r.item?.title ?? "" })),
    ...m.map((r) => ({ at: r.created_at, kind: "clientMessage" as const, orgId: r.org_id, subject: r.thread?.subject ?? "" })),
    ...b.map((r) => ({ at: r.created_at, kind: "booking" as const, orgId: r.org_id, subject: r.attendee_name })),
  ].sort((x, y) => y.at.localeCompare(x.at)).slice(0, limit);
  const orgs = await orgInfo(items.map((i) => i.orgId));
  return items.map((i) => ({ ...i, org: i.orgId ? orgs.get(i.orgId) ?? null : null }));
});

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------

export type Stage = { id: string; key: string; name: string; outcome: "open" | "won" | "lost"; position: number };

// The CRM columns in order (the whole team reads them).
export const getStages = cache(async (): Promise<Stage[]> => {
  const { supabase } = await viewer();
  return must(await supabase.from("pipeline_stages").select("id, key, name, outcome, position").order("position")) as Stage[];
});

export type DealSource =
  | "site_chat" | "calculator" | "toolkit" | "newsletter" | "exit_offer" | "referral" | "new_work_request" | "manual" | "signup";

export type Deal = {
  id: string;
  orgId: string;
  title: string;
  source: DealSource;
  stage: Stage | null;
  ownerName: string | null;
  nextStep: string | null;
  createdAt: string;
};

const DEAL_COLUMNS = "id, org_id, title, source, stage_id, owner_id, next_step, created_at";
type DealRow = {
  id: string; org_id: string; title: string; source: DealSource; stage_id: string; owner_id: string | null;
  next_step: string | null; created_at: string;
};

// One row of the leads list.
export type LeadRow = {
  orgId: string;
  name: string;
  deal: Deal | null;       // the lead's main deal: its newest open one
  booking: Booking | null; // the next live booking, else the newest one
  lastActivity: string;
  createdAt: string;
};

// Picks the main deal: an open one first, then the newest.
function mainDeal(deals: Deal[]): Deal | null {
  return [...deals].sort((a, b) =>
    Number(b.stage?.outcome === "open") - Number(a.stage?.outcome === "open") || b.createdAt.localeCompare(a.createdAt),
  )[0] ?? null;
}

// Picks the booking to show: a held or confirmed one first (soonest), then the newest.
function mainBooking(bookings: Booking[]): Booking | null {
  const live = bookings.filter((b) => b.status === "held" || b.status === "confirmed")
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return live[0] ?? [...bookings].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

// Every lead company the person works on: companies still marked "lead", and
// lead deals whose company the person may not open (a manager who owns the
// deal or hosts its session). Most recent activity first.
// (The full pipeline board is stage 3; this is the simple stage 1 list.)
export const listLeads = cache(async (): Promise<LeadRow[]> => {
  const { supabase } = await viewer();
  const [dealsRes, leadOrgsRes, stages, names] = await Promise.all([
    supabase.from("deals").select(DEAL_COLUMNS).eq("kind", "lead"),
    supabase.from("organizations").select("id, name, status, created_at, last_activity_at").eq("status", "lead"),
    getStages(),
    staffNames(),
  ]);
  const dealRows = must(dealsRes) as DealRow[];
  type OrgRow = { id: string; name: string; status: OrgStatus; created_at: string; last_activity_at: string };
  const orgs = new Map((must(leadOrgsRes) as OrgRow[]).map((o) => [o.id, o]));

  // Deals of companies not in the list above: either a lead the person may
  // not open (kept, named after the deal), or a company that is now a client
  // or past (left out: it is no longer a lead).
  const others = [...new Set(dealRows.map((d) => d.org_id).filter((id) => !orgs.has(id)))];
  const otherInfo = await orgInfo(others);
  const leadIds = [...orgs.keys(), ...others.filter((id) => !otherInfo.has(id))];
  if (leadIds.length === 0) return [];

  const [bookingsRes, activityRes] = await Promise.all([
    supabase.from("bookings").select(BOOKING_COLUMNS).in("org_id", leadIds),
    supabase.from("crm_activities").select("org_id, created_at").in("org_id", leadIds)
      .order("created_at", { ascending: false }).limit(2000),
  ]);
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const deals = dealRows.map((r) => toDeal(r, stageById, names));
  const orgNames = new Map([...orgs.values()].map((o) => [o.id, { name: o.name, status: o.status }]));
  const bookings = (must(bookingsRes) as BookingRow[]).map((r) => toBooking(r, orgNames));
  const activity = must(activityRes) as { org_id: string; created_at: string }[];

  return leadIds
    .map((orgId) => {
      const org = orgs.get(orgId);
      const own = deals.filter((d) => d.orgId === orgId);
      const deal = mainDeal(own);
      const booking = mainBooking(bookings.filter((b) => b.orgId === orgId));
      const createdAt = org?.created_at ?? own.map((d) => d.createdAt).sort()[0] ?? "";
      return {
        orgId,
        name: org?.name ?? deal?.title ?? "",
        deal,
        booking,
        createdAt,
        lastActivity: newest(
          org?.last_activity_at, createdAt, booking?.createdAt, booking?.decidedAt,
          activity.find((a) => a.org_id === orgId)?.created_at,
        ),
      };
    })
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
});

function toDeal(r: DealRow, stages: Map<string, Stage>, names: Map<string, string>): Deal {
  return {
    id: r.id, orgId: r.org_id, title: r.title, source: r.source, stage: stages.get(r.stage_id) ?? null,
    ownerName: r.owner_id ? names.get(r.owner_id) ?? null : null, nextStep: r.next_step, createdAt: r.created_at,
  };
}

// One recommendation on a Live plan: an offer key and the reason for it.
export type PlanOffer = { offer: string; reason: string | null };

export type LeadActivity = {
  id: string;
  kind: "note" | "call" | "email" | "stage_change";
  body: string | null;
  fromStage: string | null;
  toStage: string | null;
  authorName: string | null;
  createdAt: string;
};

export type LeadDetail = {
  orgId: string;
  name: string;
  status: OrgStatus | null; // null: the person may not open the company itself
  createdAt: string | null;
  deals: Deal[];
  mainDeal: Deal | null;
  plan: { recommendations: PlanOffer[]; alternatives: PlanOffer[]; picks: string[]; updatedAt: string } | null;
  budget: { low: number | null; high: number | null } | null; // whole dollars, from the site chat
  bookings: Booking[];
  activities: LeadActivity[];
};

// Reads the plan's lists, which are stored as JSON, defensively.
function offers(value: unknown): PlanOffer[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is { offer: unknown; reason?: unknown } => !!v && typeof v === "object" && "offer" in v)
    .filter((v) => typeof v.offer === "string")
    .map((v) => ({ offer: v.offer as string, reason: typeof v.reason === "string" ? v.reason : null }));
}

// The budget range from the chat, stored as cents like "[300000,600000)".
// An empty side means "no limit" on that side.
function budget(range: string | null): LeadDetail["budget"] {
  const m = range?.match(/^[[(](\d*),(\d*)[\])]$/);
  if (!m || (!m[1] && !m[2])) return null;
  return { low: m[1] ? Math.round(Number(m[1]) / 100) : null, high: m[2] ? Math.round(Number(m[2]) / 100) : null };
}

// One lead's page: the company, its deals, the saved Live plan, the
// bookings and the deal activity timeline. Null when the person works on
// none of it (the database shows them nothing).
export const getLead = cache(async (orgId: string): Promise<LeadDetail | null> => {
  if (!isUuid(orgId)) return null;
  const { supabase } = await viewer();
  const [orgRes, dealsRes, planRes, intakeRes, bookingsRes, activityRes, stages, names] = await Promise.all([
    supabase.from("organizations").select("id, name, status, created_at").eq("id", orgId).maybeSingle(),
    supabase.from("deals").select(DEAL_COLUMNS).eq("org_id", orgId).order("created_at", { ascending: false }),
    supabase.from("live_plans").select("recommendations, alternatives, picks, updated_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(1),
    supabase.from("intake_sessions").select("budget_range")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(1),
    supabase.from("bookings").select(BOOKING_COLUMNS).eq("org_id", orgId).order("starts_at", { ascending: false }),
    supabase.from("crm_activities").select("id, kind, body, from_stage_id, to_stage_id, author_id, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(100),
    getStages(),
    staffNames(),
  ]);
  const org = must(orgRes) as { id: string; name: string; status: OrgStatus; created_at: string } | null;
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const deals = (must(dealsRes) as DealRow[]).map((r) => toDeal(r, stageById, names));
  if (!org && deals.length === 0) return null;

  const plan = (must(planRes) as { recommendations: unknown; alternatives: unknown; picks: unknown; updated_at: string }[])[0];
  const intake = (must(intakeRes) as { budget_range: string | null }[])[0];
  const orgNames = new Map(org ? [[org.id, { name: org.name, status: org.status }]] : []);
  type ActivityRow = {
    id: string; kind: LeadActivity["kind"]; body: string | null; from_stage_id: string | null;
    to_stage_id: string | null; author_id: string | null; created_at: string;
  };
  const deal = mainDeal(deals);

  return {
    orgId,
    name: org?.name ?? deal?.title ?? "",
    status: org?.status ?? null,
    createdAt: org?.created_at ?? null,
    deals,
    mainDeal: deal,
    plan: plan ? {
      recommendations: offers(plan.recommendations),
      alternatives: offers(plan.alternatives),
      picks: Array.isArray(plan.picks) ? plan.picks.filter((p): p is string => typeof p === "string") : [],
      updatedAt: plan.updated_at,
    } : null,
    budget: budget(intake?.budget_range ?? null),
    bookings: (must(bookingsRes) as BookingRow[]).map((r) => toBooking(r, orgNames)),
    activities: (must(activityRes) as ActivityRow[]).map((a) => ({
      id: a.id, kind: a.kind, body: a.body, createdAt: a.created_at,
      fromStage: a.from_stage_id ? stageById.get(a.from_stage_id)?.name ?? null : null,
      toStage: a.to_stage_id ? stageById.get(a.to_stage_id)?.name ?? null : null,
      authorName: a.author_id ? names.get(a.author_id) ?? null : null,
    })),
  };
});

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

export type ClientRow = {
  id: string;
  name: string;
  status: OrgStatus;
  createdAt: string;
  managers: string[];
  activeProjects: number;
  approvalsWaiting: number;
};

// Every client company the person may open (current ones first, then past
// ones), with its managers, unfinished projects and approvals waiting.
export const listClients = cache(async (): Promise<ClientRow[]> => {
  const { supabase } = await viewer();
  const orgs = must(
    await supabase.from("organizations").select("id, name, status, created_at").in("status", ["client", "past"]).order("name"),
  ) as { id: string; name: string; status: OrgStatus; created_at: string }[];
  if (orgs.length === 0) return [];
  const ids = orgs.map((o) => o.id);
  const [assignRes, projectsRes, approvalsRes, names] = await Promise.all([
    supabase.from("org_assignments").select("org_id, staff_user_id").in("org_id", ids),
    supabase.from("projects").select("org_id, status").in("org_id", ids),
    supabase.from("approval_items").select("org_id").in("org_id", ids).eq("status", "waiting").gte("current_version", 1),
    staffNames(),
  ]);
  const assignments = must(assignRes) as { org_id: string; staff_user_id: string }[];
  const projects = must(projectsRes) as { org_id: string; status: string }[];
  const approvals = must(approvalsRes) as { org_id: string }[];
  return orgs
    .map((o) => ({
      id: o.id, name: o.name, status: o.status, createdAt: o.created_at,
      managers: assignments.filter((a) => a.org_id === o.id).map((a) => names.get(a.staff_user_id) ?? "").filter(Boolean),
      activeProjects: projects.filter((p) => p.org_id === o.id && p.status !== "done").length,
      approvalsWaiting: approvals.filter((a) => a.org_id === o.id).length,
    }))
    .sort((a, b) => Number(a.status === "past") - Number(b.status === "past"));
});

export type Member = { userId: string; name: string | null; email: string | null; role: "owner" | "member"; since: string };

export type Invitation = {
  id: string;
  email: string;
  role: "owner" | "member";
  fullName: string | null;
  createdAt: string;
  expiresAt: string;
  sentVia: string | null;
  state: "open" | "expired" | "accepted" | "revoked";
};

export type ApprovalItem = {
  id: string;
  projectId: string | null;
  title: string;
  type: "design" | "copy" | "document" | "automation" | "other";
  status: "waiting" | "approved" | "changes_requested" | "withdrawn";
  dueDate: string | null;
  version: number;
  createdAt: string;
};

export type Update = { id: string; projectId: string; body: string; authorName: string | null; createdAt: string };

export type Workspace = {
  org: { id: string; name: string; status: OrgStatus; createdAt: string; requireTwoFactor: boolean; workEndedAt: string | null };
  managers: StaffMember[];  // assigned to this company
  staff: StaffMember[];     // the whole active team, to pick a manager from
  members: Member[];
  invitations: Invitation[];
  projects: Project[];
  updates: Update[];
  approvals: ApprovalItem[];
  // What the signed-in person may do here (the database checks again on every change).
  may: {
    manageProjects: boolean;   // projects.manage
    requestApprovals: boolean; // approvals.request
    manageMembers: boolean;    // org.manage_members (invitations)
    editCompany: boolean;      // org.settings
    manageClients: boolean;    // clients.manage (managers, archive)
    viewAs: boolean;           // impersonate.view_as
  };
};

// The columns a project card needs, with its milestones (same shape as the
// client screens, see src/lib/client/queries.ts).
const PROJECT_COLUMNS =
  "id, name, status, start_date, due_date, summary, created_at, " +
  "milestones:project_milestones(id, title, position, due_date, status, completed_at)";

// One client's workspace. Null when the company does not exist or the
// person may not open it (the database answers both the same way).
export const getWorkspace = cache(async (orgId: string): Promise<Workspace | null> => {
  if (!isUuid(orgId)) return null;
  const { supabase } = await viewer();
  const org = must(
    await supabase.from("organizations").select("id, name, status, created_at, require_two_factor, work_ended_at")
      .eq("id", orgId).maybeSingle(),
  ) as { id: string; name: string; status: OrgStatus; created_at: string; require_two_factor: boolean; work_ended_at: string | null } | null;
  if (!org) return null;

  const [membersRes, invitesRes, assignRes, projectsRes, updatesRes, approvalsRes, staff, ...may] = await Promise.all([
    supabase.from("org_members").select("user_id, role, created_at").eq("org_id", orgId).eq("status", "active").order("created_at"),
    supabase.from("invitations")
      .select("id, email, client_role, full_name, created_at, expires_at, sent_via, accepted_at, accepted_by, revoked_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }),
    supabase.from("org_assignments").select("staff_user_id").eq("org_id", orgId),
    supabase.from("projects").select(PROJECT_COLUMNS).eq("org_id", orgId).order("created_at", { ascending: false }),
    supabase.from("project_updates").select("id, project_id, body, author_id, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(30),
    supabase.from("approval_items").select("id, project_id, title, type, status, due_date, current_version, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(50),
    getStaff(),
    can("projects.manage", orgId),
    can("approvals.request", orgId),
    can("org.manage_members", orgId),
    can("org.settings", orgId),
    can("clients.manage"),
    can("impersonate.view_as"),
  ]);

  const memberRows = must(membersRes) as { user_id: string; role: "owner" | "member"; created_at: string }[];
  type InviteRow = {
    id: string; email: string; client_role: "owner" | "member"; full_name: string | null; created_at: string;
    expires_at: string; sent_via: string | null; accepted_at: string | null; accepted_by: string | null; revoked_at: string | null;
  };
  const inviteRows = must(invitesRes) as InviteRow[];
  const profiles = memberRows.length === 0 ? [] : must(
    await supabase.from("profiles").select("user_id, display_name").in("user_id", memberRows.map((m) => m.user_id)),
  ) as { user_id: string; display_name: string | null }[];
  const names = new Map(staff.map((s) => [s.userId, s.name]));
  const assigned = new Set((must(assignRes) as { staff_user_id: string }[]).map((a) => a.staff_user_id));
  const now = Date.now();
  const [manageProjects, requestApprovals, manageMembers, editCompany, manageClients, viewAs] = may;

  return {
    org: {
      id: org.id, name: org.name, status: org.status, createdAt: org.created_at,
      requireTwoFactor: org.require_two_factor, workEndedAt: org.work_ended_at,
    },
    managers: staff.filter((s) => assigned.has(s.userId)),
    staff: staff.filter((s) => s.active),
    members: memberRows.map((m) => ({
      userId: m.user_id,
      role: m.role,
      since: m.created_at,
      name: profiles.find((p) => p.user_id === m.user_id)?.display_name?.trim() || null,
      // The team cannot read sign-in emails; the invitation they accepted names it.
      email: inviteRows.find((i) => i.accepted_by === m.user_id)?.email ?? null,
    })),
    invitations: inviteRows.map((i) => ({
      id: i.id, email: i.email, role: i.client_role, fullName: i.full_name, createdAt: i.created_at,
      expiresAt: i.expires_at, sentVia: i.sent_via,
      state: i.accepted_at ? "accepted" : i.revoked_at ? "revoked" : Date.parse(i.expires_at) <= now ? "expired" : "open",
    })),
    projects: (must(projectsRes) as unknown as Project[]).map((p) => ({
      ...p, milestones: [...(p.milestones ?? [])].sort((a: Milestone, b: Milestone) => a.position - b.position),
    })),
    updates: (must(updatesRes) as { id: string; project_id: string; body: string; author_id: string | null; created_at: string }[])
      .map((u) => ({
        id: u.id, projectId: u.project_id, body: u.body, createdAt: u.created_at,
        authorName: u.author_id ? names.get(u.author_id) ?? null : null,
      })),
    approvals: (must(approvalsRes) as {
      id: string; project_id: string | null; title: string; type: ApprovalItem["type"]; status: ApprovalItem["status"];
      due_date: string | null; current_version: number; created_at: string;
    }[]).map((a) => ({
      id: a.id, projectId: a.project_id, title: a.title, type: a.type, status: a.status, dueDate: a.due_date,
      version: a.current_version, createdAt: a.created_at,
    })),
    may: { manageProjects, requestApprovals, manageMembers, editCompany, manageClients, viewAs },
  };
});
