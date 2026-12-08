"use client";
// Asks for the code from the authenticator app (people who already set one up).
// "from" says where to go afterwards: "set-password" returns to that page;
// anything else goes to the person's start page.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { verifyCode, type FormState } from "@/lib/auth/actions";
import { ErrorNote, primaryButton } from "./form-bits";
import { CodeInput } from "./code-input";

export function VerifyForm({ from }: { from?: "set-password" }) {
  const t = useTranslations("auth.verify2fa");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [state, action, pending] = useActionState(verifyCode, {} as FormState);

  return (
    <form action={action} className="flex flex-col gap-3">
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      <input type="hidden" name="from" value={from ?? ""} />
      <CodeInput label={c("codeLabel")} placeholder={c("codePlaceholder")} />
      <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
        {pending ? c("working") : t("submit")}
      </button>
    </form>
  );
}
