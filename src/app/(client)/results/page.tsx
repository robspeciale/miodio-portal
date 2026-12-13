// Results (/results?month=YYYY-MM): what the client's automations did for
// the company: tasks done, hours saved and what that time was worth, this
// month so far and for any month picked, one line per automation, the last
// 6 months as bars, and the past monthly reports (plan "Results"; Build
// spec flow 7). The dashboard itself is src/components/results/dashboard.tsx.
//
// Needs results.view (client Owners and Members). People who may change the
// company's settings (org.settings: the Owner) also set the hourly rate here
// (it moved from Settings > Alerts). While the team views the portal as the
// client the page is read-only: the rate form is hidden.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { getReportOrg } from "@/lib/reports/queries";
import { DEFAULT_TIME_ZONE, parseMonth } from "@/lib/reports/math";
import { chosenMonth, currentMonthAt, monthParam } from "@/lib/results/math";
import { getResults } from "@/lib/results/queries";
import { Card } from "@/components/client/parts";
import { ResultsDashboard } from "@/components/results/dashboard";
import { HourlyRatePanel } from "@/components/reports/hourly-rate-panel";

export default async function ResultsPage({ searchParams }: PageProps<"/results">) {
  const { state } = await guardPage("/results");
  const t = await getTranslations("results");
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

  const header = (
    <header className="mb-6 lg:mb-8">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
      <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
      <p className="mt-2 max-w-2xl text-ink-2">{t("subtitle")}</p>
    </header>
  );

  const current = await getCurrentOrg();
  if (!current) return <>{header}<Card><p className="text-ink-2">{t("noOrg")}</p></Card></>;
  const [mayView, org] = await Promise.all([can("results.view", current.id), getReportOrg(current.id)]);
  if (!mayView || !org) return <>{header}<Card><p className="text-ink-2">{t("noAccess")}</p></Card></>;

  // The month to show: from the address (never in the future), or last month.
  const now = new Date();
  const thisMonth = currentMonthAt(now, org.timeZone || DEFAULT_TIME_ZONE);
  const month = chosenMonth(parseMonth(one(query.month)), thisMonth);
  const data = await getResults(org, month, now);

  return (
    <>
      {header}
      <ResultsDashboard data={data} basePath="/results" chosen={monthParam(month)} max={monthParam(thisMonth)}
        rateCents={org.hourlyRateCents}
        // The rate form checks org.settings itself; never while viewing as.
        side={state.viewingAs ? null : <HourlyRatePanel result={one(query.rate)} />} />
    </>
  );
}
