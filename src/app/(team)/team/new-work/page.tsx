// New work (/team/new-work): every new-work request a client sent to the
// team, newest first, for the companies this person reaches (managers: their
// assigned companies; admins and superadmins: all; the database decides).
// Each one opens its page, where "Create quote draft" turns it into a quote.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listTeamRequests } from "@/lib/new-work/queries";
import { Empty, PageHeader, Panel } from "@/components/team/parts";
import { RequestStatusPill } from "@/components/new-work/parts";

export default async function TeamNewWorkPage() {
  await guardPage("/team/new-work");
  const t = await getTranslations("newWork.team");
  const format = await getFormatter();
  const requests = await listTeamRequests();
  const waiting = requests.filter((r) => r.status === "submitted").length;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: waiting })} />
      <Panel>
        {requests.length === 0 ? <Empty>{t("none")}</Empty> : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                <th className="pr-4 pb-3 font-normal">{t("columns.request")}</th>
                <th className="pr-4 pb-3 font-normal">{t("columns.company")}</th>
                <th className="pr-4 pb-3 font-normal">{t("columns.status")}</th>
                <th className="pb-3 text-right font-normal">{t("columns.sent")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hair">
              {requests.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 pr-4">
                    <Link href={`/team/new-work/${r.id}`} className="font-medium hover:text-blue">{r.scope.title || t("untitled")}</Link>
                  </td>
                  <td className="py-3 pr-4 text-ink-2">{r.orgName}</td>
                  <td className="py-3 pr-4"><RequestStatusPill status={r.status} /></td>
                  <td className="py-3 text-right text-ink-3">
                    {format.dateTime(new Date(r.submittedAt ?? r.createdAt), { dateStyle: "medium" })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
