// New work (/team/new-work): every new-work request a client sent to the
// team, newest first, for the companies this person reaches (managers: their
// assigned companies; admins and superadmins: all; the database decides).
// Each one opens its page, where "Create quote draft" turns it into a quote.
import Link from "next/link";
import { DataTable } from "@/components/team/data-table";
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
          <DataTable caption={t("title")} testId="new-work-table"
            columns={[
              { label: t("columns.request") },
              { label: t("columns.company"), cellClass: "py-3 text-ink-2" },
              { label: t("columns.status") },
              { label: t("columns.sent"), align: "right", cellClass: "py-3 text-ink-3" },
            ]}
            rows={requests.map((r) => ({
              key: r.id,
              sort: [r.scope.title || t("untitled"), r.orgName, r.status, r.submittedAt ?? r.createdAt],
              cells: [
                <Link key="t" href={`/team/new-work/${r.id}`} className="font-medium hover:text-blue">{r.scope.title || t("untitled")}</Link>,
                r.orgName,
                <RequestStatusPill key="s" status={r.status} />,
                format.dateTime(new Date(r.submittedAt ?? r.createdAt), { dateStyle: "medium" }),
              ],
            }))}
          />
        )}
      </Panel>
    </>
  );
}
