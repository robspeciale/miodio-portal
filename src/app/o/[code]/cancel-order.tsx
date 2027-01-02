"use client";
// "Cancel this order" on the order's own page. Before the button, it says
// exactly what cancelling means now (the words and amounts come from the
// server). If that changed since the page opened, nothing is cancelled: the
// page shows the new words, and they decide again.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { cancelMyOrder, type CancelState } from "@/lib/orders/life-actions";
import { ErrorNote, secondaryButton } from "@/components/auth/form-bits";

export function CancelOrder({ link, when, refund, words }: { link: string; when: "before" | "after"; refund: number; words: string[] }) {
  const t = useTranslations("proposal.life.cancel");
  const [state, act, pending] = useActionState(cancelMyOrder, {} as CancelState);
  return (
    <details data-testid="cancel-order" open={state.error ? true : undefined}>
      <summary className="cursor-pointer text-sm font-medium text-blue">{t("title")}</summary>
      <form action={act} className="mt-3 flex flex-col gap-3">
        <input type="hidden" name="link" value={link} />
        <input type="hidden" name="seen" value={when} />
        <input type="hidden" name="refund" value={refund} />
        {words.map((w) => <p key={w} className="text-ink-2">{w}</p>)}
        {state.error && <ErrorNote>{t(`error.${state.error}`)}</ErrorNote>}
        <button type="submit" disabled={pending} className={secondaryButton}>{t("button")}</button>
      </form>
    </details>
  );
}
