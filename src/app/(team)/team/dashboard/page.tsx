// /team/dashboard: the ops dashboard (plan, "What your team sees >
// Dashboard"). It opens on what needs attention (overdue approvals, failed
// payments, quotes waiting for approval). Below: recurring revenue, money
// collected (this month vs last), renewals in the next 14 days, the
// pipeline, this week's sessions and calls, and manager workload.
//
// Who sees what (plan, "Who can do what"):
//   * ops.view (admins and superadmins): everything above.
//   * any other team member (managers): only their own workload row.
// The database enforces the same split (migration
// 20261213101000_ops_dashboard.sql), so this page only decides which
// sections to ask for; it never filters rows itself.
//
// Visuals stay simple on purpose: number tiles, small tables, plain CSS
// bars and one line chart of money per month (src/components/charts).
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { dollars } from "@/lib/team/format";
import {
  getMoney, listAttention, listMoneyByMonth, listPipeline, listRenewals, listSessions, listWorkload,
  type AttentionItem, type Workload,
} from "@/lib/ops/queries";
import { barPercent, changePercent, countByKind, groupByDay, netCents, openPipeline } from "@/lib/ops/math";
import { Avatar } from "@/components/people/avatar";
import { getPhotos } from "@/lib/profile/queries";
import { Empty, PageHeader, Panel, Pill, StatTile, type Tone } from "@/components/team/parts";
import { CssSize } from "@/components/charts/css-size";
import { TrendChart } from "@/components/charts/trend-chart";
import { niceTicks } from "@/lib/charts/ticks";

// The zone "this week" and "this month" are counted in (same as the database).
const ZONE = "America/New_York";

// Where each "needs attention" line opens.
const attentionHref = (item: AttentionItem) =>
  item.kind === "quote_waiting" ? `/team/quotes/${item.id}`
    : item.kind === "failed_payment" ? "/team/billing"
      : item.orgId ? `/team/clients/${item.orgId}` : "/team";

const ATTENTION_TONE: Record<AttentionItem["kind"], Tone> = {
  overdue_approval: "amber", failed_payment: "red", quote_waiting: "blue",
};

