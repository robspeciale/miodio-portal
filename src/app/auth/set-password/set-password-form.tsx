"use client";
// The new-password form. The rule (10+ characters, lower and upper case and a
// number) is checked by the browser, again by our server, and by Supabase.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { setPassword, type FormState } from "@/lib/auth/actions";
import { ErrorNote, inputClass, primaryButton } from "@/components/auth/form-bits";

// from: "security" when opened from Account > Security (saving returns
// there); "prompt" when offered after an emailed-link sign-in (saving goes on
// to the person's start page, like a plain save).
export function SetPasswordForm({ from }: { from?: "security" | "prompt" }) {
  const t = useTranslations("auth.setPassword");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [state, action, pending] = useActionState(setPassword, {} as FormState);
  // Browser-side copy of the rule, so mistakes show before sending.
  const pattern = "(?=.*[a-z])(?=.*[A-Z])(?=.*\\d).{10,}";

  return (
    <form action={action} className="flex flex-col gap-3">
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      {from && <input type="hidden" name="from" value={from} />}
      <label htmlFor="password" className="text-sm text-ink-2">{t("newPassword")}</label>
      <input id="password" name="password" type="password" required autoComplete="new-password"
        minLength={10} pattern={pattern} title={t("rule")} aria-describedby="password-rule" className={inputClass} />
      <p id="password-rule" className="text-xs text-ink-3">{t("rule")}</p>
      <label htmlFor="confirm" className="mt-1 text-sm text-ink-2">{t("confirmPassword")}</label>
      <input id="confirm" name="confirm" type="password" required autoComplete="new-password" className={inputClass} />
      <button type="submit" disabled={pending} className={`mt-3 ${primaryButton}`}>
        {pending ? c("working") : t("submit")}
      </button>
    </form>
  );
}
