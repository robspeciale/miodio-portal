// The Results dashboard itself: what the automations did for one company.
// Drawn on the client's own page (/results) and, for the team, on
// /team/clients/<id>/results. It only draws what it is given; the pages
// check who may see it and fetch the numbers (src/lib/results/queries.ts).
//
// What it shows (plan "Results", Build spec flow 7 step 5):
//   * this month so far: tasks done, hours saved, dollar value;
//   * a month picked with the month picker (default: last month), with the
//     comparison with the month before and one line per automation;
//   * the last 6 months as a line chart that shows each month's numbers
//     when pointed at (src/components/charts/trend-chart.tsx);
//   * for a month with two or more automations, a donut of where the value
//     came from (src/components/charts/donut-chart.tsx);
//   * the past monthly reports, as they were emailed.
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { hoursFrom, toHundredths, type ReportRow } from "@/lib/reports/math";
import { hourTicks } from "@/lib/results/math";
import { comparisonLine, money, monthLabel } from "@/lib/email/templates/value-report";
import type { ResultsData } from "@/lib/results/queries";
import { TrendChart } from "@/components/charts/trend-chart";
import { DonutChart } from "@/components/charts/donut-chart";
import { DateField } from "@/components/ui/date-field";

type Props = {
  data: ResultsData;
  // The page this dashboard sits on; the month picker and the report links
  // come back to it with ?month=YYYY-MM.
  basePath: string;
  // "2026-11" values for the month picker: the picked month and the newest
  // month that may be picked (this month).
  chosen: string;
  max: string;
  // The hourly rate the numbers use, in cents.
  rateCents: number;
  // Anything the page adds at the bottom of the side column (the rate form).
  side?: ReactNode;
};

