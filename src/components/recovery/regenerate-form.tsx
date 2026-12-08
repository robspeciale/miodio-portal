"use client";
// "Make new codes": asks for a fresh 6-digit code from the authenticator app,
// then shows the new set once. The old set stops working at once.
// Used on the account security page and on the recovery codes page.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { regenerateCodes, type RecoveryState } from "@/lib/recovery/actions";
import { ErrorNote, primaryButton, secondaryButton } from "@/components/auth/form-bits";
import { CodeInput } from "@/components/auth/code-input";
import { CodesSheet } from "./codes-sheet";

// startOpen: show the code box straight away (no "Make new codes" button first).
// doneHref: where "I've saved my codes" goes afterwards.
export function RegenerateForm({ hasCodes, startOpen = false, doneHref }: { hasCodes: boolean; startOpen?: boolean; doneHref: string }) {
  const t = useTranslations("recovery");
  const c = useTranslations("auth.common");
  const e = useTranslations("recovery.errors");
  const [open, setOpen] = useState(startOpen);
  const [state, action, pending] = useActionState(regenerateCodes, {} as RecoveryState);

  if (state.codes) return <CodesSheet codes={state.codes} doneHref={doneHref} />;

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={secondaryButton}>
        {hasCodes ? t("regenerate") : t("create")}
      </button>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-3 rounded-xl border border-hair p-5">
      <p className="text-sm text-ink-2">{hasCodes ? t("regenerateIntro") : t("createIntro")}</p>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      <CodeInput label={c("codeLabel")} placeholder={c("codePlaceholder")} />
      <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
        {pending ? c("working") : hasCodes ? t("regenerate") : t("create")}
      </button>
      {!startOpen && (
        <button type="button" onClick={() => setOpen(false)} className="text-sm text-ink-3 hover:text-ink">
          {t("cancel")}
        </button>
      )}
    </form>
  );
}
