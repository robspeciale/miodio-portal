// The layout pieces of the account security page: a titled group of rows, one
// row per setting, and the smaller items inside a row (one app, one passkey).
// On a phone a row's button sits under its text; from "sm" up, beside it.
import type { ReactNode } from "react";

export const smallButton =
  "inline-flex shrink-0 items-center whitespace-nowrap justify-center rounded-lg border border-hair bg-surface-2 px-3 py-2 text-sm font-medium transition-colors hover:border-ink-3 disabled:opacity-60";

type GroupProps = { title: string; body?: string; badge?: { on: boolean; label: string }; children: ReactNode };

export function Group({ title, body, badge, children }: GroupProps) {
  return (
    <section>
      <div className="flex items-center gap-3">
        <h2 className="font-display text-lg font-semibold">{title}</h2>
        {badge && (
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.on ? "border-blue/50 text-ice" : "border-hair text-ink-3"}`}>
            {badge.label}
          </span>
        )}
      </div>
      {body && <p className="mt-1 text-sm text-ink-2">{body}</p>}
      <div className="mt-3 divide-y divide-hair border-y border-hair">{children}</div>
    </section>
  );
}

type RowProps = { icon: ReactNode; title: string; detail: ReactNode; action?: ReactNode; children?: ReactNode };

export function Row({ icon, title, detail, action, children }: RowProps) {
  return (
    <div className="flex gap-3 py-5 sm:gap-4">
      <span className="mt-0.5 shrink-0 text-ink-2">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
          <div className="min-w-0">
            <h3 className="font-medium">{title}</h3>
            <p className="mt-0.5 text-sm text-ink-2">{detail}</p>
          </div>
          {action}
        </div>
        {children}
      </div>
    </div>
  );
}

export function Item({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-hair bg-surface-2 px-4 py-3">
      <div className="min-w-0">
        <p className="break-words text-sm font-medium">{title}</p>
        <p className="text-xs text-ink-3">{detail}</p>
      </div>
      <div className="flex flex-wrap items-center gap-4">{children}</div>
    </li>
  );
}
