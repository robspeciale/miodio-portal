// Data for the Files screen (/files): the company's files grouped by
// project, who added each one, and what the person may do with them.
//
// Every query runs with the signed-in person's own session, so the
// database's row-level security decides what comes back: a client only ever
// gets their own company's files. A failed query throws instead of showing
// an empty list that would look like "no files".
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";

export type FileItem = {
  id: string;
  project_id: string | null;
  name: string;
  size_bytes: number;
  mime_type: string;
  uploaded_by: string | null;
  created_at: string;
};

// One group on the screen: a project (or "no project") and its files.
export type FileGroup = { projectId: string | null; projectName: string | null; files: FileItem[] };

// Who added a file, as the screen shows it:
//   { kind: "person", name }  someone at the client's company (their display name, if set)
//   { kind: "team" }          anyone else: the MioDio team (clients never see a team member's name here)
export type AddedBy = { kind: "person"; name: string | null } | { kind: "team" };

function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Files query failed: ${result.error.message}`);
  return result.data as T;
}

// All files of the organization, newest first, grouped by project. Projects
// keep their newest-first order; files with no project come last.
export async function listFileGroups(orgId: string) {
  const { supabase } = await getAuth();
  const [files, projects, members] = await Promise.all([
    supabase.from("files").select("id, project_id, name, size_bytes, mime_type, uploaded_by, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(500),
    supabase.from("projects").select("id, name").eq("org_id", orgId).order("created_at", { ascending: false }),
    // The company's people, to tell "someone at your company" from "the team".
    supabase.from("org_members").select("user_id").eq("org_id", orgId),
  ]);
  const fileRows = must(files) as FileItem[];
  const projectRows = must(projects) as { id: string; name: string }[];
  const memberIds = new Set((must(members) as { user_id: string }[]).map((m) => m.user_id));

  // Display names of the company's people who added a file.
  const uploaderIds = [...new Set(fileRows.map((f) => f.uploaded_by).filter((id): id is string => !!id && memberIds.has(id)))];
  const names = new Map<string, string | null>();
  if (uploaderIds.length > 0) {
    const profiles = must(await supabase.from("profiles").select("user_id, display_name").in("user_id", uploaderIds)) as
      { user_id: string; display_name: string | null }[];
    for (const p of profiles) names.set(p.user_id, p.display_name?.trim() || null);
  }
  const addedBy = (f: FileItem): AddedBy =>
    f.uploaded_by && memberIds.has(f.uploaded_by) ? { kind: "person", name: names.get(f.uploaded_by) ?? null } : { kind: "team" };

  const groups: FileGroup[] = projectRows
    .map((p) => ({ projectId: p.id, projectName: p.name, files: fileRows.filter((f) => f.project_id === p.id) }))
    .filter((g) => g.files.length > 0);
  const loose = fileRows.filter((f) => !f.project_id);
  if (loose.length > 0) groups.push({ projectId: null, projectName: null, files: loose });

  return {
    groups,
    projects: projectRows,
    addedBy,
    totalBytes: fileRows.reduce((sum, f) => sum + Number(f.size_bytes), 0),
    count: fileRows.length,
  };
}

// What the signed-in person may do with files here. The screen only uses
// this to show or hide buttons; the database checks every action again.
export async function filePermissions(orgId: string) {
  const { claims } = await getAuth();
  const [use, del] = await Promise.all([can("files.use", orgId), can("files.delete", orgId)]);
  return { userId: (claims?.sub as string | undefined) ?? null, canUpload: use, canDeleteAny: del, canDeleteOwn: use };
}
