"use client";
// The check for people without two-step verification: their password (only when
// they chose one), or a link sent to their email address.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import type { FormState } from "@/lib/auth/actions";
import { confirmWithLink, confirmWithPassword } from "@/lib/auth/security-actions";
import { ErrorNote, inputClass, Notice, primaryButton, secondaryButton } from "@/components/auth/form-bits";

export function ConfirmForm({ to, email, hasPassword }: { to: string; email: string; hasPassword: boolean }) {
  const t = useTranslations("auth.confirm");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [password, passwordAction, checking] = useActionState(confirmWithPassword, {} as FormState);
  const [link, linkAction, sending] = useActionState(confirmWithLink, {} as FormState);

  return (
    <div className="flex flex-col gap-4">
      {hasPassword && (
        <form action={passwordAction} className="flex flex-col gap-3">
          {password.error && <ErrorNote>{e(password.error)}</ErrorNote>}
          <input type="hidden" name="to" value={to} />
          {/* Hidden, but it tells password managers which saved password fits. */}
          <input type="email" name="email" value={email} readOnly hidden autoComplete="username" />
          <label htmlFor="password" className="text-sm text-ink-2">{t("password")}</label>
          <input id="password" name="password" type="password" required autoComplete="current-password" className={inputClass} />
          <button type="submit" disabled={checking} className={`mt-2 ${primaryButton}`}>{checking ? c("working") : t("submit")}</button>
        </form>
      )}
      <form action={linkAction} className="flex flex-col gap-3">
        {link.error && <ErrorNote>{e(link.error)}</ErrorNote>}
        {link.notice && <Notice>{t("linkSent", { email })}</Notice>}
        <input type="hidden" name="to" value={to} />
        <button type="submit" disabled={sending} className={hasPassword ? secondaryButton : primaryButton}>
          {sending ? c("working") : t("link")}
        </button>
      </form>
    </div>
  );
}
