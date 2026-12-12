// Small server-drawn pieces shared by the client and team billing pages:
// the "not set up yet" panel, status pills and money amounts.
// They only draw what they are given; the pages fetch the data.
import type { ReactNode } from "react";
import { getFormatter, getTranslations } from "next-intl/server";

// A rounded panel, like the client portal's cards.
export function Panel({ title, children, className = "" }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-3xl border border-hair bg-surface p-5 sm:p-7 ${className}`}>
      {title && <h2 className="mb-4 font-display text-lg font-semibold tracking-tight sm:text-xl">{title}</h2>}
      {children}
    </section>
  );
}

// Shown on every billing page while Stripe's keys are missing.
export async function NotSetUp() {
  const t = await getTranslations("billing.notSetUp");
  return (
    <Panel title={t("title")}>
      <p className="text-ink-2">{t("body")}</p>
    </Panel>
  );
}

// "$1,500.00" in the person's language.
export async function Money({ cents }: { cents: number }) {
  const format = await getFormatter();
  return <span className="font-mono tabular-nums">{format.number(cents / 100, { style: "currency", currency: "USD" })}</span>;
}

const TONE: Record<string, string> = {
  draft: "border-hair text-ink-3",
  open: "border-amber/30 bg-amber/10 text-amber",
  paid: "border-ice/30 bg-ice/10 text-ice",
  uncollectible: "border-hair text-ink-3",
  void: "border-hair text-ink-3",
  processing: "border-blue/30 bg-blue/10 text-blue",
};

// An invoice's status. An open invoice with a bank transfer on its way
// shows "Payment on its way" instead of "Open".
export async function InvoiceStatus({ status, processing }: { status: string; processing: boolean }) {
  const t = await getTranslations("billing.status");
  const key = processing && status === "open" ? "processing" : status;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE[key] ?? TONE.draft}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(key as "open")}
    </span>
  );
}

// Page heading used by every billing page.
export function PageHeader({ eyebrow, title, actions }: { eyebrow: string; title: string; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end lg:mb-8">
      <div className="min-w-0 flex-1">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export const inputClass =
  "min-h-11 w-full rounded-xl border border-hair bg-bg px-3 text-sm text-ink placeholder:text-ink-3 focus:border-blue focus:outline-none";
export const primaryButton =
  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
export const outlineButton =
  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-hair bg-surface px-4 text-sm font-medium hover:border-ink-3 disabled:cursor-not-allowed disabled:opacity-50";
