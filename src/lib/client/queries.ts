// Data for the client portal (home, projects, the counts in the menu).
//
// Every function here reads through the signed-in person's own Supabase
// session (the publishable key), so the database's row-level security decides
// what comes back: a client only ever gets rows of their own organization(s).
// The secret key is never used here.
//
// Each function is wrapped in React's cache(), so when the layout and the page
// ask for the same thing during one page load, the database is asked once.
//
// A failed query throws instead of returning nothing: showing "0 approvals"
// when the real answer is unknown would be a made-up number.
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { getViewAs } from "@/lib/view-as/session";

// ---------------------------------------------------------------------------
// Shapes of the rows the pages use (column names as in the database,
// see supabase/migrations/20261208000400_work_approvals_messages_files.sql).
// ---------------------------------------------------------------------------
export type ProjectStatus = "planning" | "in_progress" | "waiting_on_client" | "live" | "done";
export type MilestoneStatus = "upcoming" | "in_progress" | "waiting_on_client" | "done";

export type Org = { id: string; name: string };

export type Milestone = {
  id: string;
  title: string;
  position: number;
  due_date: string | null; // "YYYY-MM-DD"
  status: MilestoneStatus;
  completed_at: string | null; // timestamp
};

export type Project = {
  id: string;
  name: string;
  status: ProjectStatus;
  start_date: string | null;
  due_date: string | null;
  summary: string | null;
  created_at: string;
  milestones: Milestone[];
};

export type ProjectUpdate = { id: string; project_id: string; body: string; created_at: string };

export type FileRow = {
  id: string;
  project_id: string | null;
  name: string;
  size_bytes: number;
  created_at: string;
};

export type Counts = { approvalsWaiting: number; unreadThreads: number };

