// The rates of the rule a referrer follows (with its terms underneath).
// Used by the client's Refer and earn page and the partner dashboard.
import { getFormatter, getTranslations } from "next-intl/server";
import type { RuleView } from "@/lib/referrals/queries";
import { Panel } from "@/components/billing/parts";

// program: partners choose cash or credit, clients are paid in credit.
export async function RatesPanel({ rule, program }: { rule: RuleView; program: "client" | "partner" }) {
  const t = await getTranslations("referrals.client.rates");
  const format = await getFormatter();
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD" });
  return (
    <Panel title={t("title")}>
      <ul className="flex flex-col gap-2 text-sm">
        {rule.rates.map((r, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="text-ink-2">{r.offer_id === null ? t("other") : r.offer_name ?? "?"}</span>
            <span className="font-mono">
              {r.kind === "flat" ? t("flat", { amount: money(r.flat_cents ?? 0) }) : t("percent", { percent: (r.percent_bps ?? 0) / 100 })}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-col gap-1 text-xs text-ink-3">
        <p>{rule.duration === "months" ? t("months", { months: rule.months ?? 0 }) : t("firstPurchase")}</p>
        {rule.cap_cents && <p>{t("cap", { amount: money(rule.cap_cents) })}</p>}
        {rule.credit_bonus_percent && <p>{t("bonus", { percent: rule.credit_bonus_percent })}</p>}
        <p>{t("expenses")}</p>
        <p>{t("creditPart")}</p>
        <p>{program === "client" ? t("hold") : t("holdPartner")}</p>
      </div>
    </Panel>
  );
}
