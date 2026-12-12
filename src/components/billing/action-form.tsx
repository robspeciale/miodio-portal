"use client";
// A small form that runs one billing server action and says how it went.
//
// The action answers { ok: true } or { ok: false, error: "<key>" }; the
// words for each key are in messages/en.json under "billing.errors". The
// fields come in as children, so every billing form (save address, remove a
// card, send an invoice, refund...) looks and behaves the same: the button
// is disabled while the action runs, and the result is announced to screen
// readers (role="status" / role="alert").
import type { ReactNode } from "react";
import { useActionState } from "react";
import { useTranslations } from "next-intl";

type Result = { ok: true; link?: string } | { ok: false; error: string };

type Props<R extends Result> = {
  action: (prev: R | null, form: FormData) => Promise<R>;
  submitLabel: string;
  children?: ReactNode;
  // Words shown after success (default: "Done.").
  successText?: string;
  // Look of the button.
  variant?: "primary" | "outline" | "danger";
  className?: string;
  // Ask "Are you sure?" before sending (voids, refunds, cancellations).
  confirmText?: string;
};

const BUTTON = {
  primary: "bg-blue text-white hover:opacity-90",
  outline: "border border-hair bg-surface hover:border-ink-3",
  danger: "border border-amber/40 bg-surface text-amber hover:border-amber",
};

export function ActionForm<R extends Result>({ action, submitLabel, children, successText, variant = "outline", className = "", confirmText }: Props<R>) {
  const t = useTranslations("billing");
  const [state, run, pending] = useActionState<R | null, FormData>(action, null);
  return (
    <form
      action={run}
      className={`flex flex-col gap-3 ${className}`}
      onSubmit={(e) => {
        if (confirmText && !window.confirm(confirmText)) e.preventDefault();
      }}
    >
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending}
          className={`inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[variant]}`}>
          {submitLabel}
        </button>
        {state?.ok && (
          <p role="status" className="text-sm text-ice">
            {successText ?? t("done")}
            {"link" in state && state.link && <span className="ml-1 break-all font-mono text-xs text-ink-2">{state.link}</span>}
          </p>
        )}
        {state && !state.ok && <p role="alert" className="text-sm text-amber">{t(`errors.${state.error}` as "errors.generic")}</p>}
      </div>
    </form>
  );
}
