// Small shared pieces for the sign-in and account forms: the message boxes
// and the input style, so every form looks the same.
import type { ReactNode } from "react";

// Shared look for text inputs.
export const inputClass =
  "w-full rounded-xl border border-hair bg-surface-2 px-4 py-3 placeholder:text-ink-3 focus:border-blue focus:outline-none";

// Main (blue) and secondary (outlined) buttons.
export const primaryButton =
  "inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue px-4 py-3 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60";
export const secondaryButton =
  "inline-flex w-full items-center justify-center gap-2 rounded-xl border border-hair bg-surface-2 px-4 py-3 font-medium transition-colors hover:border-ink-3 disabled:opacity-60";

// A problem the person can fix ("That code didn't work").
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-lg border border-red/40 px-3 py-2 text-sm text-red">
      {children}
    </p>
  );
}

// Good news or "check your inbox".
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="rounded-lg border border-blue/40 px-3 py-2 text-sm text-ink-2">
      {children}
    </p>
  );
}
