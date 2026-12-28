// The panels of a client's workspace (/team/clients/<id>): projects with
// milestones and updates, approval items, company details, managers, people,
// invitations and archiving. Each form runs a server action from
// src/lib/team/actions.ts; forms show only when the person holds the
// permission (the database checks again on every change).
// All forms are plain HTML forms: they work without JavaScript, and a
// folded form uses <details> to open.
import { getFormatter, getTranslations } from "next-intl/server";
import type { Project } from "@/lib/client/queries";
import type { ApprovalItem, Invitation, Member, StaffMember, Update, Workspace } from "@/lib/team/queries";
import { day, shortDate } from "@/lib/client/format";
import {
  addMilestone, archiveCompany, createApprovalItem, createProject, postApprovalVersion, postUpdate, renameCompany,
  sendInvite, setManager, updateMilestone, updateProject, withdrawInvite,
} from "@/lib/team/actions";
import { Empty, Field, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary, input, summaryLink, type Tone } from "./parts";
import { PlusIcon } from "./icons";
import { Avatar } from "@/components/people/avatar";
import { getPhotos } from "@/lib/profile/queries";
import { DateField } from "@/components/ui/date-field";

const PROJECT_STATUSES = ["planning", "in_progress", "waiting_on_client", "live", "done"] as const;
const MILESTONE_STATUSES = ["upcoming", "in_progress", "waiting_on_client", "done"] as const;
const APPROVAL_TYPES = ["design", "copy", "document", "automation", "other"] as const;

const projectTone: Record<string, Tone> = {
  planning: "neutral", in_progress: "blue", waiting_on_client: "amber", live: "ice", done: "neutral",
};
const approvalTone: Record<ApprovalItem["status"], Tone> = {
  waiting: "amber", approved: "mint", changes_requested: "red", withdrawn: "neutral",
};

// The hidden field every workspace form carries: which company.
const Org = ({ id }: { id: string }) => <input type="hidden" name="org" value={id} />;

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

// The fields of a project, for "New project" and "Edit details".
async function ProjectFields({ project }: { project?: Project }) {
  const t = await getTranslations("team.workspace.projects");
  const s = await getTranslations("team.projectStatus");
  return (
    <>
      <Field label={t("name")}>
        <input name="name" required maxLength={200} defaultValue={project?.name} className={input} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t("status")}>
          <select name="status" defaultValue={project?.status ?? "planning"} className={input}>
            {PROJECT_STATUSES.map((v) => <option key={v} value={v}>{s(v)}</option>)}
          </select>
        </Field>
        <Field label={t("start")}>
          <DateField name="start_date" defaultValue={project?.start_date ?? ""} className={input} />
        </Field>
        <Field label={t("due")}>
          <DateField name="due_date" defaultValue={project?.due_date ?? ""} className={input} />
        </Field>
      </div>
      <Field label={t("summary")}>
        <textarea name="summary" rows={2} maxLength={4000} defaultValue={project?.summary ?? ""} className={input} />
      </Field>
    </>
  );
}

export async function ProjectsPanel({ ws }: { ws: Workspace }) {
  const t = await getTranslations("team.workspace.projects");
  const canEdit = ws.may.manageProjects;
  return (
    <Panel title={t("title")}>
      {/* "New project" opens a form in place (a <details> element, no JavaScript). */}
      {canEdit && (
        <details id="new-project" className="mb-4 rounded-xl border border-hair p-3 open:bg-surface-2/40">
          <summary className={summaryLink}><PlusIcon />{t("new")}</summary>
          <form action={createProject} className="mt-3 flex flex-col gap-3">
            <Org id={ws.org.id} />
            <ProjectFields />
            <div><button type="submit" className={buttonPrimary}>{t("create")}</button></div>
          </form>
        </details>
      )}
      {ws.projects.length === 0 ? <Empty>{t("none")}</Empty> : (
        <div className="flex flex-col gap-4">
          {ws.projects.map((p) => (
            <ProjectCard key={p.id} project={p} orgId={ws.org.id} canEdit={canEdit}
              updates={ws.updates.filter((u) => u.projectId === p.id).slice(0, 3)} />
          ))}
        </div>
      )}
    </Panel>
  );
}

