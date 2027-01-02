"use client";
// Small shared pieces of the order page.
import type { ReactNode } from "react";
import { useFormatter } from "next-intl";

export const field = "w-full rounded-2xl border border-hair bg-surface-2 px-4 py-3 placeholder:text-ink-3 focus:border-blue focus:outline-none";
export const primary = "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full bg-blue px-5 font-medium text-white hover:opacity-90 disabled:cursor-wait disabled:opacity-60";
export const outline = "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full border border-hair px-5 font-medium hover:border-ink-3 disabled:cursor-wait disabled:opacity-60";

// "$2,500", or "$514.73" when there are cents.
export function useMoney() {
  const format = useFormatter();
  return (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0 });
}

// The same rounded panel as the rest of the client portal (components/client/parts.tsx).
export function Box({ title, id, right, children }: { title: string; id?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="min-w-0 scroll-mt-20 rounded-3xl border border-hair bg-surface p-5 sm:p-7">
      <div className="mb-4 flex items-center gap-3"><h2 className="font-display text-lg font-semibold tracking-tight sm:text-xl">{title}</h2>{right}</div>
      {children}
    </section>
  );
}