export default async function OpsDashboard() {
  await guardPage("/team/dashboard");
  const t = await getTranslations("ops");
  const format = await getFormatter();
  // Cents to "$1,500" (whole dollars, like the rest of the team screens).
  const usd = (cents: number) => dollars(format, cents / 100);
  const full = await can("ops.view");

  // A manager: only their own workload.
  if (!full) {
    const workload = await listWorkload();
    return (
      <>
        <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("ownSummary")} />
        <WorkloadPanel rows={workload} title={t("workload.ownTitle")} usd={usd} t={t} />
      </>
    );
  }

  const [attention, money, renewals, pipeline, sessions, workload, moneyMonths] = await Promise.all([
    listAttention(), getMoney(), listRenewals(), listPipeline(), listSessions(), listWorkload(), listMoneyByMonth(6),
  ]);
  // Net money per month for the line chart, in whole dollars.
  const netDollars = moneyMonths.map((m) => netCents(m.collectedCents, m.returnedCents) / 100);
  const counts = countByKind(attention);
  const netThis = netCents(money.thisMonth.collected, money.thisMonth.returned);
  const netLast = netCents(money.lastMonth.collected, money.lastMonth.returned);
  const netLastToDate = netCents(money.lastMonthToDate.collected, money.lastMonthToDate.returned);
  const change = changePercent(netThis, netLastToDate);
  const open = openPipeline(pipeline);
  const maxDeals = Math.max(0, ...pipeline.map((s) => s.deals));
  const days = groupByDay(sessions, ZONE);

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")}
        summary={t("summary", { count: attention.length })} />

      {/* What needs someone now: three counts, then the lines themselves. */}
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatTile testId="ops-overdue" label={t("attention.overdue_approval")} value={counts.overdue_approval} tone="amber"
          hint={t("attention.overdueHint")} />
        <StatTile testId="ops-failed" label={t("attention.failed_payment")} value={counts.failed_payment} tone="red"
          hint={t("attention.failedHint")} href="/team/billing" />
        <StatTile testId="ops-quotes" label={t("attention.quote_waiting")} value={counts.quote_waiting} tone="blue"
          hint={t("attention.quotesHint")} href="/team/quotes" />
      </div>

      <Panel title={t("attention.title")} className="mb-5"
        pill={attention.length > 0 ? <Pill tone="amber">{t("attention.count", { count: attention.length })}</Pill> : undefined}>
        {attention.length === 0 ? <Empty>{t("attention.none")}</Empty> : (
          <ul className="flex flex-col divide-y divide-hair">
            {attention.map((item) => (
              <li key={`${item.kind}-${item.id}`} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                <Pill tone={ATTENTION_TONE[item.kind]}>{t(`attention.${item.kind}`)}</Pill>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {item.title} <span className="text-ink-3">· {item.orgName ?? t("noCompany")}</span>
                  </span>
                  <span className="block truncate text-sm text-ink-2">
                    {t("attention.waited", { count: item.days })}
                    {item.amountCents !== null && item.amountCents > 0 ? ` · ${usd(item.amountCents)}` : ""}
                  </span>
                </span>
                <Link href={attentionHref(item)}
                  className="shrink-0 rounded-lg border border-hair bg-surface-2 px-3 py-1.5 text-sm hover:border-ink-3">
                  {t("open")}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {/* Money: recurring revenue and what came in. */}
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <MoneyTile testId="ops-mrr" label={t("money.mrr")} value={usd(money.mrrCents)}
          hint={t("money.mrrHint", { paying: money.payingPlans, trialing: money.trialingPlans })}
          warning={money.unpricedPlans > 0 ? t("money.unpriced", { count: money.unpricedPlans }) : undefined} />
        <MoneyTile testId="ops-collected" label={t("money.thisMonth")} value={usd(netThis)}
          hint={change === null ? t("money.noCompare") : t("money.change", { change, sign: change > 0 ? "+" : "" })}
          warning={money.thisMonth.returned > 0 ? t("money.returned", { amount: usd(money.thisMonth.returned) }) : undefined} />
        <MoneyTile testId="ops-last-month" label={t("money.lastMonth")} value={usd(netLast)}
          hint={t("money.lastHint", { amount: usd(netLastToDate) })} />
      </div>

      {/* Money collected per month: the line follows the net amount (what
          came in minus refunds and lost disputes); pointing at a month shows
          all three. This month is dashed: it is still running. */}
      <Panel title={t("money.trendTitle")} className="mb-5">
        <TrendChart
          testId="ops-money-trend"
          label={t("money.trendChart")}
          lastIsPartial
          partialLabel={t("money.trendSoFar")}
          ticks={niceTicks(Math.max(0, ...netDollars)).map((v) => ({
            value: v, label: format.number(v, { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }),
          }))}
          points={moneyMonths.map((m, i) => {
            const when = new Date(`${m.month}T12:00:00Z`);
            return {
              // A month that lost money is drawn at zero; the card still shows the real number.
              value: Math.max(0, netDollars[i]),
              label: format.dateTime(when, { month: "short", timeZone: "UTC" }),
              title: format.dateTime(when, { month: "long", year: "numeric", timeZone: "UTC" }),
              rows: [
                [t("money.net"), usd(netCents(m.collectedCents, m.returnedCents))],
                [t("money.collected"), usd(m.collectedCents)],
                [t("money.returnedShort"), usd(m.returnedCents)],
              ],
            };
          })}
        />
      </Panel>

      <div className="mb-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Panel title={t("renewals.title")}
          pill={renewals.length > 0 ? <Pill tone="blue">{renewals.length}</Pill> : undefined}>
          {renewals.length === 0 ? <Empty>{t("renewals.none")}</Empty> : (
            <ul className="flex flex-col divide-y divide-hair">
              {renewals.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-2.5 text-sm first:pt-0 last:pb-0">
                  <Link href={`/team/clients/${r.orgId}`} className="min-w-0 flex-1 hover:text-blue">
                    <span className="block truncate font-medium">{r.orgName ?? t("noCompany")}</span>
                    <span className="block truncate text-xs text-ink-3">{r.planName ?? t("renewals.noPlan")}</span>
                  </Link>
                  {r.ending ? <Pill tone="red">{t("renewals.ending")}</Pill>
                    : r.status === "trialing" ? <Pill tone="ice">{t("renewals.trialEnds")}</Pill>
                      : r.status === "past_due" ? <Pill tone="amber">{t("renewals.pastDue")}</Pill> : null}
                  <span className="w-20 text-right font-mono text-xs">{r.amountCents === null ? "–" : usd(r.amountCents)}</span>
                  <span className="w-28 text-right font-mono text-xs text-ink-3">
                    {format.dateTime(new Date(r.renewsAt), { month: "short", day: "numeric" })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t("pipeline.title")} action={{ href: "/team/leads", label: t("pipeline.all") }}
          pill={<Pill>{t("pipeline.open", { count: open.deals, value: usd(open.valueCents) })}</Pill>}>
          <ul className="flex flex-col gap-2.5">
            {pipeline.map((s) => (
              <li key={s.id} className="grid grid-cols-[minmax(0,1fr)_3rem_2rem_4.5rem] items-center gap-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)_2.5rem_6rem] sm:gap-3">
                <span className="truncate">
                  {s.name}
                  {s.outcome !== "open" && <span className="text-ink-3"> · {t("pipeline.thisMonth")}</span>}
                </span>
                {/* A plain CSS bar: its width is this column's share of the busiest column. */}
                <span className="h-2 rounded-full bg-surface-2" aria-hidden="true">
                  <CssSize percent={barPercent(s.deals, maxDeals)}
                    className={`block h-2 rounded-full ${s.outcome === "won" ? "bg-mint" : s.outcome === "lost" ? "bg-ink-3" : "bg-blue"}`} />
                </span>
                <span className="text-right font-mono">{s.deals}</span>
                <span className="text-right font-mono text-xs text-ink-2"
                  title={s.unpriced > 0 ? t("pipeline.unpriced", { count: s.unpriced }) : undefined}>
                  {usd(s.valueCents)}{s.unpriced > 0 ? "*" : ""}
                </span>
              </li>
            ))}
          </ul>
          {pipeline.some((s) => s.unpriced > 0) && <p className="mt-3 text-xs text-ink-3">{t("pipeline.unpricedNote")}</p>}
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Panel title={t("sessions.title")}
          pill={sessions.length > 0 ? <Pill tone="blue">{sessions.length}</Pill> : undefined}>
          {days.length === 0 ? <Empty>{t("sessions.none")}</Empty> : (
            <div className="flex flex-col gap-4">
              {days.map(({ day, items }) => (
                <div key={day}>
                  <p className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                    {format.dateTime(new Date(items[0].startsAt), { weekday: "long", month: "short", day: "numeric" })}
                  </p>
                  <ul className="flex flex-col gap-1.5">
                    {items.map((s) => (
                      <li key={s.id} className="flex items-center gap-3 text-sm">
                        <span className="w-20 shrink-0 font-mono text-xs text-ink-2">
                          {format.dateTime(new Date(s.startsAt), { hour: "numeric", minute: "2-digit" })}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {s.orgId ? (
                            <Link href={`/team/leads/${s.orgId}`} className="hover:text-blue">{s.orgName ?? s.attendeeName}</Link>
                          ) : s.attendeeName}
                          <span className="text-ink-3"> · {t(`sessions.types.${s.bookingType}`)}
                            {s.hostName ? ` · ${s.hostName}` : ""}</span>
                        </span>
                        {s.status === "held" && <Pill tone="amber">{t("sessions.held")}</Pill>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <WorkloadPanel rows={workload} title={t("workload.title")} usd={usd} t={t} />
      </div>
    </>
  );
}

// A number tile for money (the shared StatTile takes whole numbers only).
// Same look as StatTile; an optional red line under the hint for a caveat.
function MoneyTile({ label, value, hint, warning, testId }: {
  label: string; value: string; hint: string; warning?: string; testId: string;
}) {
  return (
    <div className="rounded-2xl border border-hair bg-surface p-5">
      <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">{label}</p>
      <p data-testid={testId} className="mt-2 font-display text-3xl font-semibold">{value}</p>
      <p className="mt-1 text-sm text-ink-2">{hint}</p>
      {warning && <p className="mt-1 text-xs text-red">{warning}</p>}
    </div>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"ops">>>;

// The workload table: one row per manager (a manager sees only their own).
async function WorkloadPanel({ rows, title, usd, t }: {
  rows: Workload[]; title: string; usd: (cents: number) => string; t: T;
}) {
  const photos = await getPhotos(rows.map((w) => w.userId));
  const th = "pb-3 pr-4 font-normal";
  const cell = (n: number, tone?: string): ReactNode => (
    <td className={`py-2.5 pr-4 text-right font-mono ${n > 0 && tone ? tone : ""}`}>{n}</td>
  );
  return (
    <Panel title={title}>
      {rows.length === 0 ? <Empty>{t("workload.none")}</Empty> : (
        <div className="overflow-x-auto">
          {/* Scrolls sideways on its own if a phone is too narrow for every column. */}
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
              <th className={th}>{t("workload.person")}</th>
              <th className={`${th} text-right`}>{t("workload.clients")}</th>
              <th className={`${th} text-right`}>{t("workload.deals")}</th>
              <th className={`${th} text-right`}>{t("workload.approvals")}</th>
              <th className={`${th} text-right`}>{t("workload.overdue")}</th>
              <th className="pb-3 text-right font-normal">{t("workload.sessions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hair">
            {rows.map((w) => (
              <tr key={w.userId}>
                <td className="py-2.5 pr-4">
                  <span className="flex items-center gap-2.5">
                    <Avatar name={w.name} photo={photos[w.userId]} className="size-8 text-xs" />
                    <span>
                      <span className="block font-medium">{w.name}</span>
                      <span className="block text-xs text-ink-3">{t(`roles.${w.role}`)}</span>
                    </span>
                  </span>
                </td>
                {cell(w.clients)}
                <td className="py-2.5 pr-4 text-right font-mono">
                  {w.openDeals}
                  {w.openDealCents > 0 && <span className="block text-xs text-ink-3">{usd(w.openDealCents)}</span>}
                </td>
                {cell(w.waitingApprovals)}
                {cell(w.overdueApprovals, "text-amber")}
                <td className="py-2.5 text-right font-mono">{w.sessionsThisWeek}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </Panel>
  );
}
