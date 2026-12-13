// "How you are paid": one panel used on the partner dashboard (/partner)
// and the client's Refer and earn page (/refer).
//
//   * credit or cash, and for cash the transfer speed (standard is free,
//     instant costs the fee). Only the person who makes the money choices
//     sees the form: the partner, or the client company's Owner
//     (referrals.payout_choice). Others see who can change it.
//   * for cash: the two steps before a first payout (bank account through
//     Stripe's hosted form, W-9), the cash balance and the payout history.
//   * when Stripe Global Payouts is not switched on yet (its env vars are
//     missing): a clear notice, and no "Add bank account" button.
// The money facts come from getReferrerMoney (src/lib/payouts/queries.ts).
import { getFormatter, getTranslations } from "next-intl/server";
import { Panel, inputClass } from "@/components/billing/parts";
import { payoutChoiceAction } from "@/lib/payouts/actions";
import { isPayoutsConfigured } from "@/lib/payouts/provider";
import type { ReferrerMoney } from "@/lib/payouts/queries";
import type { PayoutSettings } from "@/lib/payouts/rules";
import { PartnerForm } from "./action-form";
import { W9Form } from "./w9-form";

type Props = {
  referrerId: string;
  money: ReferrerMoney;
  settings: PayoutSettings;
  back: "partner" | "refer";
};

export async function PayoutPanel({ referrerId, money, settings, back }: Props) {
  const t = await getTranslations("partners.payout");
  const tp = await getTranslations("partners");
  const format = await getFormatter();
  const usd = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  const switchedOn = isPayoutsConfigured();
  const cash = money.rewardForm === "cash";

  return (
    <>
      <Panel title={t("title")}>
        {money.canManage ? (
          <PartnerForm action={payoutChoiceAction} submitLabel={t("save")} successText={t("saved")}>
            <input type="hidden" name="referrer" value={referrerId} />
            <fieldset className="flex flex-col gap-2 text-sm">
              <label className="flex items-start gap-2">
                <input type="radio" name="reward_form" value="credit" defaultChecked={!cash} className="mt-1" />
                <span>
                  <span className="block font-medium">{t("credit")}</span>
                  <span className="block text-xs text-ink-3">
                    {t("creditHelp")}{money.creditBonusPercent ? ` ${t("creditBonus", { percent: money.creditBonusPercent })}` : ""}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" name="reward_form" value="cash" defaultChecked={cash} className="mt-1" />
                <span>
                  <span className="block font-medium">{t("cash")}</span>
                  <span className="block text-xs text-ink-3">{t("cashHelp", { min: usd(settings.minPayoutCents) })}</span>
                </span>
              </label>
            </fieldset>
            <label className="flex flex-col gap-1 text-sm">{t("methodLabel")}
              <select name="method" defaultValue={money.method} className={inputClass}>
                <option value="standard">{t("standard")}</option>
                <option value="instant">{t("instant", { fee: usd(settings.instantFeeCents) })}</option>
              </select>
            </label>
          </PartnerForm>
        ) : (
          <>
            <p className="text-sm">{t("current", { form: cash ? t("cash") : t("credit") })}</p>
            <p className="mt-2 text-xs text-ink-3">{t("ownerOnly")}</p>
          </>
        )}
      </Panel>

      {cash && (
        <Panel title={t("balanceTitle")}>
          {!switchedOn && <p role="note" className="mb-4 rounded-xl border border-amber/40 p-3 text-sm text-amber">{tp("notSwitchedOn")}</p>}
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-ink-3">{t("payable")}</dt><dd className="text-2xl font-semibold">{usd(money.payableCents)}</dd></div>
            <div><dt className="text-ink-3">{t("pending")}</dt><dd className="text-2xl font-semibold">{usd(money.pendingCents)}</dd></div>
          </dl>

          <p className="mt-5 text-sm font-medium">{t("steps")}</p>
          <ul className="mt-2 flex flex-col gap-2 text-sm">
            <li className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 flex-1">
                {money.recipient === "ready" ? t("stepBankReady") : money.recipient === "pending" ? t("stepBankPending") : t("stepBank")}
              </span>
              {money.canManage && switchedOn && (
                <a href={`/partner/bank?referrer=${referrerId}&back=${back}`}
                  className="inline-flex min-h-11 items-center rounded-xl border border-hair px-4 font-medium hover:border-ink-3">
                  {money.recipient === "none" ? t("connect") : t("update")}
                </a>
              )}
            </li>
            <li>{money.w9.on_file ? t("stepW9Done", { last4: money.w9.tin_last4 ?? "" }) : t("stepW9")}</li>
          </ul>
          {money.canManage && <W9Form referrerId={referrerId} replace={money.w9.on_file} />}
        </Panel>
      )}

      {(cash || money.payouts.length > 0) && (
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
