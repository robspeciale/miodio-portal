"use server";
// Server actions for the team screens: confirming or declining a held
// Strategy Session, notes on a lead, creating and archiving client companies,
// managers, invitations, projects, milestones, updates and approval items.
//
// How every action works:
//   1. Read and check the form (ids must be ids, text within its limits).
//   2. Ask the database whether the signed-in person holds the permission
//      (src/lib/auth/permissions.ts). The database checks AGAIN when the row
//      is written, through its row-level security and its own functions,
//      so these early checks only give a clearer message.
//   3. Write, through the person's own session (never the secret key), so
//      the database records THEIR name in the audit log.
//   4. Go back to the page with a short message key in the address
//      (?ok=... or ?error=...). The words live in messages/en.json under
//      team.notices. The page to go back to is always built here from ids,
//      never taken from the form, so a form cannot send anyone elsewhere.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { archiveOrganization } from "@/lib/vault/service";
import { createInvitation, revokeInvitation, type InviteState } from "@/lib/invitations/actions";
import { alertAfter } from "@/lib/alerts/dispatch";
import { isUuid } from "./queries";
import { ERROR_KEYS, OK_KEYS, type ErrorKey, type OkKey } from "./notices";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// A trimmed text field ("" when missing).
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// A calendar day "YYYY-MM-DD", or null when left empty. Anything else is refused.
function dateField(form: FormData, name: string): string | null | false {
  const value = text(form, name);
  if (!value) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : false;
}

const LEADS = "/team/leads";
const leadPath = (orgId: string) => `${LEADS}/${orgId}`;
const clientPath = (orgId: string) => `/team/clients/${orgId}`;

