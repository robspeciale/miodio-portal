"use client";
// A small form that runs one partner or payout server action and says how it
// went. Same look and behavior as the referral forms (ReferralForm), but the
// words for each error key come from messages/en.json "partners.errors".
// The action answers { ok: true } or { ok: false, error: "<key>" }.
import type { ReactNode } from "react";
import { useActionState } from "react";
import { useTranslations } from "next-intl";

type Result = { ok: true } | { ok: false; error: string };

type Props<R extends Result> = {
  action: (prev: R | null, form: FormData) => Promise<R>;
  submitLabel: string;
  children?: ReactNode;
  successText?: string;
  variant?: "primary" | "outline" | "danger";
  className?: string;
};

const BUTTON = {
  primary: "bg-blue text-white hover:opacity-90",
  outline: "border border-hair bg-surface hover:border-ink-3",
  danger: "border border-amber/40 bg-surface text-amber hover:border-amber",
};

export function PartnerForm<R extends Result>({ action, submitLabel, children, successText, variant = "outline", className = "" }: Props<R>) {
  const t = useTranslations("partners");
  const [state, run, pending] = useActionState<R | null, FormData>(action, null);
  return (
    <form action={run} className={`flex flex-col gap-3 ${className}`}>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending}
          className={`inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[variant]}`}>
          {submitLabel}
        </button>
        {state?.ok && <p role="status" className="text-sm text-ice">{successText ?? t("payout.saved")}</p>}
        {state && !state.ok && <p role="alert" className="text-sm text-amber">{t(`errors.${state.error}` as "errors.generic")}</p>}
      </div>
    </form>
  );
}
