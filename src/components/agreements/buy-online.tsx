"use client";
// One "Start online" button per offer sold online (GrokBot Command Center
// Starter and Full). The server creates an accepted quote at the price in
// force and opens the standard agreement for signing.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { buyOnline, type ClientActionState } from "@/lib/agreements/client-actions";
import { ErrorNote, primaryButton } from "@/components/auth/form-bits";

export function BuyOnlineButton({ offerKey, label }: { offerKey: string; label: string }) {
  const e = useTranslations("agreements.errors");
  const v = useTranslations("viewAs");
  const [state, action, pending] = useActionState<ClientActionState, FormData>(buyOnline, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="offer" value={offerKey} />
      {state.error && <ErrorNote>{state.error === "readOnly" ? v("readOnly") : e(state.error)}</ErrorNote>}
      <button type="submit" disabled={pending} className={primaryButton}>{label}</button>
    </form>
  );
}
