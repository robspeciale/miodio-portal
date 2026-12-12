// Client home (/home): what needs the client, how their work is going, the
// newest updates and files. Stage 1 data only: projects, milestones, updates,
// approvals waiting, unread conversations and files. Billing, results and the
// assistant arrive in later stages, so nothing is shown for them yet.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import {
  getCounts, getCurrentOrg, getDisplayName, getLatestUpdates, getRecentFiles, listProjects, type Project,
} from "@/lib/client/queries";
import { shortDate } from "@/lib/client/format";
import {
  Card, CountPill, FileList, MilestoneTimeline, MoreLink, StatusPill, StepProgress, UpdatesFeed,
} from "@/components/client/parts";
import { ApprovalsIcon, ArrowIcon, ProjectsIcon } from "@/components/client/icons";
import { BuyOnlineEntry } from "@/components/agreements/buy-online-entry";

// Which project leads the page: one waiting on the client first, then one
// being built, then any other that is not finished.
const LEAD_ORDER = ["waiting_on_client", "in_progress", "planning", "live"] as const;
function leadProject(projects: Project[]) {
  for (const status of LEAD_ORDER) {
    const found = projects.find((p) => p.status === status);
    if (found) return found;
  }
  return null;
}

export default async function HomePage() {
  const { email } = await guardPage("/home");
  const t = await getTranslations("client.home");
  const format = await getFormatter();

  const [org, displayName] = await Promise.all([getCurrentOrg(), getDisplayName()]);
  // The greeting uses the first word of the person's name, or their email.
  const name = displayName?.split(/\s+/)[0] ?? email;
  // "Monday, December 7" in the person's time zone (src/i18n/request.ts).
  const today = format.dateTime(new Date(), { weekday: "long", month: "long", day: "numeric" });

  const header = (summary: string) => (
    <header className="mb-6 lg:mb-8">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow", { date: today })}</p>
      <h1 className="mt-2 break-words font-display text-3xl font-semibold tracking-tight sm:text-4xl">
        {t("greeting", { name })}
      </h1>
      <p className="mt-2 text-ink-2">{summary}</p>
    </header>
  );

  // Not linked to a company yet: say so plainly instead of showing empty boxes.
  if (!org) {
    return (
      <>
        {header(t("noOrgSummary"))}
        <Card><p className="text-ink-2">{t("noOrg")}</p></Card>
      </>
    );
  }

  const [counts, projects, updates, files] = await Promise.all([
    getCounts(org.id), listProjects(org.id), getLatestUpdates(org.id, 10), getRecentFiles(org.id, 5),
  ]);
  const lead = leadProject(projects);
  const others = projects.filter((p) => p !== lead && p.status !== "done");
  const waitingProjects = projects.filter((p) => p.status === "waiting_on_client");
  const needsYou = counts.approvalsWaiting + waitingProjects.length;
  const leadUpdate = lead ? updates.find((u) => u.project_id === lead.id) : undefined;
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <>
      {header(t("summary", { count: counts.approvalsWaiting }))}
      {/* "Start GrokBot Command Center online" for the Owner while the company has no project yet. */}
      {projects.length === 0 && <BuyOnlineEntry orgId={org.id} />}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-6">
        <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
          {/* What needs the client: approvals waiting, projects waiting on them. */}
          <Card title={t("needsYou")}
            pill={needsYou > 0 ? <CountPill>{t("openCount", { count: needsYou })}</CountPill> : undefined}
            action={{ href: "/approvals", label: t("approvalInbox") }}>
            {needsYou === 0 ? (
              <p className="text-ink-2">{t("allClear")}</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {counts.approvalsWaiting > 0 && (
                  <NeedsRow href="/approvals" icon={<ApprovalsIcon />} tone="mint"
                    title={t("approvalsRow", { count: counts.approvalsWaiting })} hint={t("approvalsHint")} action={t("review")} />
                )}
                {waitingProjects.map((p) => (
                  <NeedsRow key={p.id} href={`/projects/${p.id}`} icon={<ProjectsIcon />} tone="amber"
                    title={p.name} hint={t("projectWaitingHint")} action={t("open")} />
                ))}
              </ul>
            )}
          </Card>

          {/* The leading project, with its steps and newest update. */}
          {lead ? (
            <Card>
              <div className="mb-6 flex flex-wrap items-center gap-3">
                {/* Full width on phones, so the name never gets squeezed. */}
                <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                  <h2 className="font-display text-lg font-semibold tracking-tight sm:text-xl">{lead.name}</h2>
                  {lead.summary && <p className="mt-1 line-clamp-2 text-sm text-ink-2">{lead.summary}</p>}
                </div>
                <StatusPill status={lead.status} />
                <MoreLink href={`/projects/${lead.id}`}>{t("openProject")}</MoreLink>
              </div>
              <MilestoneTimeline milestones={lead.milestones} />
              {leadUpdate && (
                <div className="mt-7 flex flex-wrap items-end gap-x-6 gap-y-2 border-t border-hair pt-5">
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">{t("latestUpdate")}</p>
                    <p className="mt-1.5 line-clamp-3 text-[15px]">{leadUpdate.body}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">{t("posted")}</p>
                    <p className="mt-1.5 text-[15px]">{shortDate(format, leadUpdate.created_at)}</p>
                  </div>
                </div>
              )}
            </Card>
          ) : (
            <Card title={t("projects")} action={{ href: "/projects", label: t("allProjects") }}>
              <p className="text-ink-2">{projects.length === 0 ? t("noProjects") : t("noActiveProjects")}</p>
            </Card>
          )}

          {/* Any other unfinished projects, in short. */}
          {others.length > 0 && (
            <Card title={t("otherProjects")} action={{ href: "/projects", label: t("allProjects") }}>
              <ul className="flex flex-col gap-3">
                {others.map((p) => (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`}
                      className="flex flex-col gap-3 rounded-2xl border border-hair bg-surface p-4 hover:border-ink-3">
                      <span className="flex items-center gap-3">
                        <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                        <StatusPill status={p.status} />
                      </span>
                      <StepProgress milestones={p.milestones} />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
          <Card title={t("messages")}
            pill={counts.unreadThreads > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue/30 bg-blue/10 px-2.5 py-0.5 text-xs font-medium text-blue">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                {t("newCount", { count: counts.unreadThreads })}
              </span>
            ) : undefined}
            action={{ href: "/messages", label: t("open") }}>
            <p className="text-ink-2">{t("messagesBody", { count: counts.unreadThreads })}</p>
          </Card>

          <Card title={t("latestUpdates")}>
            <UpdatesFeed updates={updates.slice(0, 3)} projectNames={projectNames} />
          </Card>

          <Card title={t("recentFiles")} action={{ href: "/files", label: t("allFiles") }}>
            <FileList files={files} />
          </Card>
        </div>
      </div>
    </>
  );
}

// One row of "Needs you": an icon, what it is, and a button to go there.
function NeedsRow({ href, icon, tone, title, hint, action }: {
  href: string; icon: React.ReactNode; tone: "mint" | "amber"; title: string; hint: string; action: string;
}) {
  const iconTone = tone === "mint" ? "border-mint/30 bg-mint/10 text-mint" : "border-amber/30 bg-amber/10 text-amber";
  const button = tone === "mint"
    ? "bg-mint text-bg font-semibold hover:brightness-110"
    : "border border-hair bg-surface-2 hover:border-ink-3";
  return (
    <li>
      <Link href={href} className="flex items-center gap-4 rounded-2xl border border-hair bg-surface p-4 hover:border-ink-3">
        <span aria-hidden="true" className={`grid size-11 shrink-0 place-items-center rounded-xl border ${iconTone}`}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          <span className="block truncate text-sm text-ink-2">{hint}</span>
        </span>
        <span className={`hidden shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-sm sm:inline-flex ${button}`}>{action}</span>
        <span aria-hidden="true" className="text-ink-3 sm:hidden"><ArrowIcon /></span>
      </Link>
    </li>
  );
}
