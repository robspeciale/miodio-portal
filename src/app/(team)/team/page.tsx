// Team dashboard (/team), stage 1 parts of the mockup (14-team-dashboard.png):
// what needs the team now (held Strategy Sessions, approvals waiting on
// clients, unread client messages), new leads this week and recent activity.
// Money and AI numbers arrive with billing and the AI in later stages.
//
// Everything is read through the person's own session, so a manager sees
// only the clients and leads they work on; admins see everything.
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import {
  getMe, listHeldSessions, listLeads, listRecentActivity, listUnreadClientThreads, listWaitingApprovals,
  daysSince, type OrgInfo,
} from "@/lib/team/queries";
import { moment, stamp } from "@/lib/team/format";
import { Empty, Panel, Pill, PageHeader, StatTile } from "@/components/team/parts";
import { ChatIcon, CheckIcon, ClockIcon } from "@/components/team/icons";

// Where a company's link goes: its lead page while it is a lead, else its workspace.
const orgHref = (orgId: string, org: OrgInfo | null) =>
  org?.status === "lead" || !org ? `/team/leads/${orgId}` : `/team/clients/${orgId}`;

// How long an approval has waited decides its color: amber from 3 days, red from 5.
const waitTone = (days: number) => (days >= 5 ? "red" : days >= 3 ? "amber" : "neutral");

export default async function TeamDashboard() {
  const { email } = await guardPage("/team");
  const t = await getTranslations("team.dashboard");
  const format = await getFormatter();

  const [me, held, approvals, unread, leads, activity] = await Promise.all([
    getMe(), listHeldSessions(), listWaitingApprovals(), listUnreadClientThreads(), listLeads(), listRecentActivity(10),
  ]);
  const newLeads = leads.filter((l) => l.createdAt && daysSince(l.createdAt) < 7);
  const overdue = approvals.filter((a) => a.daysWaiting >= 3).length;
  const name = me?.name.split(/\s+/)[0] ?? email;
  const today = format.dateTime(new Date(), { weekday: "long", month: "long", day: "numeric" });
  const attention = held.length + approvals.length;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow", { date: today })} title={t("title")}
        summary={t("summary", { name, approvals: approvals.length, unread: unread.length, held: held.length })} />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatTile testId="stat-approvals" label={t("stats.approvals")} value={approvals.length} tone="amber"
          hint={t("stats.approvalsHint", { count: overdue })} />
        <StatTile testId="stat-unread" label={t("stats.unread")} value={unread.length} tone="blue"
          hint={t("stats.unreadHint")} href="/team/messages" />
        <StatTile testId="stat-held" label={t("stats.held")} value={held.length} tone="amber"
          hint={t("stats.heldHint")} href="/team/leads" />
        <StatTile testId="stat-leads" label={t("stats.newLeads")} value={newLeads.length}
          hint={t("stats.newLeadsHint")} href="/team/leads" />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel title={t("attention.title")}
            pill={attention > 0 ? <Pill tone="amber">{t("attention.count", { count: attention })}</Pill> : undefined}>
            {attention === 0 ? <Empty>{t("attention.none")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair">
                {held.map((b) => (
                  <Row key={b.id} icon={<ClockIcon />} tone="amber"
                    title={<>{t("attention.heldTitle")} <span className="text-ink-3">· {b.orgName ?? b.attendeeName}</span></>}
                    meta={t("attention.heldMeta", { when: moment(format, b.startsAt), who: b.attendeeName, email: b.attendeeEmail })}
                    pill={<Pill tone="amber">{t("attention.held")}</Pill>}
                    href={b.orgId ? `/team/leads/${b.orgId}` : "/team/leads"} action={t("attention.decide")} />
                ))}
                {approvals.map((a) => (
                  <Row key={a.id} icon={<CheckIcon />} tone="mint"
                    title={<>{a.title} <span className="text-ink-3">· {t("attention.version", { version: a.version })}</span></>}
                    meta={t("attention.approvalMeta", { org: a.orgName ?? "", date: stamp(format, a.sentAt) })}
                    pill={<Pill tone={waitTone(a.daysWaiting)}>{t("attention.days", { count: a.daysWaiting })}</Pill>}
                    href={`/team/clients/${a.orgId}`} action={t("attention.open")} />
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("unread.title")}
            pill={unread.length > 0 ? <Pill tone="blue">{t("unread.count", { count: unread.length })}</Pill> : undefined}>
            {unread.length === 0 ? <Empty>{t("unread.none")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair">
                {unread.map((m) => (
                  <Row key={m.id} icon={<ChatIcon />} tone="blue"
                    title={<>{m.subject} <span className="text-ink-3">· {m.org?.name ?? ""}</span></>}
                    meta={m.preview} pill={<span className="font-mono text-xs text-ink-3">{stamp(format, m.at)}</span>}
                    href={`/team/messages/${m.id}`} action={t("attention.open")} />
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Panel title={t("leads.title")} action={{ href: "/team/leads", label: t("leads.all") }}>
            {newLeads.length === 0 ? <Empty>{t("leads.none")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair">
                {newLeads.map((l) => (
                  <li key={l.orgId} className="py-2.5 first:pt-0 last:pb-0">
                    <Link href={`/team/leads/${l.orgId}`} className="flex items-center gap-3 hover:text-blue">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{l.name}</span>
                        <span className="block truncate text-xs text-ink-3">
                          {l.deal?.stage?.name ?? t("leads.noDeal")}
                          {l.deal ? ` · ${t(`sources.${l.deal.source}`)}` : ""}
                        </span>
                      </span>
                      <span className="font-mono text-xs text-ink-3">{stamp(format, l.createdAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("activity.title")}>
            {activity.length === 0 ? <Empty>{t("activity.none")}</Empty> : (
              <ul className="flex flex-col gap-3">
                {activity.map((a, i) => (
                  <li key={i} className="flex items-start gap-3 text-sm">
                    <span aria-hidden="true" className={`mt-1.5 size-1.5 shrink-0 rounded-full ${
                      a.kind === "approved" ? "bg-mint" : a.kind === "changes_requested" ? "bg-amber" : "bg-blue"}`} />
                    <span className="min-w-0 flex-1">
                      {a.orgId ? (
                        <Link href={orgHref(a.orgId, a.org)} className="hover:text-blue">
                          {t(`activity.${a.kind}`, { subject: a.subject, org: a.org?.name ?? "none" })}
                        </Link>
                      ) : t(`activity.${a.kind}`, { subject: a.subject, org: "none" })}
                    </span>
                    <span className="shrink-0 font-mono text-xs text-ink-3">{stamp(format, a.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

        </div>
      </div>
    </>
  );
}

// One line in "Needs attention" or "Unread client messages".
function Row({ icon, tone, title, meta, pill, href, action }: {
  icon: ReactNode; tone: "amber" | "mint" | "blue"; title: ReactNode; meta: string; pill: ReactNode; href: string; action: string;
}) {
  const iconTone = { amber: "border-amber/30 bg-amber/10 text-amber", mint: "border-mint/30 bg-mint/10 text-mint", blue: "border-blue/30 bg-blue/10 text-blue" }[tone];
  return (
    <li className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
      <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-xl border ${iconTone}`}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block truncate text-sm text-ink-2">{meta}</span>
      </span>
      {pill}
      <Link href={href} className="shrink-0 rounded-lg border border-hair bg-surface-2 px-3 py-1.5 text-sm hover:border-ink-3">
        {action}
      </Link>
    </li>
  );
}
