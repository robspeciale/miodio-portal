// Leads list (/team/leads): the simple stage 1 list of lead companies. The
// pipeline board (/team/pipeline) shows the same deals as cards in columns;
// a link at the top opens it. One row per lead: its deal's stage, where
// it came from, its booking and when anything last happened.
// A manager sees only their own leads; admins see all (the database decides).
import Link from "next/link";
import { DataTable } from "@/components/team/data-table";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listLeads } from "@/lib/team/queries";
import { readNotices } from "@/lib/team/notices";
import { moment, stamp } from "@/lib/team/format";
import { Empty, Notices, PageHeader, Panel } from "@/components/team/parts";
import { BookingPill, StagePill } from "@/components/team/lead-bits";

export default async function LeadsPage({ searchParams }: PageProps<"/team/leads">) {
  await guardPage("/team/leads");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("team.leads");
  const d = await getTranslations("team.dashboard");
  const p = await getTranslations("pipeline");
  const chats = await getTranslations("intake.chats");
  const format = await getFormatter();
  const leads = await listLeads();

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: leads.length })}
        right={
          <div className="flex flex-wrap gap-4">
            <Link href="/team/leads/chats" className="text-sm font-medium text-blue hover:underline">{chats("open")}</Link>
            <Link href="/team/pipeline" className="text-sm font-medium text-blue hover:underline">{p("openBoard")}</Link>
          </div>
        } />
      <Notices {...notices} />
      <Panel>
        {leads.length === 0 ? <Empty>{t("none")}</Empty> : (
          <DataTable caption={t("title")} testId="leads-table"
            columns={[
              { label: t("columns.company") },
              { label: t("columns.stage") },
              { label: t("columns.source"), cellClass: "py-3 text-ink-2" },
              { label: t("columns.booking") },
              { label: t("columns.owner"), cellClass: "py-3 text-ink-2" },
              { label: t("columns.lastActivity"), align: "right", cellClass: "py-3 font-mono text-xs text-ink-3" },
            ]}
            rows={leads.map((l) => ({
              key: l.orgId,
              className: "align-middle",
              // The stage sorts in board order; bookings by their time.
              sort: [l.name, l.deal?.stage?.position ?? null, l.deal ? d(`sources.${l.deal.source}`) : null,
                l.booking?.startsAt ?? null, l.deal?.ownerName ?? null, l.lastActivity || null],
              text: [l.name, l.deal?.stage?.name, l.deal ? d(`sources.${l.deal.source}`) : "", l.deal?.ownerName].filter(Boolean).join(" "),
              cells: [
                <Link key="n" href={`/team/leads/${l.orgId}`} className="font-medium hover:text-blue">{l.name}</Link>,
                l.deal?.stage ? <StagePill key="s" stage={l.deal.stage} /> : <span key="s" className="text-ink-3">{t("noDeal")}</span>,
                l.deal ? d(`sources.${l.deal.source}`) : "",
                l.booking ? (
                  <span key="b" className="flex items-center gap-2">
                    <BookingPill status={l.booking.status} />
                    <span className="text-ink-2">{moment(format, l.booking.startsAt)}</span>
                  </span>
                ) : <span key="b" className="text-ink-3">{t("noBooking")}</span>,
                l.deal?.ownerName ?? t("noOwner"),
                l.lastActivity ? stamp(format, l.lastActivity) : "",
              ],
            }))}
          />
        )}
      </Panel>
    </>
  );
}
