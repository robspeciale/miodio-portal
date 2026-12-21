"use client";
// The code step on the proposal link page: "Email me a code", then a box
// for the 6 digits. A right code reloads the page with the proposal.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import {
  sendProposalCode, verifyProposalCode, type ProposalCodeState,
} from "@/lib/agreements/proposal-actions";
import { ErrorNote, Notice, inputClass, primaryButton, secondaryButton } from "@/components/auth/form-bits";

// pay: the way to pay the client picked in an email ("ach" or "card"),
// kept through the code step so the pay card starts on it.
export function CodeForms({ link, pay }: { link: string; pay?: "ach" | "card" }) {
  const t = useTranslations("proposal");
  const c = useTranslations("auth.common");
  // One state for both forms, so the newest answer always wins. The hidden
  // "intent" field says which button was pressed.
  const [state, act, pending] = useActionState(
    (prev: ProposalCodeState, form: FormData) =>
      form.get("intent") === "send" ? sendProposalCode(prev, form) : verifyProposalCode(prev, form),
    {} as ProposalCodeState,
  );
  // The code box shows once a code was sent; an expired code hides it again.
  const codeSent = state.sent === true;
  const error = state.error;

  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorNote>{t(`errors.${error}`)}</ErrorNote>}
      {codeSent && (
        <form action={act} className="flex flex-col gap-3">
          {!error && <Notice>{t("codeSent")}</Notice>}
          <input type="hidden" name="link" value={link} />
          <input type="hidden" name="intent" value="check" />
          {pay && <input type="hidden" name="pay" value={pay} />}
          <label className="flex flex-col gap-1 text-sm">
            {t("codeLabel")}
            <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required
              className={inputClass} />
          </label>
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? c("working") : t("open")}
          </button>
        </form>
      )}
      <form action={act}>
        <input type="hidden" name="link" value={link} />
        <input type="hidden" name="intent" value="send" />
        <button type="submit" disabled={pending} className={codeSent ? secondaryButton : primaryButton}>
          {pending ? c("working") : codeSent ? t("sendAgain") : t("sendCode")}
        </button>
      </form>
    </div>
  );
}
