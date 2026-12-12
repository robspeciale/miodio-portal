"use client";
// "Accept quote" and "Decline" for a sent quote (the Owner only; the
// database checks again). Accepting builds the agreement and opens it for
// signing; declining just shows the new status.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { answerQuote, type ClientActionState } from "@/lib/agreements/client-actions";
import { ErrorNote, primaryButton, secondaryButton } from "@/components/auth/form-bits";

export function QuoteAnswer({ quoteId }: { quoteId: string }) {
  const t = useTranslations("agreements.client");
  const e = useTranslations("agreements.errors");
  const v = useTranslations("viewAs");
  const [state, action, pending] = useActionState<ClientActionState, FormData>(answerQuote, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="quote" value={quoteId} />
      <p className="text-sm text-ink-2">{t("acceptHint")}</p>
      {state.error && <ErrorNote>{state.error === "readOnly" ? v("readOnly") : e(state.error)}</ErrorNote>}
      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="submit" name="answer" value="accept" disabled={pending} className={primaryButton}>
          {t("accept")}
        </button>
        <button type="submit" name="answer" value="decline" disabled={pending} className={secondaryButton}>
          {t("decline")}
        </button>
      </div>
    </form>
  );
}
