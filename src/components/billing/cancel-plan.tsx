"use client";
// "Cancel plan": one confirmation, with the exact words and buttons of the
// legal answer A9, and never a second question.
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { cancelPlanAction } from "@/lib/billing/actions";
import { PLAN_CANCEL_BUTTON, PLAN_KEEP_BUTTON } from "@/lib/legal/words";

const button = "inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border px-4 text-sm font-medium disabled:cursor-wait disabled:opacity-50";

export function CancelPlan({ org, subscription, words }: { org: string; subscription: string; words: string }) {
  const t = useTranslations("billing");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useTransition();
  if (!asking) return <button type="button" onClick={() => setAsking(true)} className={`${button} border-amber/40 text-amber hover:border-amber`}>{t("plan.cancel")}</button>;
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-hair bg-surface-2 p-4" data-testid="cancel-plan">
      <p>{words}</p>
      {error && <p role="alert" className="text-sm text-amber">{t(`errors.${error}` as "errors.generic")}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} className={`${button} border-amber/40 text-amber hover:border-amber`} onClick={() => run(async () => {
          const form = new FormData();
          form.set("org", org); form.set("subscription", subscription); form.set("cancel", "true");
          const r = await cancelPlanAction(null, form).catch(() => ({ ok: false as const, error: "generic" }));
          if (r.ok) setAsking(false); else setError(r.error);
        })}>{PLAN_CANCEL_BUTTON}</button>
        <button type="button" disabled={busy} onClick={() => setAsking(false)} className={`${button} border-hair hover:border-ink-3`}>{PLAN_KEEP_BUTTON}</button>
      </div>
    </div>
  );
}