async function ProjectCard({ project, orgId, canEdit, updates }: {
  project: Project; orgId: string; canEdit: boolean; updates: Update[];
}) {
  const t = await getTranslations("team.workspace.projects");
  const s = await getTranslations("team.projectStatus");
  const ms = await getTranslations("team.milestoneStatus");
  const format = await getFormatter();
  const done = project.milestones.filter((m) => m.status === "done").length;

  return (
    <article className="rounded-xl border border-hair bg-surface-2/40 p-4" data-testid="project-card">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-display text-base font-semibold">{project.name}</h3>
        <Pill tone={projectTone[project.status]}>{s(project.status)}</Pill>
        <span className="ml-auto text-xs text-ink-3">
          {t("facts", {
            start: project.start_date ? day(format, project.start_date) : "-",
            due: project.due_date ? day(format, project.due_date) : "-",
            done, total: project.milestones.length,
          })}
        </span>
      </div>
      {project.summary && <p className="mt-1 text-sm text-ink-2">{project.summary}</p>}

      {/* Milestones: editable rows for the team, plain rows otherwise. */}
      <h4 className="mt-4 mb-2 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{t("milestones")}</h4>
      {project.milestones.length === 0 && <Empty>{t("noMilestones")}</Empty>}
      <ul className="flex flex-col gap-2">
        {project.milestones.map((m) => (
          <li key={m.id}>
            {canEdit ? (
              <form action={updateMilestone} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_150px_170px_auto]">
                <Org id={orgId} />
                <input type="hidden" name="milestone" value={m.id} />
                <input name="title" required maxLength={200} defaultValue={m.title} aria-label={t("milestoneTitle")} className={input} />
                <DateField name="due_date" defaultValue={m.due_date ?? ""} aria-label={t("milestoneDue")} className={input} />
                <select name="status" defaultValue={m.status} aria-label={t("milestoneStatus")} className={input}>
                  {MILESTONE_STATUSES.map((v) => <option key={v} value={v}>{ms(v)}</option>)}
                </select>
                <button type="submit" className={buttonSecondary}>{t("save")}</button>
              </form>
            ) : (
              <p className="flex items-center gap-2 text-sm">
                <span className="flex-1">{m.title}</span>
                <Pill tone={m.status === "done" ? "blue" : m.status === "waiting_on_client" ? "amber" : "neutral"}>{ms(m.status)}</Pill>
              </p>
            )}
          </li>
        ))}
      </ul>

      {canEdit && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-hair pt-4">
          <form action={addMilestone} className="flex flex-col gap-2">
            <Org id={orgId} />
            <input type="hidden" name="project" value={project.id} />
            <Field label={t("newMilestone")}>
              <input name="title" required maxLength={200} className={input} />
            </Field>
            <div className="flex gap-2">
              <DateField name="due_date" aria-label={t("milestoneDue")} className={input} />
              <button type="submit" className={buttonSecondary}>{t("addMilestone")}</button>
            </div>
          </form>
          <form action={postUpdate} className="flex flex-col gap-2">
            <Org id={orgId} />
            <input type="hidden" name="project" value={project.id} />
            <Field label={t("updateLabel")}>
              <textarea name="body" required maxLength={4000} rows={2} className={input} placeholder={t("updatePlaceholder")} />
            </Field>
            <div><button type="submit" className={buttonSecondary}>{t("postUpdate")}</button></div>
          </form>
        </div>
      )}

      {updates.length > 0 && (
        <ul className="mt-4 flex flex-col gap-2 border-t border-hair pt-4">
          {updates.map((u) => (
            <li key={u.id} className="text-sm">
              <p className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                {t("updateMeta", { date: shortDate(format, u.createdAt), author: u.authorName ?? "none" })}
              </p>
              <p className="whitespace-pre-line">{u.body}</p>
            </li>
          ))}
        </ul>
      )}

      {canEdit && (
        <details className="mt-4">
          <summary className={summaryLink}>{t("edit")}</summary>
          <form action={updateProject} className="mt-3 flex flex-col gap-3">
            <Org id={orgId} />
            <input type="hidden" name="project" value={project.id} />
            <ProjectFields project={project} />
            <div><button type="submit" className={buttonPrimary}>{t("saveProject")}</button></div>
          </form>
        </details>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Approvals (the team side): send something for approval, post new versions
// ---------------------------------------------------------------------------

export async function ApprovalsPanel({ ws }: { ws: Workspace }) {
  const t = await getTranslations("team.workspace.approvals");
  const st = await getTranslations("team.approvalStatus");
  const ty = await getTranslations("team.approvalType");
  const format = await getFormatter();
  const waiting = ws.approvals.filter((a) => a.status === "waiting" && a.version >= 1).length;
  const projectName = new Map(ws.projects.map((p) => [p.id, p.name]));

  return (
    <Panel title={t("title")}
      pill={waiting > 0 ? <Pill tone="amber">{t("waiting", { count: waiting })}</Pill> : undefined}>
      {ws.may.requestApprovals && (
        <details id="new-approval" className="mb-4 rounded-xl border border-hair p-3 open:bg-surface-2/40">
          <summary className={summaryLink}><PlusIcon />{t("new")}</summary>
          <form action={createApprovalItem} className="mt-3 flex flex-col gap-3">
            <Org id={ws.org.id} />
            <Field label={t("itemTitle")}>
              <input name="title" required maxLength={200} className={input} />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label={t("type")}>
                <select name="type" defaultValue="copy" className={input}>
                  {APPROVAL_TYPES.map((v) => <option key={v} value={v}>{ty(v)}</option>)}
                </select>
              </Field>
              <Field label={t("project")}>
                <select name="project" defaultValue="" className={input}>
                  <option value="">{t("noProject")}</option>
                  {ws.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label={t("due")}>
                <DateField name="due_date" className={input} />
              </Field>
            </div>
            <Field label={t("content")}>
              <textarea name="content" required rows={6} maxLength={100000} className={input} />
            </Field>
            <Field label={t("note")}>
              <input name="change_note" maxLength={2000} className={input} />
            </Field>
            <div><button type="submit" className={buttonPrimary}>{t("send")}</button></div>
          </form>
        </details>
      )}
      {ws.approvals.length === 0 ? <Empty>{t("none")}</Empty> : (
        <ul className="flex flex-col divide-y divide-hair">
          {ws.approvals.map((a) => (
            <li key={a.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {a.title} <span className="text-ink-3">· {t("version", { version: a.version })}</span>
                  </span>
                  <span className="block truncate text-xs text-ink-3">
                    {[ty(a.type), a.projectId ? projectName.get(a.projectId) : null,
                      a.dueDate ? t("dueOn", { date: day(format, a.dueDate) }) : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Pill tone={approvalTone[a.status]}>{st(a.status)}</Pill>
              </div>
              {ws.may.requestApprovals && (a.status === "waiting" || a.status === "changes_requested") && (
                <details className="mt-2">
                  <summary className={summaryLink}>{t("newVersion")}</summary>
                  <form action={postApprovalVersion} className="mt-2 flex flex-col gap-2">
                    <Org id={ws.org.id} />
                    <input type="hidden" name="item" value={a.id} />
                    <Field label={t("content")}>
                      <textarea name="content" required rows={4} maxLength={100000} className={input} />
                    </Field>
                    <Field label={t("note")}>
                      <input name="change_note" maxLength={2000} className={input} />
                    </Field>
                    <div><button type="submit" className={buttonSecondary}>{t("postVersion")}</button></div>
                  </form>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Company details, managers, people, invitations, archive
// ---------------------------------------------------------------------------

export async function CompanyPanel({ ws }: { ws: Workspace }) {
  const t = await getTranslations("team.workspace.company");
  const c = await getTranslations("team.clients.status");
  const format = await getFormatter();
  return (
    <Panel title={t("title")}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-ink-3">{t("status")}</dt><dd>{ws.org.status === "lead" ? t("lead") : c(ws.org.status)}</dd>
        <dt className="text-ink-3">{t("since")}</dt><dd>{shortDate(format, ws.org.createdAt)}</dd>
        <dt className="text-ink-3">{t("twoFactor")}</dt><dd>{ws.org.requireTwoFactor ? t("required") : t("optional")}</dd>
        {ws.org.workEndedAt && (<><dt className="text-ink-3">{t("ended")}</dt><dd>{shortDate(format, ws.org.workEndedAt)}</dd></>)}
      </dl>
      {ws.may.editCompany && (
        <form action={renameCompany} className="mt-4 flex items-end gap-2">
          <Org id={ws.org.id} />
          <Field label={t("name")} className="flex-1">
            <input name="name" required maxLength={200} defaultValue={ws.org.name} className={input} />
          </Field>
          <button type="submit" className={buttonSecondary}>{t("rename")}</button>
        </form>
      )}
    </Panel>
  );
}

export async function ManagersPanel({ ws }: { ws: Workspace }) {
  const t = await getTranslations("team.workspace.managers");
  const r = await getTranslations("invitations.roles");
  const photos = await getPhotos(ws.managers.map((m) => m.userId));
  const free = ws.staff.filter((s) => !ws.managers.some((m) => m.userId === s.userId));
  return (
    <Panel title={t("title")}>
      {ws.managers.length === 0 ? <Empty>{t("none")}</Empty> : (
        <ul className="flex flex-col gap-2">
          {ws.managers.map((m: StaffMember) => (
            <li key={m.userId} className="flex items-center gap-2 text-sm">
              <Avatar name={m.name} photo={photos[m.userId]} className="size-8 text-xs" />
              <span className="min-w-0 flex-1">{m.name} <span className="text-ink-3">· {r(m.role)}</span></span>
              {ws.may.manageClients && (
                <form action={setManager}>
                  <Org id={ws.org.id} />
                  <input type="hidden" name="manager" value={m.userId} />
                  <input type="hidden" name="remove" value="1" />
                  <button type="submit" className={buttonSecondary}>{t("remove")}</button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {ws.may.manageClients && free.length > 0 && (
        <form action={setManager} className="mt-4 flex items-end gap-2">
          <Org id={ws.org.id} />
          <Field label={t("assign")} className="flex-1">
            <select name="manager" className={input}>
              {free.map((s) => <option key={s.userId} value={s.userId}>{s.name} ({r(s.role)})</option>)}
            </select>
          </Field>
          <button type="submit" className={buttonSecondary}>{t("add")}</button>
        </form>
      )}
    </Panel>
  );
}

export async function PeoplePanel({ members }: { members: Member[] }) {
  const t = await getTranslations("team.workspace.people");
  const r = await getTranslations("invitations.roles");
  const format = await getFormatter();
  const photos = await getPhotos(members.map((m) => m.userId));
  return (
    <Panel title={t("title")}>
      {members.length === 0 ? <Empty>{t("none")}</Empty> : (
        <ul className="flex flex-col divide-y divide-hair">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
              <Avatar name={m.name ?? m.email ?? t("unnamed")} photo={photos[m.userId]} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{m.name ?? m.email ?? t("unnamed")}</span>
                <span className="block truncate text-xs text-ink-3">
                  {[m.name ? m.email : null, t("since", { date: shortDate(format, m.since) })].filter(Boolean).join(" · ")}
                </span>
              </span>
              <Pill tone={m.role === "owner" ? "blue" : "neutral"}>{r(m.role)}</Pill>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const inviteTone: Record<Invitation["state"], Tone> = { open: "amber", expired: "red", accepted: "blue", revoked: "neutral" };

export async function InvitationsPanel({ ws }: { ws: Workspace }) {
  const t = await getTranslations("team.workspace.invites");
  const r = await getTranslations("invitations.roles");
  const format = await getFormatter();
  // Accepted and withdrawn invitations are history: show only the newest few.
  const shown = ws.invitations.filter((i) => i.state === "open" || i.state === "expired")
    .concat(ws.invitations.filter((i) => i.state === "accepted" || i.state === "revoked").slice(0, 5));

  return (
    <Panel title={t("title")}>
      {ws.may.manageMembers && (
        <form id="invite-form" action={sendInvite} className="mb-4 flex flex-col gap-2">
          <Org id={ws.org.id} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_120px]">
            <Field label={t("email")}>
              <input name="email" type="email" required maxLength={254} className={input} />
            </Field>
            <Field label={t("role")}>
              <select name="role" defaultValue="member" className={input}>
                <option value="owner">{r("owner")}</option>
                <option value="member">{r("member")}</option>
              </select>
            </Field>
          </div>
          <Field label={t("name")}>
            <input name="full_name" maxLength={120} className={input} />
          </Field>
          <div><button type="submit" className={buttonPrimary}>{t("send")}</button></div>
        </form>
      )}
      {shown.length === 0 ? <Empty>{t("none")}</Empty> : (
        <ul className="flex flex-col divide-y divide-hair">
          {shown.map((i) => (
            <li key={i.id} className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{i.email}</span>
                  <span className="block truncate text-xs text-ink-3">
                    {t("meta", { role: r(i.role), date: shortDate(format, i.createdAt) })}
                  </span>
                </span>
                <Pill tone={inviteTone[i.state]}>{t(`state.${i.state}`)}</Pill>
              </div>
              {ws.may.manageMembers && (i.state === "open" || i.state === "expired") && (
                <div className="flex gap-2">
                  {/* Sending again replaces the earlier link with a fresh one. */}
                  <form action={sendInvite}>
                    <Org id={ws.org.id} />
                    <input type="hidden" name="email" value={i.email} />
                    <input type="hidden" name="role" value={i.role} />
                    <input type="hidden" name="full_name" value={i.fullName ?? ""} />
                    <button type="submit" className={buttonSecondary}>{t("resend")}</button>
                  </form>
                  {i.state === "open" && (
                    <form action={withdrawInvite}>
                      <Org id={ws.org.id} />
                      <input type="hidden" name="id" value={i.id} />
                      <button type="submit" className={buttonSecondary}>{t("revoke")}</button>
                    </form>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// Archive: folded behind a second click, since it ends the client's work
// and starts the 30-day clock on their saved logins.
export async function ArchivePanel({ ws }: { ws: Workspace }) {
  const t = await getTranslations("team.workspace.archive");
  return (
    <Panel title={t("title")}>
      <p className="text-sm text-ink-2">{t("body")}</p>
      <details className="mt-3">
        <summary className={`${buttonDanger} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>{t("open")}</summary>
        <form action={archiveCompany} className="mt-3 flex flex-col gap-2">
          <Org id={ws.org.id} />
          <p className="text-sm text-red">{t("confirmText", { name: ws.org.name })}</p>
          <div><button type="submit" className={buttonDanger}>{t("confirm")}</button></div>
        </form>
      </details>
    </Panel>
  );
}
