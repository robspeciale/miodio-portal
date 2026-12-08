"use client";
// "Delete" on a saved login: a first click asks to confirm, a second one
// runs the deleteLoginAction server action (needs vault.delete; the database
// decides and writes the access log).
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { deleteLoginAction, type VaultFormState } from "@/lib/vault/actions";

export function DeleteLoginButton({ itemId, systemName }: { itemId: string; systemName: string }) {
  const t = useTranslations("vault.item");
  const e = useTranslations("vault.errors");
  const [asking, setAsking] = useState(false);
  const [state, action, pending] = useActionState<VaultFormState, FormData>(deleteLoginAction, {});

  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} aria-label={t("deleteLabel", { name: systemName })}
        className="min-h-9 rounded-lg px-2 text-sm text-ink-3 hover:text-red">
        {t("delete")}
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-2 text-sm">
      <input type="hidden" name="item" value={itemId} />
      <span className="text-ink-2">{t("deleteAsk", { name: systemName })}</span>
      <button type="submit" disabled={pending} className="min-h-9 rounded-lg px-2 font-medium text-red hover:bg-red/10 disabled:opacity-60">
        {t("deleteConfirm")}
      </button>
      <button type="button" onClick={() => setAsking(false)} className="min-h-9 rounded-lg px-2 text-ink-3 hover:text-ink">
        {t("cancel")}
      </button>
      {state.error && <span role="alert" className="w-full text-xs text-red">{e(state.error)}</span>}
    </form>
  );
}
