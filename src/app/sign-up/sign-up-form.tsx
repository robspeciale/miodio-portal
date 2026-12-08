"use client";
// The sign-up choices: Google, or email with either a password or emailed
// sign-in links. Both run as server actions (src/lib/auth/actions.ts).
// Passkeys need an account first; people add one later in Account > Security.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { signInWithGoogle, signUpWithEmail, type FormState } from "@/lib/auth/actions";
import { ErrorNote, Notice, inputClass, primaryButton, secondaryButton } from "@/components/auth/form-bits";
import { GoogleIcon, MailIcon, SignInIcon } from "@/components/auth/icons";

export function SignUpForm() {
  const t = useTranslations("signUp");
  const s = useTranslations("signIn");
  const p = useTranslations("auth.setPassword");
  const e = useTranslations("auth.errors");
  const c = useTranslations("auth.common");

  const [google, googleAction, googlePending] = useActionState(signInWithGoogle, {} as FormState);
  const [state, action, pending] = useActionState(signUpWithEmail, {} as FormState);
  // Which way to sign in: "password" (default) or "link".
  const [method, setMethod] = useState<"password" | "link">("password");
  const busy = googlePending || pending;
  const error = state.error ?? google.error;
  // Browser-side copy of the password rule, so mistakes show before sending.
  const pattern = "(?=.*[a-z])(?=.*[A-Z])(?=.*\\d).{10,}";

  // Sent: only the "check your inbox" note is left to show.
  if (state.notice === "signupSent") {
    return <Notice>{t("sent", { email: state.email ?? "" })}</Notice>;
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <ErrorNote>{e(error)}</ErrorNote>}

      <form action={googleAction}>
        <button type="submit" disabled={busy} className={secondaryButton}>
          <GoogleIcon />
          {s("google")}
        </button>
      </form>

      <div className="my-3 flex items-center gap-3 font-mono text-xs uppercase tracking-widest text-ink-3">
        <span className="h-px flex-1 bg-hair" />
        {s("or")}
        <span className="h-px flex-1 bg-hair" />
      </div>

      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="intent" value={method} />
        <label htmlFor="full_name" className="text-sm text-ink-2">{t("fullName")}</label>
        <input id="full_name" name="full_name" required maxLength={120} autoComplete="name"
          defaultValue={state.fullName} className={inputClass} />

        <label htmlFor="company" className="mt-1 text-sm text-ink-2">{t("company")}</label>
        <input id="company" name="company" maxLength={200} autoComplete="organization"
          defaultValue={state.company} placeholder={t("companyPlaceholder")} className={inputClass} />

        <label htmlFor="email" className="mt-1 text-sm text-ink-2">{s("email")}</label>
        <input id="email" name="email" type="email" required autoComplete="email"
          defaultValue={state.email} placeholder={s("emailPlaceholder")} className={inputClass} />

        {/* The two email choices, as radio buttons. */}
        <fieldset className="mt-2 flex flex-col gap-2">
          <legend className="mb-2 text-sm text-ink-2">{t("choose")}</legend>
          {(["password", "link"] as const).map((m) => (
            <label key={m} className="flex cursor-pointer items-start gap-3 rounded-lg border border-hair px-3 py-2 text-sm has-[:checked]:border-blue">
              <input type="radio" name="method" value={m} checked={method === m}
                onChange={() => setMethod(m)} className="mt-1 accent-[var(--color-blue)]" />
              <span>
                {m === "password" ? t("withPassword") : t("withLink")}
                {m === "link" && <span className="block text-xs text-ink-3">{t("withLinkHelp")}</span>}
              </span>
            </label>
          ))}
        </fieldset>

        {method === "password" && (
          <>
            <label htmlFor="password" className="mt-1 text-sm text-ink-2">{p("newPassword")}</label>
            <input id="password" name="password" type="password" required autoComplete="new-password"
              minLength={10} pattern={pattern} title={p("rule")} aria-describedby="password-rule" className={inputClass} />
            <p id="password-rule" className="text-xs text-ink-3">{p("rule")}</p>
            <label htmlFor="confirm" className="mt-1 text-sm text-ink-2">{p("confirmPassword")}</label>
            <input id="confirm" name="confirm" type="password" required autoComplete="new-password" className={inputClass} />
          </>
        )}

        <button type="submit" disabled={busy} className={`mt-3 ${primaryButton}`}>
          {method === "password" ? <SignInIcon /> : <MailIcon />}
          {pending ? c("working") : method === "password" ? t("submitPassword") : t("submitLink")}
        </button>
      </form>
    </div>
  );
}
