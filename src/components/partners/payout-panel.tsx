// "How you are paid", on the partner dashboard (/partner). Clients are paid
// in account credit only and never see this.
//
//   * Cash or credit is chosen for each reward in the list of rewards; this
//     panel says what happens without a choice.
//   * Cash needs a signed W-9 first. The bank account and the transfer speed
//     show only once it is on file. The database refuses cash without a W-9
//     too, whatever a page sends.
//   * A partner who is not a U.S. person says so here, and then earns
//     MioDio credit only.
//   * When Stripe Global Payouts is not switched on yet: a clear notice, and
//     no "Add bank account" button.
// The money facts come from getReferrerMoney (src/lib/payouts/queries.ts).
import { getFormatter, getTranslations } from "next-intl/server";
import { Panel, inputClass } from "@/components/billing/parts";
import { notUsPersonAction, payoutMethodAction } from "@/lib/payouts/actions";
import { isPayoutsConfigured } from "@/lib/payouts/provider";
import type { ReferrerMoney } from "@/lib/payouts/queries";
import type { PayoutSettings } from "@/lib/payouts/rules";
import { PartnerForm } from "./action-form";
import { W9Form } from "./w9-form";

type Props = { referrerId: string; money: ReferrerMoney; settings: PayoutSettings; usPerson: boolean | null };

export async function PayoutPanel({ referrerId, money, settings, usPerson }: Props) {
  const t = await getTranslations("partners.payout");
  const tp = await getTranslations("partners");
  const format = await getFormatter();
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const switchedOn = isPayoutsConfigured();
  const creditOnly = usPerson === false;

  return (
    <>
      <Panel title={t("title")}>
        <div className="flex flex-col gap-2 text-sm text-ink-2">
          {creditOnly ? <p>{t("creditOnly")}</p> : (
            <>
              <p>{t("perReward")}</p>
              <p>{t("noChoice", { min: usd(settings.minPayoutCents) })}</p>
            </>
          )}
          <p>{t("creditHelp")}{money.creditBonusPercent ? ` ${t("creditBonus", { percent: money.creditBonusPercent })}` : ""}</p>
        </div>

        {!creditOnly && !switchedOn && <p role="note" className="mt-4 rounded-xl border border-amber/40 p-3 text-sm text-amber">{tp("notSwitchedOn")}</p>}

        {!creditOnly && (
          <>
            <p className="mt-5 text-sm font-medium">{t("steps")}</p>
            <ol className="mt-2 flex list-decimal flex-col gap-2 pl-5 text-sm">
              <li>{money.w9.on_file ? t("stepW9Done", { last4: money.w9.tin_last4 ?? "" }) : t("stepW9")}</li>
              <li>
                <span className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1">
                    {money.recipient === "ready" ? t("stepBankReady") : money.recipient === "pending" ? t("stepBankPending") : t("stepBank")}
                  </span>
                  {money.w9.on_file && switchedOn && (
                    <a href={`/partner/bank?referrer=${referrerId}`}
                      className="inline-flex min-h-11 items-center rounded-xl border border-hair px-4 font-medium hover:border-ink-3">
                      {money.recipient === "none" ? t("connect") : t("update")}
                    </a>
                  )}
                </span>
              </li>
            </ol>
            {money.w9.on_file && (
              <PartnerForm action={payoutMethodAction} submitLabel={t("save")} successText={t("saved")} className="mt-5 border-t border-hair pt-5">
                <label className="flex flex-col gap-1 text-sm">{t("methodLabel")}
                  <select name="method" defaultValue={money.method} className={inputClass}>
                    <option value="standard">{t("standard")}</option>
                    <option value="instant">{t("instant", { fee: usd(settings.instantFeeCents) })}</option>
                  </select>
                </label>
              </PartnerForm>
            )}
          </>
        )}

        <W9Form referrerId={referrerId} replace={money.w9.on_file} />

        {!creditOnly && !money.w9.on_file && (
          <details className="mt-3 border-t border-hair pt-4">
            <summary className="min-h-11 cursor-pointer text-sm font-medium">{t("notUs.title")}</summary>
            <p className="my-3 text-sm text-ink-2">{t("notUs.help")}</p>
            <PartnerForm action={notUsPersonAction} submitLabel={t("notUs.submit")}>
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" name="confirm" required className="mt-0.5 size-5 shrink-0 accent-blue" />
                <span>{t("notUs.confirm")}</span>
              </label>
            </PartnerForm>
          </details>
        )}
      </Panel>

      {!creditOnly && (
        <Panel title={t("balanceTitle")}>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-ink-3">{t("payable")}</dt><dd className="text-2xl font-semibold">{usd(money.payableCents)}</dd></div>
            <div><dt className="text-ink-3">{t("pending")}</dt><dd className="text-2xl font-semibold">{usd(money.pendingCents)}</dd></div>
          </dl>
        </Panel>
      )}

      {(!creditOnly || money.payouts.length > 0) && (
        <Panel title={t("historyTitle")}>
          {money.payouts.length === 0 ? <p className="text-ink-2">{t("historyEmpty")}</p> : (
            <ul className="divide-y divide-hair">
              {money.payouts.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block">
                      {t("line", { month: format.dateTime(new Date(`${p.run_month}T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" }), amount: usd(p.net_cents) })}
                    </span>
                    {p.fee_cents > 0 && <span className="block text-xs text-ink-3">{t("fee", { fee: usd(p.fee_cents) })}</span>}
                  </span>
                  <span className="rounded-full border border-hair px-2.5 py-0.5 text-xs">{t(`statuses.${p.status as "paid"}`)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </>
  );
}
