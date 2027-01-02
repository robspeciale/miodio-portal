"use client";
// Small shared pieces of the order page.
import type { ReactNode } from "react";
import { useFormatter } from "next-intl";

export { field, outline, primary } from "./styles";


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
