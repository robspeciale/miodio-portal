"use client";
// The care plans on the order page. A plan runs every month, so it is not a
// line of an order: it starts here, and is paid and changed in Billing.
import Link from "next/link";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { startPortalPlan } from "@/lib/orders/portal-actions";
import { Box, outline, primary, useMoney } from "./ui";

export type PlanChoice = { key: string; name: string; description: string | null; bankCents: number; cardCents: number; free: boolean };

export function CarePlans({ plans, state }: { plans: PlanChoice[]; state: "open" | "has" | "ownerOnly" }) {
  const t = useTranslations("orderNew");
  const money = useMoney();
  const [chosen, setChosen] = useState<string | null>(null);
  const [pay, setPay] = useState<"ach" | "card">("ach");
  const [result, setResult] = useState<string | null>(null);
  const [busy, run] = useTransition();
  const billing = <Link href="/billing" className="font-medium text-blue hover:underline">{t("plans.billing")}</Link>;
  return (
    <Box title={t("list.groups.care_plan")} id="care-plans">
      <p className="mb-3 text-ink-2">{t("plans.intro")}</p>
      {state === "has" && <p className="mb-3">{t("plans.has")} {billing}</p>}
      {state === "ownerOnly" && <p className="mb-3">{t("plans.ownerOnly")}</p>}
      {result === "started" ? <p role="status">{t("plans.started")} {billing}</p> : (
        <ul className="flex flex-col divide-y divide-hair">
          {plans.map((p) => (
            <li key={p.key} className="py-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="min-w-0 flex-1 basis-56">
                  <span className="block font-medium">{p.name}</span>
                  <span className="block text-sm text-ink-2">{p.description}</span>
                  {p.free && state === "open" && <span className="block text-sm text-ice">{t("plans.free")}</span>}
                </span>
                <span className="tabular-nums">{t("plans.month", { price: money(p.bankCents) })}</span>
                {state === "open" && chosen !== p.key && <button type="button" disabled={busy} onClick={() => { setChosen(p.key); setResult(null); }} className={outline}>{t("plans.choose")}</button>}
              </div>
              {chosen === p.key && (
                <form className="mt-4 flex flex-col gap-3 rounded-2xl border border-hair bg-surface-2 p-4" onSubmit={(e) => {
                  e.preventDefault();
                  run(async () => setResult((await startPortalPlan(p.key, pay).catch(() => ({ status: "failed" as const }))).status));
                }}>
                  <fieldset className="flex flex-col gap-2">
                    <legend className="mb-2 font-medium">{t("plans.how")}</legend>
                    {([["ach", "bank", p.bankCents], ["card", "card", p.cardCents]] as const).map(([value, key, cents]) => (
                      <label key={value} className="flex min-h-9 items-center gap-2.5">
                        <input type="radio" name="pay" value={value} checked={pay === value} onChange={() => setPay(value)} className="size-4 accent-blue" />
                        {t(`plans.${key}`, { price: money(cents) })}
                      </label>
                    ))}
                  </fieldset>
                  <p className="text-sm text-ink-3">{t("plans.saved")}</p>
                  {result && result !== "started" && <p role="alert" className="text-sm text-red">{t(`errors.${result}` as "errors.failed")}</p>}
                  <div className="flex flex-wrap items-center gap-4">
                    <button type="submit" disabled={busy} className={primary}>{busy ? t("plans.starting") : t("plans.start")}</button>
                    <button type="button" onClick={() => setChosen(null)} className="cursor-pointer text-sm text-ink-2 hover:underline">{t("plans.cancel")}</button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </Box>
  );
}
