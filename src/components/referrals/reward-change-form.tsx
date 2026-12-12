"use client";
// The "Change rewards" form on the Affiliates screen (superadmins only).
//
// One form covers the three cases the plan names: a default (clients or
// partners), one person, or many people at once (tick people or select all).
// The superadmin enters the rates once, presses Preview to see how many
// people change, how many of them have custom rates (kept or replaced) and
// how many existing referrals move, then presses Confirm. Both buttons call
// the same server action (rewardChangeAction), which calls the same database
// function, so the preview's numbers are the numbers applied.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import type { TeamReferralResult } from "@/lib/referrals/team-actions";
import { inputClass } from "@/components/billing/parts";

type Offer = { id: string; name: string };
type Person = { id: string; name: string; custom: boolean };
type RateValue = { kind: "" | "flat" | "percent"; value: string };
// What the fields start with: the client default's numbers.
export type RulePrefill = { duration: "first_purchase" | "months"; months: string; cap: string; bonus: string; other: RateValue; offers: Record<string, RateValue> };

type Props = {
  action: (prev: TeamReferralResult | null, form: FormData) => Promise<TeamReferralResult>;
  offers: Offer[];
  people: Person[];
  prefill: RulePrefill;
};

function RateFields({ id, label, value, allowNone }: { id: string; label: string; value: RateValue; allowNone: boolean }) {
  const t = useTranslations("referrals.team.change");
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_7rem] items-center gap-2 text-sm">
      <span className="text-ink-2">{label}</span>
      <select name={`rate_kind_${id}`} defaultValue={value.kind} aria-label={label} className={`${inputClass} w-auto`}>
        {allowNone && <option value="">{t("useOther")}</option>}
        <option value="flat">{t("flat")}</option>
        <option value="percent">{t("percent")}</option>
      </select>
      <input name={`rate_value_${id}`} defaultValue={value.value} aria-label={t("value")} inputMode="decimal" className={inputClass} />
    </div>
  );
}

export function RewardChangeForm({ action, offers, people, prefill }: Props) {
  const t = useTranslations("referrals.team.change");
  const te = useTranslations("referrals");
  const [state, run, pending] = useActionState<TeamReferralResult | null, FormData>(action, null);
  const [target, setTarget] = useState("client_default");
  const [duration, setDuration] = useState(prefill.duration);

  return (
    <form action={run} className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 font-medium">{t("target")}</legend>
        {(["client_default", "partner_default", "referrers"] as const).map((v) => (
          <label key={v} className="flex items-center gap-2">
            <input type="radio" name="target" value={v} checked={target === v} onChange={() => setTarget(v)} />
            {v === "client_default" ? t("targetClient") : v === "partner_default" ? t("targetPartner") : t("targetPeople")}
          </label>
        ))}
      </fieldset>

      {target === "referrers" && (
        <fieldset className="flex flex-col gap-2 rounded-xl border border-hair p-3 text-sm">
          <legend className="px-1 font-medium">{t("people")}</legend>
          <label className="flex items-center gap-2 font-medium"><input type="checkbox" name="all" />{t("all")}</label>
          <div className="grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-2">
                <input type="checkbox" name="referrer" value={p.id} />
                {p.name}{p.custom ? " *" : ""}
              </label>
            ))}
          </div>
          <div className="mt-2 flex flex-col gap-1 border-t border-hair pt-2">
            <span className="font-medium">{t("custom")}</span>
            <label className="flex items-center gap-2"><input type="radio" name="custom" value="keep" defaultChecked />{t("keep")}</label>
            <label className="flex items-center gap-2"><input type="radio" name="custom" value="replace" />{t("replace")}</label>
          </div>
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 font-medium">{t("duration")}</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="duration" value="first_purchase" checked={duration === "first_purchase"} onChange={() => setDuration("first_purchase")} />
          {t("firstPurchase")}
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="duration" value="months" checked={duration === "months"} onChange={() => setDuration("months")} />
          {t("monthsOption")}
        </label>
        {duration === "months" && (
          <label className="flex max-w-40 flex-col gap-1">{t("months")}
            <input name="months" type="number" min={1} max={120} defaultValue={prefill.months || "12"} className={inputClass} /></label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">{t("cap")}<input name="cap" defaultValue={prefill.cap} inputMode="decimal" className={inputClass} /></label>
          <label className="flex flex-col gap-1">{t("bonus")}<input name="bonus" defaultValue={prefill.bonus} inputMode="numeric" className={inputClass} /></label>
        </div>
      </fieldset>

      <div className="flex flex-col gap-2">
        {offers.map((o) => (
          <RateFields key={o.id} id={o.id} label={t("rateFor", { name: o.name })} value={prefill.offers[o.id] ?? { kind: "", value: "" }} allowNone />
        ))}
        <RateFields id="other" label={t("rateOther")} value={prefill.other} allowNone={false} />
      </div>

      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="move" className="mt-1" />{t("move")}</label>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" name="intent" value="preview" disabled={pending}
          className="inline-flex min-h-11 cursor-pointer items-center rounded-xl border border-hair bg-surface px-4 text-sm font-medium hover:border-ink-3 disabled:opacity-50">
          {t("preview")}
        </button>
        <button type="submit" name="intent" value="apply" disabled={pending || !(state?.ok && state.counts && !state.applied)}
          className="inline-flex min-h-11 cursor-pointer items-center rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
          {t("apply")}
        </button>
      </div>
      {state?.ok && state.counts && (
        <p role="status" className="text-sm text-ice">{state.applied ? t("applied") : ""}{t("counts", state.counts)}</p>
      )}
      {state && !state.ok && <p role="alert" className="text-sm text-amber">{te(`errors.${state.error}` as "errors.generic")}</p>}
    </form>
  );
}
