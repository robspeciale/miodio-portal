// Affiliates > Payouts (/team/affiliates/payouts): cash payouts to
// referrers (plan "Affiliates"; Build spec flow 8, steps 12 to 16).
//
//   * "not switched on yet" while Stripe Global Payouts has no keys: runs
//     are still built, but nothing is sent and nobody can add a bank account
//   * payout runs (one per month, built on the 1st by the daily job)
//   * waiting for approval: each payout with WHY it waits (above the
//     approval amount, first payout, a referral held by the fraud checks)
//     and the clients and payments behind it. A superadmin (payouts.approve)
//     approves (it is sent at once when payouts are on) or holds it with a
//     reason. Others see them without the buttons.
//   * all payouts, the program report (revenue each referrer brought vs the
//     rewards paid as credit and as cash) and the 1099 report for the year
//     (who reached the 1099-NEC threshold: $2,000 for 2026 payments) for
//     superadmins (payouts.approve or billing.settings), with the
//     accountant's CSV download for billing.settings.
// Needs affiliates.manage to open; the database read rules let only the
// people who work on referrals see payouts.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listAffiliates } from "@/lib/referrals/queries";
import { listAllPayouts, listRuns, payoutLines, programReport, taxYearReport, type PayoutRow } from "@/lib/payouts/queries";
import { approvePayoutAction, holdPayoutAction } from "@/lib/payouts/actions";
import { isPayoutsConfigured } from "@/lib/payouts/provider";
import { threshold1099Cents } from "@/lib/payouts/rules";
import { PageHeader, Panel, inputClass } from "@/components/billing/parts";
import { PartnerForm } from "@/components/partners/action-form";
import { AffiliateTabs } from "@/components/partners/team-tabs";