// A rounded panel with a heading. Kept here so the dashboard looks the same
// inside the client portal and the team's screens.
function Section({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="rounded-3xl border border-hair bg-surface p-5 sm:p-6">
      <h2 id={id} className="mb-4 font-display text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export async function ResultsDashboard({ data, basePath, chosen, max, rateCents, side }: Props) {
  const t = await getTranslations("results");
  const format = await getFormatter();
  // "12.5" hours from a minutes value.
  const hours = (minutes: number) => format.number(hoursFrom(toHundredths(minutes)), { maximumFractionDigits: 1 });
  const sameMonth = data.chosen.month === data.current.month;

  // The three headline numbers of one month.
  const tiles = (row: ReportRow, testId: string) => (
    <dl className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-3 sm:gap-3" data-testid={testId}>
      {[[t("tasks"), format.number(row.tasks_done)], [t("hours"), hours(row.minutes_saved)], [t("value"), money(row.value_cents)]]
        .map(([label, value]) => (
          <div key={label} className="rounded-2xl border border-hair bg-surface-2 p-3 sm:p-4">
            <dt className="text-xs text-ink-3">{label}</dt>
            <dd className="mt-1 font-display text-xl font-semibold sm:text-2xl">{value}</dd>
          </div>
        ))}
    </dl>
  );

  // Where a month's value came from, when two or more automations ran.
  const share = (row: ReportRow) => row.by_automation.filter((a) => a.value_cents > 0).length < 2 ? null : (
    <div className="mt-2 border-t border-hair pt-4">
      <h3 className="mb-3 text-sm font-medium text-ink-2">{t("shareTitle")}</h3>
      <DonutChart label={t("shareChart")} testId="results-share" total={money(row.value_cents)} totalLabel={t("shareTotal")}
        slices={row.by_automation.map((a) => ({ label: a.name, value: a.value_cents, display: money(a.value_cents) }))} />
    </div>
  );

  // One line per automation that ran in the month.
  const table = (row: ReportRow) => row.by_automation.length === 0 ? null : (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{t("byAutomation")}</caption>
        <thead>
          <tr className="text-left text-ink-3">
            <th scope="col" className="py-1.5 font-normal">{t("automation")}</th>
            <th scope="col" className="py-1.5 text-right font-normal">{t("tasks")}</th>
            <th scope="col" className="py-1.5 text-right font-normal">{t("hours")}</th>
            <th scope="col" className="py-1.5 text-right font-normal">{t("value")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hair">
          {row.by_automation.map((a) => (
            <tr key={a.automation_id}>
              <td className="py-2 pr-3">{a.name}</td>
              <td className="py-2 text-right">{format.number(a.tasks_done)}</td>
              <td className="py-2 text-right">{hours(a.minutes_saved)}</td>
              <td className="py-2 text-right">{money(a.value_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-6">
      <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
        <Section id="results-now" title={t("thisMonth", { month: monthLabel(data.current.month) })}>
          {tiles(data.current, "results-current")}
          <p className="mt-3 text-sm text-ink-2">
            {/* No "up or down" line here: a month still running would always
                look worse than a whole month before it. */}
            {data.current.runs === 0 ? t("noRunsYet") : t("soFar")}
          </p>
          {sameMonth && <div className="mt-4 flex flex-col gap-4">{table(data.current)}{share(data.current)}</div>}
        </Section>

        {!sameMonth && (
          <Section id="results-month" title={monthLabel(data.chosen.month)}>
            {data.chosen.runs === 0 ? <p className="text-sm text-ink-3">{t("noRuns")}</p> : (
              <div className="flex flex-col gap-4">
                {tiles(data.chosen, "results-chosen")}
                <p className="text-sm text-ink-2">{comparisonLine(data.chosen)}</p>
                {table(data.chosen)}
                {share(data.chosen)}
              </div>
            )}
          </Section>
        )}

        <Section id="results-trend" title={t("trendTitle")}>
          {/* Panelo-style line chart: the line follows hours saved; pointing
              at a month (or using the arrow keys) shows its value, hours and
              tasks. The words are formatted here, on the server. */}
          <TrendChart
            testId="results-trend"
            label={t("trendChart")}
            lastIsPartial={data.trend.at(-1)?.month === data.current.month}
            partialLabel={t("trendSoFar")}
            ticks={hourTicks(Math.max(0, ...data.trend.map((b) => b.minutesHundredths / 100 / 60)))
              .map((h) => ({ value: h, label: t("hoursShort", { hours: format.number(h) }) }))}
            points={data.trend.map((bar) => {
              const when = new Date(`${bar.month}T12:00:00Z`);
              return {
                value: bar.minutesHundredths / 100 / 60,
                label: format.dateTime(when, { month: "short", timeZone: "UTC" }),
                title: monthLabel(bar.month),
                rows: [
                  [t("value"), money(bar.valueCents)],
                  [t("hours"), hours(bar.minutesHundredths / 100)],
                  [t("tasks"), format.number(bar.tasksDone)],
                ],
              };
            })}
          />
          <p className="mt-3 text-xs text-ink-3">{t("trendNote")}</p>
        </Section>
      </div>

      <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
        <Section id="results-pick" title={t("pickTitle")}>
          {/* A plain GET form: picks another month (the picker fills "month"). */}
          <form action={basePath} className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1">
              <span className="text-xs text-ink-3">{t("month")}</span>
              <DateField mode="month" name="month" defaultValue={chosen} max={max} required className="w-full rounded-lg border border-hair bg-surface-2 px-3 py-2 text-sm focus:border-blue focus:outline-none" />
            </label>
            <button type="submit" className="rounded-lg border border-hair bg-surface-2 px-3.5 py-2 text-sm font-medium hover:border-ink-3">
              {t("show")}
            </button>
          </form>
        </Section>

        <Section id="results-past" title={t("pastTitle")}>
          {data.past.length === 0 ? <p className="text-sm text-ink-3">{t("noReports")}</p> : (
            <ul className="divide-y divide-hair" data-testid="results-past">
              {data.past.map((r) => (
                <li key={r.month}>
                  <Link href={`${basePath}?month=${r.month.slice(0, 7)}`}
                    className="flex items-baseline gap-3 py-2.5 text-sm hover:text-blue">
                    <span className="flex-1 font-medium">{monthLabel(r.month)}</span>
                    <span className="text-ink-2">{t("pastLine", { hours: hours(r.minutes_saved), tasks: format.number(r.tasks_done) })}</span>
                    <span className="font-medium">{money(r.value_cents)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-ink-3">{t("pastNote")}</p>
        </Section>

        <p className="text-xs text-ink-3">{t("how", { rate: money(rateCents) })}</p>
        {side}
      </div>
    </div>
  );
}
