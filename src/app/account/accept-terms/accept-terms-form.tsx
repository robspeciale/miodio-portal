"use client";
// The box and the button. The tick is saved by src/lib/terms/actions.ts.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import type { FormState } from "@/lib/auth/actions";
import { acceptTerms } from "@/lib/terms/actions";
import { ErrorNote, primaryButton } from "@/components/auth/form-bits";
import { TermsCheckbox } from "@/components/legal/terms-checkbox";

// version: the Terms this page was opened with, so that a tick never counts
// for newer Terms the person has not seen.
export function AcceptTermsForm({ version }: { version: string }) {
  const t = useTranslations("terms.page");
  const e = useTranslations("auth.errors");
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState(acceptTerms, {} as FormState);
  return (
    <form action={action} className="flex flex-col gap-5">
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      <input type="hidden" name="terms_version" value={version} />
      <TermsCheckbox />
      <button type="submit" disabled={pending} className={primaryButton}>
        {pending ? c("working") : t("submit")}
      </button>
    </form>
  );
}
