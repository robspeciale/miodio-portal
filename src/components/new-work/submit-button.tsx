"use client";
// A submit button that says it is working while its form is being sent.
// The AI interview and the quote draft can take a few seconds, so the
// button shows the "pending" words and cannot be pressed twice meanwhile.
// It runs in the browser only to know whether its form is pending.
import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

export function SubmitButton({ children, pending, className, name, value }: {
  children: ReactNode;
  pending: ReactNode; // shown while the form is being sent
  className: string;
  name?: string;
  value?: string;
}) {
  const status = useFormStatus();
  return (
    <button type="submit" name={name} value={value} disabled={status.pending} aria-busy={status.pending}
      className={`${className} disabled:cursor-wait disabled:opacity-60`}>
      {status.pending ? pending : children}
    </button>
  );
}
