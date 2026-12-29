"use client";
// Asks for the second step: a code from an authenticator app, a security key,
// or both to choose from, depending on what the person has set up.
// "from" says where to go afterwards: "set-password" returns to that page;
// "set-password-security" returns to it in its "opened from Account >
// Security" form; "confirm" goes on to the change named in "to" (a fixed word,
// see src/lib/auth/fresh.ts); anything else goes to the person's start page.
// "next" (team only) is a team page to return to after a fresh code, such as
// a saved login's reveal; the server checks it again (safeReturnPath in
// src/lib/auth/route-for.ts).
//
// "Use a recovery code" switches to the recovery code box, for people who
// lost their app or key. It is not offered for a fresh check ("next" or
// "confirm"): someone already signed in with two steps has no need for it.
import { startTransition, useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { continueAfterKey, verifyCode, type FormState } from "@/lib/auth/actions";
import type { Methods } from "@/lib/auth/two-factor";
import { ErrorNote, primaryButton } from "./form-bits";
import { CodeInput } from "./code-input";
import { KeyButtons } from "./key-button";
import { RecoveryForm } from "@/components/recovery/recovery-form";

export type VerifyProps = { from?: "set-password" | "set-password-security" | "confirm"; to?: string; next?: string };

export function VerifyForm({ from, to, next, methods }: VerifyProps & { methods: Methods }) {
  const t = useTranslations("auth.verify2fa");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const r = useTranslations("recovery");
  const [state, action, pending] = useActionState(verifyCode, {} as FormState);
  const [keyState, keyAction] = useActionState(continueAfterKey, {} as FormState);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const switchLink = "text-center text-sm text-ice hover:underline";
  const hasApp = methods.apps.length > 0;
  const hasKey = methods.keys.length > 0;

  if (recoveryMode) {
    return (
      <div className="flex flex-col gap-4">
        <RecoveryForm />
        <button type="button" onClick={() => setRecoveryMode(false)} className={switchLink}>
          {hasApp ? r("useApp") : r("useKey")}
        </button>
      </div>
    );
  }

  // The key worked: tell the server the same "where to" as the code form does.
  function goOn() {
    const form = new FormData();
    form.set("from", from ?? "");
    form.set("to", to ?? "");
    form.set("next", next ?? "");
    startTransition(() => keyAction(form));
  }

  return (
    <div className="flex flex-col gap-4">
      {hasApp && (
        <form action={action} className="flex flex-col gap-3">
          {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
          <input type="hidden" name="from" value={from ?? ""} />
          {to && <input type="hidden" name="to" value={to} />}
          {next && <input type="hidden" name="next" value={next} />}
          <CodeInput label={c("codeLabel")} placeholder={c("codePlaceholder")} />
          <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
            {pending ? c("working") : t("submit")}
          </button>
        </form>
      )}
      {hasApp && hasKey && <p className="text-center text-sm text-ink-3">{t("or")}</p>}
      {keyState.error && <ErrorNote>{e(keyState.error)}</ErrorNote>}
      {hasKey && <KeyButtons keys={methods.keys} onDone={goOn} />}
      {!next && from !== "confirm" && (
        <button type="button" onClick={() => setRecoveryMode(true)} className={switchLink}>{r("useInstead")}</button>
      )}
    </div>
  );
}
