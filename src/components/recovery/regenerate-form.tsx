"use client";
// "Make new codes": asks for a fresh 6-digit code from the authenticator app
// (or the security key, for people who have one),
// then shows the new set once. The old set stops working at once.
// Used on the account security page and on the recovery codes page.
import { startTransition, useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { regenerateCodes, type RecoveryState } from "@/lib/recovery/actions";
import type { Methods } from "@/lib/auth/two-factor";
import { KeyButtons } from "@/components/auth/key-button";
import { ErrorNote, primaryButton, secondaryButton } from "@/components/auth/form-bits";
import { CodeInput } from "@/components/auth/code-input";
import { CodesSheet } from "./codes-sheet";

// startOpen: show the code box straight away (no "Make new codes" button first).
// doneHref: where "I've saved my codes" goes afterwards.
export function RegenerateForm({ methods, hasCodes, startOpen = false, doneHref }: { methods: Methods; hasCodes: boolean; startOpen?: boolean; doneHref: string }) {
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

  const hasApp = methods.apps.length > 0;
  // The security key worked: ask for the new set (the database checks that the
  // key really was used in the last 5 minutes).
  function afterKey() {
    const form = new FormData();
    form.set("method", "key");
    startTransition(() => action(form));
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-hair p-5">
      {hasCodes && <p className="text-sm text-ink-2">{t("replaceWarning")}</p>}
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      {hasApp && (
        <form action={action} className="flex flex-col gap-3">
          <p className="text-sm text-ink-2">{hasCodes ? t("regenerateIntro") : t("createIntro")}</p>
          <CodeInput label={c("codeLabel")} placeholder={c("codePlaceholder")} />
          <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
            {pending ? c("working") : hasCodes ? t("regenerate") : t("create")}
          </button>
        </form>
      )}
      {methods.keys.length > 0 && (
        <>
          <p className="text-sm text-ink-2">{hasApp ? t("orKey") : t("keyIntro")}</p>
          <KeyButtons keys={methods.keys} onDone={afterKey} />
        </>
      )}
      {!startOpen && (
        <button type="button" onClick={() => setOpen(false)} className="text-sm text-ink-3 hover:text-ink">
          {t("cancel")}
        </button>
      )}
    </div>
  );
}
