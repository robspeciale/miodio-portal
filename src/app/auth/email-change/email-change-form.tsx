"use client";
// The "Confirm" button for an email change, and what happened after pressing it.
import { useActionState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { confirmEmailChange, type EmailChangeState } from "@/lib/auth/security-actions";
import { ErrorNote, Notice, primaryButton } from "@/components/auth/form-bits";

export function EmailChangeForm({ token }: { token: string }) {
  const t = useTranslations("auth.emailChange");
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState(confirmEmailChange, {} as EmailChangeState);

  if (state.result === "half") return <Notice>{t("half")}</Notice>;
  if (state.result === "invalid") return <ErrorNote>{t("invalid")}</ErrorNote>;
  if (state.result === "done") {
    return (
      <div className="flex flex-col gap-5">
        <Notice>{t("done")}</Notice>
        <Link href={state.signedIn ? "/account/security" : "/sign-in"} className={primaryButton}>
          {state.signedIn ? t("toSecurity") : t("toSignIn")}
        </Link>
      </div>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-5">
      <input type="hidden" name="token_hash" value={token} />
      <p className="text-sm text-ink-2">{t("body")}</p>
      <button type="submit" disabled={pending} className={primaryButton}>{pending ? c("working") : t("submit")}</button>
    </form>
  );
}
