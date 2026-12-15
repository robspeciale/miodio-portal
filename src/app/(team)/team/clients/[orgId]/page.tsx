// One client's workspace (/team/clients/<company id>), the stage 1 parts of
// the mockup (16-client-workspace.png): the company, its projects with
// milestones and updates, approval items, managers, people, invitations and
// the Archive button. Billing, results, the vault and team notes arrive in
// their own stages or screens.
// A company the person may not open is shown as "not found": the database
// hides it, so there is nothing to show.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getWorkspace } from "@/lib/team/queries";
import { readNotices } from "@/lib/team/notices";
import { initials, shortDate } from "@/lib/client/format";
import { Notices, Pill } from "@/components/team/parts";
import {
  ApprovalsPanel, ArchivePanel, CompanyPanel, InvitationsPanel, ManagersPanel, PeoplePanel, ProjectsPanel,
} from "@/components/team/workspace";
import { ChatIcon, ViewAsIcon } from "@/components/team/icons";
import { BackIcon } from "@/components/client/icons";

// The quiet buttons next to "View as client" (Messages, Vault, Message).
const headerLink =
  "inline-flex items-center gap-2 rounded-xl border border-hair bg-surface px-4 py-2 text-sm font-medium hover:border-ink-3";

export default async function WorkspacePage({ params, searchParams }: PageProps<"/team/clients/[orgId]">) {
  const { orgId } = await params;
  await guardPage(`/team/clients/${orgId}`);
  const notices = readNotices(await searchParams);
  const ws = await getWorkspace(orgId);
  if (!ws) notFound();

  const t = await getTranslations("team.workspace");
  const c = await getTranslations("team.clients.status");
  const m = await getTranslations("teamInbox.workspace");
  const r = await getTranslations("valueReport.team");
  const res = await getTranslations("results.team");
  const format = await getFormatter();
  const managed = ws.managers.map((m) => m.name).join(", ");

  return (
    <>
      <Link href="/team/clients" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("back")}
      </Link>

      <header className="mt-4 mb-6 flex flex-wrap items-center gap-4">
        <span aria-hidden="true"
          className="grid size-14 shrink-0 place-items-center rounded-2xl bg-blue font-display text-lg font-semibold text-white">
          {initials(ws.org.name)}
        </span>
        {/* The name fills the row beside the initials on a phone; the
            buttons wrap onto the lines below it. */}
        <div className="min-w-[min(calc(100%-4.5rem),20rem)] flex-1">
          <h1 className="font-display text-2xl font-semibold tracking-tight break-words sm:truncate sm:text-3xl">{ws.org.name}</h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
            <Pill tone={ws.org.status === "client" ? "blue" : "neutral"}>
              {ws.org.status === "lead" ? t("company.lead") : c(ws.org.status)}
            </Pill>
            <span>{t("since", { date: shortDate(format, ws.org.createdAt) })}</span>
            <span>{managed ? t("managedBy", { names: managed }) : t("noManager")}</span>
          </p>
        </div>
        {/* This client's conversations, a new one, and their saved logins
            (src/app/(team)/team/messages and ./vault). */}
        <Link href={`/team/messages?org=${ws.org.id}`} className={headerLink}>{m("messages")}</Link>
        <Link href={`/team/clients/${ws.org.id}/vault`} className={headerLink}>{m("vault")}</Link>
        {/* The monthly value report: preview, send again, hourly rate (./report). */}
        <Link href={`/team/clients/${ws.org.id}/report`} className={headerLink}>{r("link")}</Link>
        {/* The client's Results dashboard, as they see it (./results). */}
        <Link href={`/team/clients/${ws.org.id}/results`} className={headerLink}>{res("link")}</Link>
        <Link href={`/team/messages/new?org=${ws.org.id}`} className={headerLink}>
          <ChatIcon />
          {m("message")}
        </Link>
        {/* Starts a read-only, logged view-as session (its own page). */}
        {ws.may.viewAs && (
          <Link href={`/team/view-as?org=${ws.org.id}`}
            className="inline-flex items-center gap-2 rounded-xl border border-amber/50 bg-amber/10 px-4 py-2 text-sm font-medium text-amber hover:bg-amber/20">
            <ViewAsIcon />
            {t("viewAs")}
          </Link>
        )}
      </header>

      <Notices {...notices} />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex min-w-0 flex-col gap-5">
          <ProjectsPanel ws={ws} />
          <ApprovalsPanel ws={ws} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <CompanyPanel ws={ws} />
          <ManagersPanel ws={ws} />
          <PeoplePanel members={ws.members} />
          <InvitationsPanel ws={ws} />
          {ws.may.manageClients && ws.org.status !== "past" && <ArchivePanel ws={ws} />}
        </div>
      </div>
    </>
  );
}