// Goes back to a page with a message. redirect() ends the action here.
function back(path: string, notice: { ok?: OkKey; error?: ErrorKey } = {}): never {
  const query = new URLSearchParams();
  if (notice.ok && OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  redirect(query.size ? `${path}?${query}` : path);
}

// Turns a database refusal into a message key. Postgres error codes:
// 42501 not allowed, 23514 a rule on the data, 23505 already exists,
// 22P02/22023/22001 a value of the wrong shape or too long.
function errorFor(error: { code?: string } | null): ErrorKey {
  switch (error?.code) {
    case "42501": return "notAllowed";
    case "23514": return "invalid";
    case "23505": return "alreadyIn";
    case "22P02": case "22023": case "22001": case "22007": case "22008": return "invalid";
  }
  return "generic";
}

// The signed-in person's database session and id.
async function session() {
  const { supabase, claims } = await getAuth();
  return { supabase, userId: (claims?.sub as string | undefined) ?? null };
}

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------

// Confirm or decline a held Strategy Session (stage 1: by hand, after the
// team sent the payment link). Form: booking, decision ("confirm" or
// "decline"), org (the lead, for the way back; may be empty).
// The database function public.decide_held_booking checks crm.manage for
// that lead (or that the person owns its deal or hosts the session), that
// the booking is still held, and writes the audit entry.
export async function decideBooking(form: FormData) {
  const bookingId = text(form, "booking");
  const decision = text(form, "decision");
  const orgId = text(form, "org");
  const path = isUuid(orgId) ? leadPath(orgId) : LEADS;
  if (!isUuid(bookingId) || (decision !== "confirm" && decision !== "decline")) back(path, { error: "invalid" });
  if (!(await can("crm.manage"))) back(path, { error: "notAllowed" });

  const { supabase } = await session();
  const { error } = await supabase.rpc("decide_held_booking", { p_booking: bookingId, p_decision: decision });
  // 23514 here means the booking was no longer held (someone else decided first).
  if (error) back(path, { error: error.code === "23514" ? "notHeld" : errorFor(error) });
  // A confirmed session: its host now hears that the lead's brief is ready.
  if (decision === "confirm" && isUuid(orgId)) alertAfter({ type: "leadBrief", orgId });
  back(path, { ok: decision === "confirm" ? "bookingConfirmed" : "bookingDeclined" });
}

// Add a note to a lead's deal. Form: org, deal, body.
// The database lets anyone who can see the deal add a note under their own name.
export async function addLeadNote(form: FormData) {
  const orgId = text(form, "org");
  const dealId = text(form, "deal");
  const body = text(form, "body");
  if (!isUuid(orgId)) back(LEADS, { error: "invalid" });
  if (!isUuid(dealId) || !body || body.length > 5000) back(leadPath(orgId), { error: "invalid" });
  if (!(await can("crm.manage"))) back(leadPath(orgId), { error: "notAllowed" });

  const { supabase, userId } = await session();
  const { error } = await supabase.from("crm_activities")
    .insert({ deal_id: dealId, org_id: orgId, kind: "note", body, author_id: userId });
  if (error) back(leadPath(orgId), { error: errorFor(error) });
  back(leadPath(orgId), { ok: "noteAdded" });
}

// ---------------------------------------------------------------------------
// Client companies
// ---------------------------------------------------------------------------

// Sends a company invitation through the existing invitation action
// (src/lib/invitations/actions.ts), and turns its answer into our message keys.
async function invite(orgId: string, email: string, role: string, fullName: string) {
  const form = new FormData();
  form.set("org_id", orgId);
  form.set("email", email);
  form.set("role", role);
  if (fullName) form.set("full_name", fullName);
  const result: InviteState = await createInvitation({}, form);
  if (result.error) {
    const map: Partial<Record<NonNullable<InviteState["error"]>, ErrorKey>> = {
      notAllowed: "notAllowed", alreadyIn: "alreadyIn", invalid: "invalidEmail",
    };
    return { error: map[result.error] ?? "generic" } as const;
  }
  if (result.sent === "skipped_no_key") return { ok: "inviteSavedNoEmail" } as const;
  if (result.sent === "failed") return { error: "inviteEmailFailed" } as const;
  return { ok: "inviteSent" } as const;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Create a new client company with its first Owner invitation and,
// optionally, its manager. Form: name, owner_email, owner_name, manager.
// Needs clients.manage (admins and superadmins). Then opens the new workspace.
export async function createClientCompany(form: FormData) {
  const name = text(form, "name");
  const ownerEmail = text(form, "owner_email").toLowerCase();
  const ownerName = text(form, "owner_name");
  const managerId = text(form, "manager");
  if (!name || name.length > 200 || !EMAIL.test(ownerEmail) || ownerEmail.length > 254 || ownerName.length > 120
      || (managerId && !isUuid(managerId))) {
    back("/team/clients", { error: "invalid" });
  }
  if (!(await can("clients.manage"))) back("/team/clients", { error: "notAllowed" });

  const { supabase } = await session();
  const { data, error } = await supabase.from("organizations").insert({ name, status: "client" }).select("id").single();
  if (error || !data) back("/team/clients", { error: errorFor(error) });
  const orgId = (data as { id: string }).id;

  // The manager (if one was picked) and the Owner's invitation. The company
  // exists by now, so a problem with either is shown on its new workspace,
  // where it can be fixed by trying again.
  let problem: ErrorKey | undefined;
  if (managerId) {
    const assigned = await supabase.from("org_assignments").insert({ org_id: orgId, staff_user_id: managerId });
    if (assigned.error) problem = errorFor(assigned.error);
  }
  const sent = await invite(orgId, ownerEmail, "owner", ownerName);
  if ("error" in sent) problem ??= sent.error;
  back(clientPath(orgId), { ok: "clientCreated", error: problem });
}

// Rename a company. Form: org, name. Needs org.settings for it.
export async function renameCompany(form: FormData) {
  const orgId = text(form, "org");
  const name = text(form, "name");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  if (!name || name.length > 200) back(clientPath(orgId), { error: "invalid" });
  if (!(await can("org.settings", orgId))) back(clientPath(orgId), { error: "notAllowed" });
  const { supabase } = await session();
  const { error } = await supabase.from("organizations").update({ name }).eq("id", orgId);
  if (error) back(clientPath(orgId), { error: errorFor(error) });
  back(clientPath(orgId), { ok: "renamed" });
}

// Assign a manager to a company, or take one off. Form: org, manager,
// and "remove" for taking off. Needs clients.manage.
export async function setManager(form: FormData) {
  const orgId = text(form, "org");
  const managerId = text(form, "manager");
  const remove = text(form, "remove") === "1";
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  if (!isUuid(managerId)) back(clientPath(orgId), { error: "invalid" });
  if (!(await can("clients.manage"))) back(clientPath(orgId), { error: "notAllowed" });
  const { supabase } = await session();
  const { error } = remove
    ? await supabase.from("org_assignments").delete().eq("org_id", orgId).eq("staff_user_id", managerId)
    : await supabase.from("org_assignments").insert({ org_id: orgId, staff_user_id: managerId });
  if (error) back(clientPath(orgId), { error: errorFor(error) });
  back(clientPath(orgId), { ok: remove ? "managerRemoved" : "managerAssigned" });
}

// Archive a client: it becomes "past", its work ends today, and its saved
// logins are deleted 30 days later (30 days after the care plan ends, if one
// is still active). Form: org. Needs clients.manage; the
// database function public.archive_organization checks it again.
export async function archiveCompany(form: FormData) {
  const orgId = text(form, "org");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  if (!(await can("clients.manage"))) back(clientPath(orgId), { error: "notAllowed" });
  const { supabase } = await session();
  const result = await archiveOrganization(supabase, orgId);
  if (!result.ok) back(clientPath(orgId), { error: result.code === "not_allowed" ? "notAllowed" : "generic" });
  back(clientPath(orgId), { ok: "archived" });
}

// ---------------------------------------------------------------------------
// Invitations (send, send again, withdraw)
// ---------------------------------------------------------------------------

// Send an invitation, or send it again. Form: org, email, role, full_name.
// Sending again to the same person withdraws the earlier link and sends a
// fresh one (public.create_invitation does both in one step).
export async function sendInvite(form: FormData) {
  const orgId = text(form, "org");
  const email = text(form, "email").toLowerCase();
  const role = text(form, "role");
  const fullName = text(form, "full_name");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  if (!EMAIL.test(email) || (role !== "owner" && role !== "member") || fullName.length > 120) {
    back(clientPath(orgId), { error: "invalidEmail" });
  }
  if (!(await can("org.manage_members", orgId))) back(clientPath(orgId), { error: "notAllowed" });
  back(clientPath(orgId), await invite(orgId, email, role, fullName));
}

// Withdraw an open invitation. Form: org, id.
export async function withdrawInvite(form: FormData) {
  const orgId = text(form, "org");
  const id = text(form, "id");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  if (!isUuid(id)) back(clientPath(orgId), { error: "invalid" });
  if (!(await can("org.manage_members", orgId))) back(clientPath(orgId), { error: "notAllowed" });
  const form2 = new FormData();
  form2.set("id", id);
  const result = await revokeInvitation({}, form2);
  if (result.error) back(clientPath(orgId), { error: result.error === "notAllowed" ? "notAllowed" : "generic" });
  back(clientPath(orgId), { ok: "inviteRevoked" });
}

// ---------------------------------------------------------------------------
// Projects, milestones and updates (projects.manage)
// ---------------------------------------------------------------------------

const PROJECT_STATUSES = ["planning", "in_progress", "waiting_on_client", "live", "done"];
const MILESTONE_STATUSES = ["upcoming", "in_progress", "waiting_on_client", "done"];

// The project fields shared by "create" and "edit". False when something is off.
function projectFields(form: FormData) {
  const name = text(form, "name");
  const status = text(form, "status") || "planning";
  const summary = text(form, "summary");
  const start = dateField(form, "start_date");
  const due = dateField(form, "due_date");
  if (!name || name.length > 200 || !PROJECT_STATUSES.includes(status) || summary.length > 4000
      || start === false || due === false) return false;
  return { name, status, summary: summary || null, start_date: start, due_date: due };
}

// Checks the company id and projects.manage; returns the way back.
async function projectGate(form: FormData) {
  const orgId = text(form, "org");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  if (!(await can("projects.manage", orgId))) back(clientPath(orgId), { error: "notAllowed" });
  return { orgId, path: clientPath(orgId) };
}

// New project. Form: org, name, status, start_date, due_date, summary.
export async function createProject(form: FormData) {
  const { orgId, path } = await projectGate(form);
  const fields = projectFields(form);
  if (!fields) back(path, { error: "invalid" });
  const { supabase } = await session();
  const { error } = await supabase.from("projects").insert({ org_id: orgId, ...fields });
  if (error) back(path, { error: errorFor(error) });
  back(path, { ok: "projectCreated" });
}

// Edit a project. Form: org, project, and the fields above.
export async function updateProject(form: FormData) {
  const { orgId, path } = await projectGate(form);
  const projectId = text(form, "project");
  const fields = projectFields(form);
  if (!isUuid(projectId) || !fields) back(path, { error: "invalid" });
  const { supabase } = await session();
  const { error } = await supabase.from("projects").update(fields).eq("id", projectId).eq("org_id", orgId);
  if (error) back(path, { error: errorFor(error) });
  back(path, { ok: "projectSaved" });
}

// Add a milestone at the end of a project. Form: org, project, title, due_date.
export async function addMilestone(form: FormData) {
  const { orgId, path } = await projectGate(form);
  const projectId = text(form, "project");
  const title = text(form, "title");
  const due = dateField(form, "due_date");
  if (!isUuid(projectId) || !title || title.length > 200 || due === false) back(path, { error: "invalid" });
  const { supabase } = await session();
  // The new step goes after the last one.
  const { data: last } = await supabase.from("project_milestones").select("position")
    .eq("project_id", projectId).order("position", { ascending: false }).limit(1);
  const position = ((last as { position: number }[] | null)?.[0]?.position ?? 0) + 1;
  const { error } = await supabase.from("project_milestones")
    .insert({ org_id: orgId, project_id: projectId, title, due_date: due, position });
  if (error) back(path, { error: errorFor(error) });
  back(path, { ok: "milestoneAdded" });
}

// Change a milestone's title, date or status. Form: org, milestone, title,
// due_date, status. Marking it done records when; any other status clears that.
export async function updateMilestone(form: FormData) {
  const { orgId, path } = await projectGate(form);
  const milestoneId = text(form, "milestone");
  const title = text(form, "title");
  const status = text(form, "status");
  const due = dateField(form, "due_date");
  if (!isUuid(milestoneId) || !title || title.length > 200 || !MILESTONE_STATUSES.includes(status) || due === false) {
    back(path, { error: "invalid" });
  }
  const { supabase } = await session();
  const { data: current } = await supabase.from("project_milestones").select("status, completed_at")
    .eq("id", milestoneId).eq("org_id", orgId).maybeSingle();
  if (!current) back(path, { error: "notAllowed" });
  const wasDone = (current as { status: string; completed_at: string | null }).completed_at;
  const completed_at = status === "done" ? wasDone ?? new Date().toISOString() : null;
  const { error } = await supabase.from("project_milestones")
    .update({ title, due_date: due, status, completed_at }).eq("id", milestoneId).eq("org_id", orgId);
  if (error) back(path, { error: errorFor(error) });
  back(path, { ok: "milestoneSaved" });
}

// Post a short update the client sees on their home and project pages.
// Form: org, project, body. The database records the poster as the author.
export async function postUpdate(form: FormData) {
  const { orgId, path } = await projectGate(form);
  const projectId = text(form, "project");
  const body = text(form, "body");
  if (!isUuid(projectId) || !body || body.length > 4000) back(path, { error: "invalid" });
  const { supabase } = await session();
  const { error } = await supabase.from("project_updates").insert({ org_id: orgId, project_id: projectId, body });
  if (error) back(path, { error: errorFor(error) });
  back(path, { ok: "updatePosted" });
}

// ---------------------------------------------------------------------------
// Approval items (approvals.request): the team side of approvals
// ---------------------------------------------------------------------------

const APPROVAL_TYPES = ["design", "copy", "document", "automation", "other"];

// Send something for the client's approval: creates the item, then posts
// version 1 with its content (public.post_approval_version numbers the
// version, moves the item on and keeps it waiting).
// Form: org, title, type, project (optional), due_date, content, change_note.
export async function createApprovalItem(form: FormData) {
  const orgId = text(form, "org");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  const path = clientPath(orgId);
  const title = text(form, "title");
  const type = text(form, "type") || "other";
  const projectId = text(form, "project");
  const due = dateField(form, "due_date");
  const content = text(form, "content");
  const note = text(form, "change_note");
  if (!title || title.length > 200 || !APPROVAL_TYPES.includes(type) || (projectId && !isUuid(projectId))
      || due === false || !content || content.length > 100000 || note.length > 2000) {
    back(path, { error: "invalid" });
  }
  if (!(await can("approvals.request", orgId))) back(path, { error: "notAllowed" });

  const { supabase, userId } = await session();
  const { data, error } = await supabase.from("approval_items")
    .insert({ org_id: orgId, title, type, project_id: projectId || null, due_date: due })
    .select("id").single();
  if (error || !data) back(path, { error: errorFor(error) });
  const itemId = (data as { id: string }).id;

  const posted = await supabase.rpc("post_approval_version", {
    p_item: itemId, p_content: content, p_file: null, p_change_note: note || null,
  });
  if (posted.error) {
    // No version means the client would see nothing: withdraw the empty item
    // so it does not linger in the team's lists.
    await supabase.from("approval_items").update({ status: "withdrawn" }).eq("id", itemId);
    back(path, { error: errorFor(posted.error) });
  }
  // Tell the client's people, after the answer has gone back.
  alertAfter({ type: "approvalSent", orgId, itemId, newVersion: false, actorId: userId });
  back(path, { ok: "approvalCreated" });
}

// Post a new version of an item (after the client asked for changes, for
// example). Form: org, item, content, change_note. The item waits again.
export async function postApprovalVersion(form: FormData) {
  const orgId = text(form, "org");
  if (!isUuid(orgId)) back("/team/clients", { error: "invalid" });
  const path = clientPath(orgId);
  const itemId = text(form, "item");
  const content = text(form, "content");
  const note = text(form, "change_note");
  if (!isUuid(itemId) || !content || content.length > 100000 || note.length > 2000) back(path, { error: "invalid" });
  if (!(await can("approvals.request", orgId))) back(path, { error: "notAllowed" });
  const { supabase, userId } = await session();
  const { error } = await supabase.rpc("post_approval_version", {
    p_item: itemId, p_content: content, p_file: null, p_change_note: note || null,
  });
  if (error) back(path, { error: errorFor(error) });
  // Tell the client's people. The company comes from the item itself, never
  // from the form, so an alert can only go to the item's own company.
  const { data: item } = await supabase.from("approval_items").select("org_id").eq("id", itemId).maybeSingle();
  if (item?.org_id) {
    alertAfter({ type: "approvalSent", orgId: item.org_id as string, itemId, newVersion: true, actorId: userId });
  }
  back(path, { ok: "versionPosted" });
}