export default async function PayoutsPage() {
  await guardPage("/team/affiliates/payouts");
  const tr = await getTranslations("referrals.team");
  const t = await getTranslations("partners.team");
  const tp = await getTranslations("partners");
  const format = await getFormatter();
  const header = <PageHeader eyebrow={tr("eyebrow")} title={tr("title")} />;
  const [manage, approve, exportAllowed] = await Promise.all([can("affiliates.manage"), can("payouts.approve"), can("billing.settings")]);
  if (!manage) return <>{header}<AffiliateTabs current="payouts" /><Panel><p className="text-ink-2">{tr("noAccess")}</p></Panel></>;

  // The tax year shown: this year (the 1099s are filed early next year).
  const year = new Date().getUTCFullYear();
  const [people, runs, payouts, report, tax] = await Promise.all([
    listAffiliates(), listRuns(), listAllPayouts(), programReport(), approve || exportAllowed ? taxYearReport(year) : Promise.resolve([]),
  ]);
  const waiting = payouts.filter((p) => p.status === "waiting_approval" || p.status === "held");
  const lines = new Map(await Promise.all(waiting.map(async (p) => [p.id, await payoutLines(p.id)] as const)));
  const nameOf = (id: string) => people.find((p) => p.referrer_id === id)?.name ?? "?";
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const month = (m: string) => format.dateTime(new Date(`${m}T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });
  const now = new Date();
  const nextRun = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const status = (p: PayoutRow) => tp(`payout.statuses.${p.status as "paid"}`);

  return (
    <>
      {header}
      <AffiliateTabs current="payouts" />
      <div className="flex flex-col gap-6">
        {!isPayoutsConfigured() && <p role="note" className="rounded-2xl border border-amber/40 p-4 text-sm text-amber">{tp("notSwitchedOn")}</p>}

        <Panel title={t("waitingTitle")}>
          {!approve && <p className="mb-3 text-xs text-ink-3">{t("superOnly")}</p>}
          {waiting.length === 0 ? <p className="text-ink-2">{t("waitingEmpty")}</p> : (
            <ul className="divide-y divide-hair">
              {waiting.map((p) => (
                <li key={p.id} className="flex flex-col gap-3 py-4 text-sm">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{nameOf(p.referrer_id)} · {usd(p.amount_cents)}</span>
                      <span className="block text-xs text-ink-3">
                        {month(p.run_month)} · {p.approval_reasons.map((r) => t(`reasons.${r as "over_limit"}`)).join(" · ")}
                        {p.hold_reason ? ` · ${p.hold_reason}` : ""}
                      </span>
                    </span>
                    <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{status(p)}</span>
                  </div>
                  <details>
                    <summary className="cursor-pointer text-xs text-ink-2">{t("behind")}</summary>
                    <ul className="mt-2 flex flex-col gap-1 text-xs">
                      {(lines.get(p.id) ?? []).map((l) => (
                        <li key={l.earning_id} className="flex justify-between gap-3">
                          <span className="text-ink-2">
                            {l.company}{l.invoice_number ? ` · ${l.invoice_number}` : ""}{l.offer_name ? ` · ${l.offer_name}` : ""}
                            {l.was_held ? ` · ${t("reasons.fraud_flag")}` : ""}{l.clawback ? ` · ${t("clawback")}` : ""}
                          </span>
                          <span className="font-mono">{l.clawback ? "−" : ""}{usd(l.amount_cents)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                  {approve && (
                    <div className="flex flex-wrap items-start gap-3">
                      <PartnerForm action={approvePayoutAction} submitLabel={t("approvePayout")} variant="primary">
                        <input type="hidden" name="payout" value={p.id} />
                      </PartnerForm>
                      {p.status !== "held" && (
                        <PartnerForm action={holdPayoutAction} submitLabel={t("hold")} variant="danger" className="sm:flex-row sm:items-start">
                          <input type="hidden" name="payout" value={p.id} />
                          <input name="reason" required maxLength={300} placeholder={t("holdReason")} aria-label={t("holdReason")} className={`${inputClass} sm:w-72`} />
                        </PartnerForm>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t("runTitle")}>
          <p className="mb-3 text-xs text-ink-3">{t("nextRun", { date: format.dateTime(nextRun, { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) })}</p>
          {runs.length === 0 ? <p className="text-ink-2">{t("runEmpty")}</p> : (
            <ul className="flex flex-col gap-1 text-sm">
              {runs.map((r) => <li key={r.run_month}>{t("runLine", { month: month(r.run_month), count: r.payouts, amount: usd(r.total_cents) })}</li>)}
            </ul>
          )}
        </Panel>

        <Panel title={t("allTitle")}>
          {payouts.length === 0 ? <p className="text-ink-2">{t("allEmpty")}</p> : (
            <ul className="divide-y divide-hair">
              {payouts.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    {nameOf(p.referrer_id)} · {month(p.run_month)} · {usd(p.amount_cents)}
                    <span className="block text-xs text-ink-3">
                      {t("net", { net: usd(p.net_cents) })}{p.fee_cents > 0 ? ` · ${tp("payout.fee", { fee: usd(p.fee_cents) })}` : ""}
                    </span>
                  </span>
                  <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{status(p)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t("reportTitle")}>
          <p className="mb-3 text-xs text-ink-3">{t("reportHelp")}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-ink-3">
                <tr>
                  <th className="py-2 pr-3 font-medium">{t("colName")}</th>
                  <th className="py-2 pr-3 font-medium">{t("colRevenue")}</th>
                  <th className="py-2 pr-3 font-medium">{t("colEarned")}</th>
                  <th className="py-2 pr-3 font-medium">{t("colCredit")}</th>
                  <th className="py-2 font-medium">{t("colCash")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair">
                {report.map((r) => (
                  <tr key={r.referrer_id}>
                    <td className="py-2 pr-3">{nameOf(r.referrer_id)}</td>
                    <td className="py-2 pr-3 font-mono">{usd(r.revenue_cents)}</td>
                    <td className="py-2 pr-3 font-mono">{usd(r.earned_cents)}</td>
                    <td className="py-2 pr-3 font-mono">{usd(r.credit_paid_cents)}</td>
                    <td className="py-2 font-mono">{usd(r.cash_paid_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        {(approve || exportAllowed) && <Panel title={t("taxTitle", { year })}>
          <p className="mb-3 text-xs text-ink-3">{t("taxHelp", { threshold: usd(threshold1099Cents(year)) })}</p>
          {tax.length === 0 ? <p className="text-ink-2">{t("taxEmpty")}</p> : (
            <ul className="divide-y divide-hair">
              {tax.map((r) => (
                <li key={r.referrer_id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    {r.name ?? nameOf(r.referrer_id)} · {usd(r.paid_cents)}
                    <span className="block text-xs text-ink-3">{r.w9_on_file ? t("w9", { last4: r.tin_last4 ?? "" }) : t("noW9")}</span>
                  </span>
                  {r.reaches_threshold && <span className="rounded-full border border-amber/40 px-2.5 py-0.5 text-xs text-amber">{t("reaches")}</span>}
                </li>
              ))}
            </ul>
          )}
          {exportAllowed && (
            <div className="mt-4">
              <a href={`/team/affiliates/payouts/tax-export?year=${year}`} download
                className="inline-flex min-h-11 items-center rounded-xl border border-hair px-4 text-sm font-medium hover:border-ink-3">
                {t("export")}
              </a>
              <p className="mt-1 text-xs text-ink-3">{t("exportNote")}</p>
            </div>
          )}
        </Panel>}
      </div>
    </>
  );
}
