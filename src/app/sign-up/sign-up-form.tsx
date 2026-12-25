"use client";
// The sign-up choices: Google, or email with either a password or emailed
// sign-in links. Both run as server actions (src/lib/auth/actions.ts).
// Passkeys need an account first; people add one later in Account > Security.
//
// Layout: Google button first; then a two-way switch ("Password" or "Email
// link") that decides what the form asks for; name and company share a row;
// the password has a show/hide eye and a live checklist of the rule.
import { useActionState, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { signInWithGoogle, signUpWithEmail, type FormState } from "@/lib/auth/actions";
import { ErrorNote, inputClass, primaryButton, secondaryButton } from "@/components/auth/form-bits";
import { AuthGlass } from "@/components/auth/auth-glass";
import { EyeIcon, GoogleIcon, MailIcon } from "@/components/auth/icons";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";

// The password rule, one check per line of the checklist.
const RULES = [
  { key: "ruleLength", test: (p: string) => p.length >= 10 },
  { key: "ruleUpper", test: (p: string) => /[A-Z]/.test(p) },
  { key: "ruleLower", test: (p: string) => /[a-z]/.test(p) },
  { key: "ruleNumber", test: (p: string) => /\d/.test(p) },
] as const;

const label = "mb-1.5 block text-sm font-medium text-ink-2";

export function SignUpForm() {
  const t = useTranslations("signUp");
  const s = useTranslations("signIn");
  const e = useTranslations("auth.errors");
  const c = useTranslations("auth.common");

  const [google, googleAction, googlePending] = useActionState(signInWithGoogle, {} as FormState);
  const [state, action, pending] = useActionState(signUpWithEmail, {} as FormState);
  const [method, setMethod] = useState<"password" | "link">("password");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  // On a slow connection someone (or their password manager) can fill the
  // password in before this code is running. Two things keep that text safe:
  //   1. The box uses defaultValue, not value: the browser owns the text and
  //      React never writes over it. (With "value", a click right at start-up
  //      could empty the box before step 2 had finished.)
  //   2. As soon as the form starts, "password" picks up what is already
  //      there, for the checklist and the hidden "confirm" field.
  const passwordBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (passwordBox.current?.value) setPassword(passwordBox.current.value);
  }, []);
  // The bot check (Cloudflare Turnstile): "human" turns true once it hands us
  // a token; "checkFailed" when it could not load at all.
  const [human, setHuman] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const busy = googlePending || pending;
  const error = state.error ?? google.error ?? (checkFailed ? "botCheckUnavailable" : undefined);
  // Browser-side copy of the password rule, so mistakes show before sending.
  const pattern = "(?=.*[a-z])(?=.*[A-Z])(?=.*\\d).{10,}";

  // Sent: a clear "check your inbox" panel replaces the form.
  if (state.notice === "signupSent") {
    return (
      <div className="rounded-2xl border border-blue/30 bg-blue/5 p-6 text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-full bg-blue/15 text-ice"><MailIcon /></span>
        <h2 className="mt-4 font-display text-xl font-semibold">{t("sentTitle")}</h2>
        <p className="mt-2 text-sm text-ink-2" role="status">{t("sent", { email: state.email ?? "" })}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {error && <ErrorNote>{e(error)}</ErrorNote>}

      <form action={googleAction}>
        {/* data-glass-host + AuthGlass: liquid glass behind the button (see auth-glass.tsx) */}
        <button type="submit" disabled={busy} data-glass-host="" className={`${secondaryButton} h-12`}>
          <AuthGlass kind="button" />
          <GoogleIcon />
          {s("google")}
        </button>
      </form>

      <div className="flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">
        <span className="h-px flex-1 bg-hair" />
        {t("orEmail")}
        <span className="h-px flex-1 bg-hair" />
      </div>

      <form action={action} className="flex flex-col gap-4">
        <input type="hidden" name="intent" value={method} />

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="full_name" className={label}>{t("fullName")}</label>
            <div data-glass-host="" className="glass-field rounded-xl">
              <AuthGlass kind="field" />
              <input id="full_name" name="full_name" required maxLength={120} autoComplete="name"
                defaultValue={state.fullName} placeholder={t("fullNamePlaceholder")} className={inputClass} />
            </div>
          </div>
          <div>
            <label htmlFor="company" className={label}>
              {t("companyShort")} <span className="font-normal text-ink-3">{t("optional")}</span>
            </label>
            <div data-glass-host="" className="glass-field rounded-xl">
              <AuthGlass kind="field" />
              <input id="company" name="company" maxLength={200} autoComplete="organization"
                defaultValue={state.company} placeholder={t("companyPlaceholder")} className={inputClass} />
            </div>
          </div>
        </div>

        <div>
          <label htmlFor="email" className={label}>{t("workEmail")}</label>
          {/* Each field sits in a glass box ("glass-field": the input itself turns see-through once the glass shows) */}
          <div data-glass-host="" className="glass-field rounded-xl">
            <AuthGlass kind="field" />
            <input id="email" name="email" type="email" required autoComplete="email"
              defaultValue={state.email} placeholder={s("emailPlaceholder")} className={inputClass} />
          </div>
        </div>

        {/* How to sign in: a two-way switch. Real radio buttons underneath,
            so it works with a keyboard and screen readers. */}
        <fieldset>
          <legend className={label}>{t("choose")}</legend>
          {/* The switch's box is field glass; the picked side is blue glass (like the website's picked buttons). */}
          <div data-glass-host="" className="grid grid-cols-2 gap-1 rounded-xl border border-hair bg-surface-2 p-1">
            <AuthGlass kind="field" />
            {(["password", "link"] as const).map((m) => (
              <label key={m} data-glass-host=""
                className="cursor-pointer rounded-lg px-3 py-2 text-center text-sm font-medium text-ink-2 transition-colors has-[:checked]:bg-blue has-[:checked]:text-white has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-blue">
                {method === m && <AuthGlass kind="primary" />}
                <input type="radio" name="method" value={m} checked={method === m}
                  onChange={() => setMethod(m)} className="sr-only" />
                {m === "password" ? t("tabPassword") : t("tabLink")}
              </label>
            ))}
          </div>
        </fieldset>

        {method === "password" ? (
          <div>
            <label htmlFor="password" className={label}>{t("createPassword")}</label>
            <div data-glass-host="" className="glass-field relative rounded-xl">
              <AuthGlass kind="field" />
              <input ref={passwordBox} id="password" name="password" type={showPassword ? "text" : "password"} required
                autoComplete="new-password" minLength={10} pattern={pattern} title={t("ruleTitle")}
                defaultValue={password} onChange={(ev) => setPassword(ev.target.value)}
                aria-describedby="password-rules" className={`${inputClass} pr-12`} />
              <button type="button" onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? t("hidePassword") : t("showPassword")}
                className="absolute inset-y-0 right-0 grid w-12 place-items-center text-ink-3 hover:text-ink">
                <EyeIcon off={showPassword} />
              </button>
            </div>
            {/* The rule as a live checklist: each line turns green when met. */}
            <ul id="password-rules" className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              {RULES.map((r) => {
                const ok = r.test(password);
                return (
                  <li key={r.key} className={`flex items-center gap-2 ${ok ? "text-mint" : "text-ink-3"}`}>
                    <span aria-hidden="true" className={`size-1.5 rounded-full ${ok ? "bg-mint" : "bg-ink-3/60"}`} />
                    {t(r.key)}
                  </li>
                );
              })}
            </ul>
            {/* Typing it once with the eye is enough; the server still checks the rule. */}
            <input type="hidden" name="confirm" value={password} />
          </div>
        ) : (
          <p className="rounded-xl border border-hair bg-surface px-4 py-3 text-sm text-ink-2">{t("withLinkHelp")}</p>
        )}

        {/* The bot check. It adds a hidden "cf-turnstile-response" field to
            this form; the button waits until the check has passed. */}
        <TurnstileWidget onReady={setHuman} onFailed={setCheckFailed} resetOn={state} />

        <button type="submit" disabled={busy || !human} data-glass-host="" className={`${primaryButton} mt-1 h-12`}>
          <AuthGlass kind="primary" />
          {pending ? c("working") : method === "password" ? t("submitPassword") : t("submitLink")}
        </button>

        <p className="text-center text-xs text-ink-3">
          {t.rich("legal", {
            privacy: (chunks) => <a href="https://miodiollc.com/privacy" className="text-ink-2 underline underline-offset-2 hover:text-ink">{chunks}</a>,
          })}
        </p>
      </form>
    </div>
  );
}
