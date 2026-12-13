// One client's Results dashboard, for the team
// (/team/clients/<company id>/results?month=YYYY-MM): exactly what the
// client sees on their own /results page (the same component,
// src/components/results/dashboard.tsx), opened from the client workspace.
//
// Staff with results.view for this company only (its manager, admins,
// superadmins); the database checks every read again. The hourly rate and
// "send the report again" stay on the team's value report page (./report),
// linked from here.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/team/queries";
import { getReportOrg } from "@/lib/reports/queries";
import { DEFAULT_TIME_ZONE, parseMonth } from "@/lib/reports/math";
import { chosenMonth, currentMonthAt, monthParam } from "@/lib/results/math";
import { getResults } from "@/lib/results/queries";
import { ResultsDashboard } from "@/components/results/dashboard";
import { PageHeader } from "@/components/team/parts";
import { BackIcon } from "@/components/client/icons";

export default async function TeamResultsPage({ params, searchParams }: PageProps<"/team/clients/[orgId]/results">) {
  const { orgId } = await params;
  const here = `/team/clients/${orgId}/results`;
  const { state } = await guardPage(here);
  if (!isUuid(orgId) || !state.staffRole) notFound();
  const [org, mayView] = await Promise.all([getReportOrg(orgId), can("results.view", orgId)]);
  if (!org || !mayView) notFound();

  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const now = new Date();
  const thisMonth = currentMonthAt(now, org.timeZone || DEFAULT_TIME_ZONE);
  const month = chosenMonth(parseMonth(one(query.month)), thisMonth);
  const data = await getResults(org, month, now);
  const t = await getTranslations("results.team");

  return (
    <>
      <Link href={`/team/clients/${orgId}`} className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("back")}
      </Link>
      <div className="mt-4">
        <PageHeader eyebrow={`${org.name} · ${t("eyebrow")}`} title={t("title")} summary={t("intro")}
          right={
            <Link href={`/team/clients/${orgId}/report?month=${monthParam(month)}`}
              className="inline-flex items-center gap-2 rounded-xl border border-hair bg-surface px-4 py-2 text-sm font-medium hover:border-ink-3">
              {t("report")}
            </Link>
          } />
      </div>
      <ResultsDashboard data={data} basePath={here} chosen={monthParam(month)} max={monthParam(thisMonth)}
        rateCents={org.hourlyRateCents} />
    </>
  );
}