// Stops with a clear error when the database said no (see the note at the top).
function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Client portal query failed: ${result.error.message}`);
  return result.data as T;
}

// The columns a project card needs, with its milestones in display order.
const PROJECT_COLUMNS =
  "id, name, status, start_date, due_date, summary, created_at, " +
  "milestones:project_milestones(id, title, position, due_date, status, completed_at)";

// Milestones come back in any order from the join; put them in display order.
function sortMilestones(p: Project): Project {
  return { ...p, milestones: [...(p.milestones ?? [])].sort((a, b) => a.position - b.position) };
}

// The signed-in person's database session and user id (read once per page load).
const viewer = cache(async () => {
  const { supabase, claims } = await getAuth();
  return { supabase, userId: (claims?.sub as string | undefined) ?? null };
});

// ---------------------------------------------------------------------------
// Which organization the portal shows
// ---------------------------------------------------------------------------

// The client's organization. A person who belongs to several sees the one
// they joined first (an organization switcher can come later).
// Null when they belong to none yet.
// While a superadmin views as a client, it is the company being viewed.
export const getCurrentOrg = cache(async (): Promise<Org | null> => {
  const viewAs = await getViewAs();
  if (viewAs) return { id: viewAs.orgId, name: viewAs.orgName };
  const { supabase, userId } = await viewer();
  if (!userId) return null;
  const row = must(
    await supabase
      .from("org_members")
      .select("org_id, organizations(id, name)")
      .eq("user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ) as { organizations: Org | null } | null;
  return row?.organizations ?? null;
});

// ---------------------------------------------------------------------------
// Counts for the menu badges and the home page
// ---------------------------------------------------------------------------

export const getCounts = cache(async (orgId: string): Promise<Counts> => {
  const { supabase, userId } = await viewer();
  if (!userId) throw new Error("Client portal query needs a signed-in person");

  // Approvals waiting on the client: status "waiting" with at least one
  // version posted (version 0 means the team has not shown anything yet).
  const approvals = await supabase
    .from("approval_items")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("status", "waiting")
    .gte("current_version", 1);
  if (approvals.error) must(approvals);

  // Unread conversations: for each thread, the newest message written by
  // someone else (the team, the assistant or a system notice) is newer than
  // the time this person last opened the thread (or they never opened it).
  // Internal team notes are hidden from clients by the database itself.
  const threads = must(
    await supabase
      .from("threads")
      .select("id, messages(created_at), thread_reads(last_read_at)")
      .eq("org_id", orgId)
      .or(`author_id.is.null,author_id.neq.${userId}`, { referencedTable: "messages" })
      .order("created_at", { referencedTable: "messages", ascending: false })
      .limit(1, { referencedTable: "messages" })
      .eq("thread_reads.user_id", userId),
  ) as { messages: { created_at: string }[]; thread_reads: { last_read_at: string }[] }[];

  const unreadThreads = threads.filter((t) => {
    const newest = t.messages[0];
    if (!newest) return false;
    const read = t.thread_reads[0];
    return !read || Date.parse(newest.created_at) > Date.parse(read.last_read_at);
  }).length;

  return { approvalsWaiting: approvals.count ?? 0, unreadThreads };
});

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

// All projects of the organization, newest first, each with its milestones.
export const listProjects = cache(async (orgId: string): Promise<Project[]> => {
  const { supabase } = await viewer();
  const rows = must(
    await supabase.from("projects").select(PROJECT_COLUMNS).eq("org_id", orgId).order("created_at", { ascending: false }),
  ) as unknown as Project[];
  return rows.map(sortMilestones);
});

// Ids look like 8-4-4-4-12 hex digits; anything else cannot be a project.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One project with its updates and files. Null when it does not exist OR the
// person may not see it: the database answers both the same way, so a
// client of another company learns nothing about it.
export const getProject = cache(async (id: string) => {
  if (!UUID.test(id)) return null;
  const { supabase } = await viewer();
  const row = must(await supabase.from("projects").select(PROJECT_COLUMNS).eq("id", id).maybeSingle()) as unknown as
    | Project
    | null;
  if (!row) return null;

  const [updates, files] = await Promise.all([
    supabase.from("project_updates").select("id, project_id, body, created_at")
      .eq("project_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.from("files").select("id, project_id, name, size_bytes, created_at")
      .eq("project_id", id).order("created_at", { ascending: false }).limit(100),
  ]);
  return {
    project: sortMilestones(row),
    updates: must(updates) as ProjectUpdate[],
    files: must(files) as FileRow[],
  };
});

// ---------------------------------------------------------------------------
// Home page extras
// ---------------------------------------------------------------------------

// The newest few project updates across the organization.
export const getLatestUpdates = cache(async (orgId: string, limit = 3): Promise<ProjectUpdate[]> => {
  const { supabase } = await viewer();
  return must(
    await supabase.from("project_updates").select("id, project_id, body, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(limit),
  ) as ProjectUpdate[];
});

// The newest few files across the organization.
export const getRecentFiles = cache(async (orgId: string, limit = 5): Promise<FileRow[]> => {
  const { supabase } = await viewer();
  return must(
    await supabase.from("files").select("id, project_id, name, size_bytes, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(limit),
  ) as FileRow[];
});

// The person's display name, for the greeting (null when not set).
// While a superadmin views as a client, it is the name of that company's
// first Owner, so the page reads as the client sees it.
export const getDisplayName = cache(async (): Promise<string | null> => {
  const { supabase, userId: me } = await viewer();
  if (!me) return null;
  let userId = me;
  const viewAs = await getViewAs();
  if (viewAs) {
    const owner = must(
      await supabase.from("org_members").select("user_id").eq("org_id", viewAs.orgId)
        .eq("role", "owner").eq("status", "active").order("created_at", { ascending: true }).limit(1).maybeSingle(),
    ) as { user_id: string } | null;
    if (!owner) return null;
    userId = owner.user_id;
  }
  const row = must(
    await supabase.from("profiles").select("display_name").eq("user_id", userId).maybeSingle(),
  ) as { display_name: string | null } | null;
  return row?.display_name?.trim() || null;
});
