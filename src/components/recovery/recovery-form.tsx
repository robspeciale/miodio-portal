"use client";
// "Use a recovery code" on the two-factor code screens: one box for a code
// like k7m2-x9qd. The server checks it, removes the lost authenticator app,
// and sends the person on to set up a new one (src/lib/recovery/actions.ts).
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { signInWithRecoveryCode, type RecoveryState } from "@/lib/recovery/actions";
import { ErrorNote, inputClass, primaryButton } from "@/components/auth/form-bits";

export function RecoveryForm() {
  const t = useTranslations("recovery");
  const c = useTranslations("auth.common");
  const e = useTranslations("recovery.errors");
  const [state, action, pending] = useActionState(signInWithRecoveryCode, {} as RecoveryState);

  return (
    <form action={action} className="flex flex-col gap-3">
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      <p className="text-sm text-ink-2">{t("useHint")}</p>
      <label htmlFor="recovery-code" className="text-sm text-ink-2">{t("codeLabel")}</label>
      <input id="recovery-code" name="code" required autoComplete="off" autoCapitalize="none" spellCheck={false}
        maxLength={20} placeholder={t("codePlaceholder")}
        className={`${inputClass} font-mono text-lg tracking-widest`} />
      <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
        {pending ? c("working") : t("useSubmit")}
      </button>
    </form>
  );
}
