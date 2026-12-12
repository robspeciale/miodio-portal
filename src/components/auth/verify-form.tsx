"use client";
// Asks for the code from the authenticator app (people who already set one up).
// "from" says where to go afterwards: "set-password" returns to that page;
// "set-password-security" returns to it in its "opened from Account >
// Security" form; anything else goes to the person's start page. "next" (team only) is a team
// page to return to after a fresh code, such as a saved login's reveal; the
// server checks it again (safeReturnPath in src/lib/auth/route-for.ts).
//
// "Use a recovery code" switches to the recovery code box, for people who
// lost their authenticator app. It is not offered for a fresh-code check
// ("next" set): someone already signed in with two-factor has no need for it.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { verifyCode, type FormState } from "@/lib/auth/actions";
import { ErrorNote, primaryButton } from "./form-bits";
import { CodeInput } from "./code-input";
import { RecoveryForm } from "@/components/recovery/recovery-form";

export function VerifyForm({ from, next }: { from?: "set-password" | "set-password-security"; next?: string }) {
  const t = useTranslations("auth.verify2fa");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const r = useTranslations("recovery");
  const [state, action, pending] = useActionState(verifyCode, {} as FormState);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const switchLink = "text-center text-sm text-ice hover:underline";

  if (recoveryMode) {
    return (
      <div className="flex flex-col gap-4">
        <RecoveryForm />
        <button type="button" onClick={() => setRecoveryMode(false)} className={switchLink}>{r("useApp")}</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <form action={action} className="flex flex-col gap-3">
        {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
        <input type="hidden" name="from" value={from ?? ""} />
        {next && <input type="hidden" name="next" value={next} />}
        <CodeInput label={c("codeLabel")} placeholder={c("codePlaceholder")} />
        <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
          {pending ? c("working") : t("submit")}
        </button>
      </form>
      {!next && (
        <button type="button" onClick={() => setRecoveryMode(true)} className={switchLink}>{r("useInstead")}</button>
      )}
    </div>
  );
}
