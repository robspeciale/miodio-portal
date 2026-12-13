// Leads list (/team/leads): the simple stage 1 list of lead companies. The
// pipeline board (/team/pipeline) shows the same deals as cards in columns;
// a link at the top opens it. One row per lead: its deal's stage, where
// it came from, its booking and when anything last happened.
// A manager sees only their own leads; admins see all (the database decides).
import Link from "next/link";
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
  const format = await getFormatter();
  const leads = await listLeads();

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: leads.length })}
        right={<Link href="/team/pipeline" className="text-sm font-medium text-blue hover:underline">{p("openBoard")}</Link>} />
      <Notices {...notices} />
      <Panel>
        {leads.length === 0 ? <Empty>{t("none")}</Empty> : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                <th className="pr-4 pb-3 font-normal">{t("columns.company")}</th>
                <th className="pr-4 pb-3 font-normal">{t("columns.stage")}</th>
                <th className="pr-4 pb-3 font-normal">{t("columns.source")}</th>
                <th className="pr-4 pb-3 font-normal">{t("columns.booking")}</th>
                <th className="pr-4 pb-3 font-normal">{t("columns.owner")}</th>
                <th className="pb-3 text-right font-normal">{t("columns.lastActivity")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hair">
              {leads.map((l) => (
                <tr key={l.orgId} className="align-middle">
                  <td className="py-3 pr-4">
                    <Link href={`/team/leads/${l.orgId}`} className="font-medium hover:text-blue">{l.name}</Link>
                  </td>
                  <td className="py-3 pr-4">{l.deal?.stage ? <StagePill stage={l.deal.stage} /> : <span className="text-ink-3">{t("noDeal")}</span>}</td>
                  <td className="py-3 pr-4 text-ink-2">{l.deal ? d(`sources.${l.deal.source}`) : ""}</td>
                  <td className="py-3 pr-4">
                    {l.booking ? (
                      <span className="flex items-center gap-2">
                        <BookingPill status={l.booking.status} />
                        <span className="text-ink-2">{moment(format, l.booking.startsAt)}</span>
                      </span>
                    ) : <span className="text-ink-3">{t("noBooking")}</span>}
                  </td>
                  <td className="py-3 pr-4 text-ink-2">{l.deal?.ownerName ?? t("noOwner")}</td>
                  <td className="py-3 text-right font-mono text-xs text-ink-3">{l.lastActivity ? stamp(format, l.lastActivity) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
