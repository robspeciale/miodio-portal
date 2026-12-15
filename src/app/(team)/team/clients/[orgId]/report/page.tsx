// One client's monthly value report, for the team
// (/team/clients/<company id>/report?month=YYYY-MM).
//
// What it shows (Build spec, flow 7):
//   * the month's numbers worked out NOW from the logged runs: tasks done,
//     hours saved, dollar value at the company's hourly rate, one line per
//     automation, and the comparison with the month before. This is exactly
//     what the email would say if sent now;
//   * whether the report for that month was sent, when, how often and to
//     how many people;
//   * "Send" / "Send again": emails it to the company's people who hold
//     results.view (their alert choices apply). It recomputes first, so
//     late runs are included, and writes an audit entry in your name;
//   * the company's hourly rate, editable by people with org.settings.
// Staff with results.view for this company only (its manager, admins,
// superadmins). The database checks every read again.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/team/queries";
import { stamp } from "@/lib/team/format";
import { getReportOrg, previewReport } from "@/lib/reports/queries";
import { resendValueReport, saveHourlyRate } from "@/lib/reports/actions";
import { DEFAULT_TIME_ZONE, hoursFrom, monthKey, parseMonth, reportMonthAt, toHundredths } from "@/lib/reports/math";
import { comparisonLine, money, monthLabel } from "@/lib/email/templates/value-report";
import { Empty, Field, PageHeader, Panel, Pill, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { BackIcon } from "@/components/client/icons";
import { Toast } from "@/components/ui/toast";
import { DateField } from "@/components/ui/date-field";

// Only these result keys are ever shown (from the address, after an action).
const SENT = ["sent", "noRuns", "failed", "notAllowed", "invalid"] as const;
const RATE = ["saved", "invalid", "notAllowed", "failed"] as const;
const pick = <T extends string>(list: readonly T[], v: unknown) => list.find((k) => k === v);

export default async function TeamReportPage({ params, searchParams }: PageProps<"/team/clients/[orgId]/report">) {
  const { orgId } = await params;
  const here = `/team/clients/${orgId}/report`;
  const { state } = await guardPage(here);
  if (!isUuid(orgId) || !state.staffRole) notFound();
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

  const [org, mayView, mayEditRate] = await Promise.all([
    getReportOrg(orgId), can("results.view", orgId), can("org.settings", orgId),
  ]);
  if (!org || !mayView) notFound();

  // The month to show: from the address, or last month in New York time.
  const month = parseMonth(one(query.month)) ?? reportMonthAt(new Date(), DEFAULT_TIME_ZONE);
  const key = monthKey(month);
  const { report, saved } = await previewReport(org, month, key);

  const t = await getTranslations("valueReport.team");
  const e = await getTranslations("valueReport.email");
  const format = await getFormatter();
  const sent = pick(SENT, one(query.sent));
  const rate = pick(RATE, one(query.rate));
  const hours = (minutes: number) => format.number(hoursFrom(toHundredths(minutes)), { maximumFractionDigits: 1 });
  const monthValue = key.slice(0, 7);

  return (
    <>
      <Link href={`/team/clients/${orgId}`} className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("back")}
      </Link>
      <div className="mt-4">
        <PageHeader eyebrow={`${org.name} · ${t("eyebrow")}`} title={t("title", { month: monthLabel(key) })} summary={t("intro")}
          right={saved?.sent_at ? <Pill tone="blue">{t("sentPill")}</Pill> : <Pill>{t("notSentPill")}</Pill>} />
      </div>

      {/* Done: a pop-up. A problem: a red bar that stays. */}
      {sent === "sent" && <Toast clear={["sent"]}>{t(`sentResult.${sent}`)}</Toast>}
      {rate === "saved" && <Toast clear={["rate"]}>{t(`rateResult.${rate}`)}</Toast>}
      {((sent && sent !== "sent") || (rate && rate !== "saved")) && (
        <div className="mb-5 flex flex-col gap-2">
          {sent && sent !== "sent" && (
            <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`sentResult.${sent}`)}</p>
          )}
          {rate && rate !== "saved" && (
            <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`rateResult.${rate}`)}</p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel title={t("preview")}>
          {report.runs === 0 ? <Empty>{t("noRuns")}</Empty> : (
            <div className="flex flex-col gap-4" data-testid="value-report-preview">
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {[[e("tasks"), format.number(report.tasks_done)], [e("hours"), hours(report.minutes_saved)], [e("value"), money(report.value_cents)]]
                  .map(([label, value]) => (
                    <div key={label} className="rounded-xl border border-hair bg-surface-2 p-3">
                      <dt className="text-xs text-ink-3">{label}</dt>
                      <dd className="mt-1 font-display text-2xl font-semibold">{value}</dd>
                    </div>
                  ))}
              </dl>
              <p className="text-sm text-ink-2">{comparisonLine(report)}</p>
              <div className="overflow-x-auto">
                {/* Scrolls sideways on its own if a phone is too narrow for every column. */}
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-ink-3">
                    <th className="py-1.5 font-normal">{e("automation")}</th>
                    <th className="py-1.5 text-right font-normal">{e("tasks")}</th>
                    <th className="py-1.5 text-right font-normal">{e("hours")}</th>
                    <th className="py-1.5 text-right font-normal">{e("value")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hair">
                  {report.by_automation.map((a) => (
                    <tr key={a.automation_id}>
                      <td className="py-1.5">{a.name}</td>
                      <td className="py-1.5 text-right">{format.number(a.tasks_done)}</td>
                      <td className="py-1.5 text-right">{hours(a.minutes_saved)}</td>
                      <td className="py-1.5 text-right">{money(a.value_cents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
              <p className="text-xs text-ink-3">{e("how", { rate: money(report.hourly_rate_cents) })}</p>
            </div>
          )}
        </Panel>

        <div className="flex min-w-0 flex-col gap-5">
          <Panel title={t("monthTitle")}>
            {/* A plain GET form: picks another month, no JavaScript needed. */}
            <form className="flex items-end gap-2">
              <Field label={t("month")} className="flex-1">
                <DateField mode="month" name="month" defaultValue={monthValue} className={input} required />
              </Field>
              <button type="submit" className={buttonSecondary}>{t("show")}</button>
            </form>
          </Panel>

          <Panel title={t("sendTitle")}>
            <p className="mb-3 text-sm text-ink-2">
              {saved?.sent_at
                ? t("sentLine", { date: stamp(format, saved.last_sent_at ?? saved.sent_at), count: saved.send_count, people: saved.last_recipients })
                : t("notSentLine")}
            </p>
            {report.runs > 0 && (
              <form action={resendValueReport}>
                <input type="hidden" name="org" value={org.id} />
                <input type="hidden" name="month" value={monthValue} />
                <button type="submit" className={buttonPrimary}>{saved?.sent_at ? t("sendAgain") : t("send")}</button>
              </form>
            )}
          </Panel>

          <Panel title={t("rateTitle")}>
            <p className="mb-3 text-sm text-ink-2">{t("rateLine", { rate: money(org.hourlyRateCents) })}</p>
            {mayEditRate && (
              <form action={saveHourlyRate} className="flex items-end gap-2">
                <input type="hidden" name="org" value={org.id} />
                <input type="hidden" name="from" value="team" />
                <input type="hidden" name="month" value={monthValue} />
                <Field label={t("rateLabel")} className="flex-1">
                  <input name="rate" inputMode="decimal" required defaultValue={(org.hourlyRateCents / 100).toFixed(2)} className={input} />
                </Field>
                <button type="submit" className={buttonSecondary}>{t("rateSave")}</button>
              </form>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
