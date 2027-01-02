"use client";
// A small form that runs one referral server action and says how it went.
// The action answers { ok: true, ... } or { ok: false, error: "<key>" }; the
// words for each key are in messages/en.json "referrals.errors". Same look
// and behavior as the billing forms: the button is disabled while it runs,
// and the result is announced to screen readers.
import type { ReactNode } from "react";
import { useActionState, useState } from "react";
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

export function ReferralForm<R extends Result>({ action, submitLabel, children, successText, variant = "outline", className = "" }: Props<R>) {
  const t = useTranslations("referrals");
  const [state, run, pending] = useActionState<R | null, FormData>(action, null);
  // The answer the person has already reacted to: once they change something
  // in the form, an old error is out of date and disappears.
  const [seen, setSeen] = useState<R | null>(null);
  return (
    <form action={run} onChange={() => setSeen(state)} className={`flex flex-col gap-3 ${className}`}>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending}
          className={`inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[variant]}`}>
          {submitLabel}
        </button>
        {state?.ok && <p role="status" className="text-sm text-ice">{successText ?? t("done")}</p>}
        {state && !state.ok && state !== seen && <p role="alert" className="text-sm text-amber">{t(`errors.${state.error}` as "errors.generic")}</p>}
      </div>
    </form>
  );
}
