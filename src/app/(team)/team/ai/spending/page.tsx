// /team/ai/spending: this month's AI spending against the cap (calendar
// month, UTC), with a simple bar, the projected month total and a line of
// the running total day by day, and the
// spending settings: the cap, the alert points, the saver point, the limit
// per conversation, and the fallback and saver models.
// llm.manage changes the settings; ops.view reads the page only.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, getMonth, getSettings, listModels, usageByDay } from "@/lib/ai/queries";
import { readAiNotices } from "@/lib/ai/notices";
import { saveSpendingAction } from "@/lib/ai/actions";
import { centsToMicro, formatMicroUsd } from "@/lib/ai/cost";
import { isPaused, isSaverOn } from "@/lib/ai/cap";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { Field, Panel, Pill, buttonPrimary, input } from "@/components/team/parts";
import { CssSize } from "@/components/charts/css-size";
import { TrendChart } from "@/components/charts/trend-chart";
import { niceTicks } from "@/lib/charts/ticks";
import { runningByDay } from "@/lib/charts/series";

const cents = (c: number) => (c / 100).toFixed(2);

export default async function SpendingPage({ searchParams }: PageProps<"/team/ai/spending">) {
  await guardPage("/team/ai/spending");
  const access = await aiAccess();
  if (!access.read) return <AiNotAllowed />;
  const t = await getTranslations("ai.spending");
  const [settings, month, models] = await Promise.all([getSettings(), getMonth(), listModels()]);
  if (!settings) return <AiNotAllowed />;
  // The month so far, day by day, as a running total (for the line chart).
  const days = runningByDay(month.month, (await usageByDay(month.month)).map((d) => ({ day: d.day, amount: d.cost, calls: d.calls })));
  const dayFmt = (day: string, opts: Intl.DateTimeFormatOptions) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });

  const cap = centsToMicro(settings.monthly_cap_cents);
  const share = cap > 0 ? Math.min(month.spend / cap, 1) : 0;
  const status = isPaused(month.spend, settings) ? "paused" : isSaverOn(month.spend, settings) ? "saver" : "normal";
  const tone = status === "paused" ? "red" : status === "saver" ? "amber" : "blue";
  const name = (id: string | null) => models.find((m) => m.id === id)?.name ?? t("none");
  const monthLabel = new Date(`${month.month}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <AiFrame tab="spending" manage={access.manage} notices={readAiNotices(await searchParams)}>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex flex-col gap-5">
          <Panel title={t("thisMonth", { month: monthLabel })} pill={<Pill tone={tone}>{t(`status.${status}`)}</Pill>}>
            <p className="font-display text-3xl font-semibold" data-testid="ai-spend">
              {formatMicroUsd(month.spend)} <span className="text-base font-normal text-ink-3">{t("ofCap", { cap: `$${cents(settings.monthly_cap_cents)}` })}</span>
            </p>
            {/* The bar: how much of the cap is used, with marks at the alert and saver points. */}
            <div className="relative mt-4 h-3 rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={Math.round(share * 100)} aria-label={t("barLabel")}>
              <CssSize percent={share * 100} className={`block h-3 rounded-full ${status === "paused" ? "bg-red" : status === "saver" ? "bg-amber" : "bg-blue"}`} />
              {[...settings.alert_percents, settings.saver_percent].map((p, i) => (
                <CssSize key={`${p}-${i}`} percent={p} prop="left" className="absolute top-0 h-3 w-px bg-ink-3" />
              ))}
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-4 text-sm md:grid-cols-3">
              <div><dt className="text-ink-3">{t("used")}</dt><dd className="font-mono">{Math.round(share * 100)}%</dd></div>
              <div><dt className="text-ink-3">{t("projected")}</dt>
                <dd className={`font-mono ${month.projected > cap ? "text-red" : ""}`}>{formatMicroUsd(month.projected)}</dd></div>
              <div><dt className="text-ink-3">{t("calls")}</dt><dd className="font-mono">{month.calls}</dd></div>
            </dl>
            <p className="mt-4 text-xs text-ink-3">{t("projectionNote")}</p>
          </Panel>

          {/* The month so far: the line is the running total, so it climbs
              toward the cap; pointing at a day shows that day's spend. */}
          {days.length > 1 && (
            <Panel title={t("dailyTitle")}>
              <TrendChart
                testId="ai-spend-trend"
                label={t("dailyChart")}
                lastIsPartial
                partialLabel={t("today")}
                ticks={niceTicks(Math.max(0, ...days.map((d) => d.running / 1_000_000))).map((v) => ({ value: v, label: `$${v}` }))}
                points={days.map((d) => ({
                  value: d.running / 1_000_000,
                  label: dayFmt(d.day, { day: "numeric" }),
                  title: dayFmt(d.day, { weekday: "short", month: "short", day: "numeric" }),
                  rows: [
                    [t("monthToDate"), formatMicroUsd(d.running)],
                    [t("thatDay"), formatMicroUsd(d.amount)],
                    [t("calls"), String(d.calls)],
                  ],
                }))}
              />
            </Panel>
          )}

          <Panel title={t("eventsTitle")}>
            {month.events.length === 0 ? <p className="text-sm text-ink-3">{t("noEvents")}</p> : (
              <ul className="flex flex-wrap gap-2">
                {month.events.map((e) => (
                  <li key={e}><Pill tone={e === "paused" ? "red" : "amber"}>
                    {e.startsWith("alert_") ? t("events.alert", { percent: e.slice(6) }) : t(`events.${e}`)}
                  </Pill></li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <Panel title={t("settingsTitle")}>
          {access.manage ? (
            <form action={saveSpendingAction} className="flex flex-col gap-3">
              <Field label={t("cap")}>
                <input name="cap" defaultValue={cents(settings.monthly_cap_cents)} inputMode="decimal" required className={input} />
              </Field>
              <Field label={t("alerts")}>
                <input name="alerts" defaultValue={settings.alert_percents.join(", ")} required className={input} />
              </Field>
              <Field label={t("saverPercent")}>
                <input name="saverPercent" type="number" min={1} max={99} defaultValue={settings.saver_percent} required className={input} />
              </Field>
              <Field label={t("limit")}>
                <input name="limit" defaultValue={cents(settings.conversation_limit_cents)} inputMode="decimal" required className={input} />
              </Field>
              <Field label={t("defaultModel")}>
                <select name="defaultModel" defaultValue={settings.default_model_id} className={input}>
                  {models.map((m) => <option key={m.id} value={m.id} disabled={!m.active}>{m.name}</option>)}
                </select>
              </Field>
              <Field label={t("backupModel")}>
                <select name="backupModel" defaultValue={settings.backup_model_id ?? ""} className={input}>
                  <option value="">{t("none")}</option>
                  {models.map((m) => <option key={m.id} value={m.id} disabled={!m.active}>{m.name}</option>)}
                </select>
              </Field>
              <Field label={t("saverModel")}>
                <select name="saverModel" defaultValue={settings.saver_model_id} className={input}>
                  {models.map((m) => <option key={m.id} value={m.id} disabled={!m.active}>{m.name}</option>)}
                </select>
              </Field>
              <p className="text-xs text-ink-3">{t("pauseNote")}</p>
              <div><button type="submit" className={buttonPrimary}>{t("save")}</button></div>
            </form>
          ) : (
            <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 sm:grid-cols-[11rem_1fr] sm:gap-x-0 gap-y-2 text-sm">
              <dt className="text-ink-3">{t("cap")}</dt><dd>${cents(settings.monthly_cap_cents)}</dd>
              <dt className="text-ink-3">{t("alerts")}</dt><dd>{settings.alert_percents.map((p) => `${p}%`).join(", ")}</dd>
              <dt className="text-ink-3">{t("saverPercent")}</dt><dd>{settings.saver_percent}%</dd>
              <dt className="text-ink-3">{t("limit")}</dt><dd>${cents(settings.conversation_limit_cents)}</dd>
              <dt className="text-ink-3">{t("defaultModel")}</dt><dd>{name(settings.default_model_id)}</dd>
              <dt className="text-ink-3">{t("backupModel")}</dt><dd>{name(settings.backup_model_id)}</dd>
              <dt className="text-ink-3">{t("saverModel")}</dt><dd>{name(settings.saver_model_id)}</dd>
            </dl>
          )}
        </Panel>
      </div>
    </AiFrame>
  );
}
