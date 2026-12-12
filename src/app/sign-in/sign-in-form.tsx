"use client";
// The sign-in choices: Google, a passkey, or email (password, emailed link,
// or "forgot password"). Google and email run as server actions; passkeys
// need the browser's own passkey prompt, so they run here in the browser.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { goHome, signInWithEmail, signInWithGoogle, type FormState } from "@/lib/auth/actions";
import { ErrorNote, Notice, inputClass, primaryButton, secondaryButton } from "@/components/auth/form-bits";
import { AuthGlass } from "@/components/auth/auth-glass";
import { EyeIcon, FingerprintIcon, GoogleIcon, MailIcon, SignInIcon } from "@/components/auth/icons";

// Field labels, the same as on the sign-up form.
const label = "text-sm font-medium text-ink-2";

// initialError: a problem passed in the address, such as an expired link.
export function SignInForm({ initialError }: { initialError?: "linkInvalid" }) {
  const t = useTranslations("signIn");
  const a = useTranslations("auth.signIn");
  const e = useTranslations("auth.errors");
  const c = useTranslations("auth.common");

  const [google, googleAction, googlePending] = useActionState(signInWithGoogle, {} as FormState);
  const [email, emailAction, emailPending] = useActionState(signInWithEmail, {} as FormState);
  const [passkeyError, setPasskeyError] = useState<"passkeyFailed" | "passkeyCancelled" | "passkeyUnsupported" | null>(null);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false); // the eye button shows the typed password
  const u = useTranslations("signUp");

  // Passkey: the browser shows its own prompt (Face ID, fingerprint, security key).
  async function usePasskey() {
    setPasskeyError(null);
    if (!window.PublicKeyCredential) return setPasskeyError("passkeyUnsupported");
    setPasskeyPending(true);
    const { error } = await createClient().auth.signInWithPasskey();
    if (error) {
      setPasskeyPending(false);
      // The person closed the prompt: say so gently rather than "failed".
      return setPasskeyError(error.name === "NotAllowedError" || /cancel|abort/i.test(error.message) ? "passkeyCancelled" : "passkeyFailed");
    }
    // Signed in. The server decides where this person starts.
    await goHome();
  }

  // Only the most recent problem is shown.
  const error = email.error ?? google.error ?? passkeyError ?? initialError;
  const busy = googlePending || emailPending || passkeyPending;

  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorNote>{e(error)}</ErrorNote>}
      {email.notice && <Notice>{a(email.notice, { email: email.email ?? "" })}</Notice>}

      <form action={googleAction}>
        {/* data-glass-host + AuthGlass: liquid glass behind the button (see auth-glass.tsx) */}
        <button type="submit" disabled={busy} data-glass-host="" className={`${secondaryButton} h-12`}>
          <AuthGlass kind="button" />
          <GoogleIcon />
          {t("google")}
        </button>
      </form>

      <button type="button" onClick={usePasskey} disabled={busy} data-glass-host="" className={`${secondaryButton} h-12`}>
        <AuthGlass kind="button" />
        <FingerprintIcon />
        {a("passkey")}
        <span className="rounded border border-blue/50 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-widest text-ice">
          {a("beta")}
        </span>
      </button>

      <div className="my-1 flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">
        <span className="h-px flex-1 bg-hair" />
        {t("or")}
        <span className="h-px flex-1 bg-hair" />
      </div>

      {/* One form, three buttons: each says what to do in "intent".
          "Sign in" comes first in the page's order, so pressing Enter signs in;
          the grid places "Forgot password?" next to the Password label. */}
      <form action={emailAction} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-3">
        <label htmlFor="email" className={`col-span-2 ${label}`}>{t("email")}</label>
        {/* The field sits in a glass box ("glass-field": the input itself turns see-through once the glass shows) */}
        <div data-glass-host="" className="glass-field col-span-2 rounded-xl">
          <AuthGlass kind="field" />
          <input id="email" name="email" type="email" required autoComplete="username webauthn"
            defaultValue={email.email} placeholder={t("emailPlaceholder")} className={inputClass} />
        </div>

        <label htmlFor="password" className={`row-start-3 mt-1 ${label}`}>{a("passwordLabel")}</label>
        <div data-glass-host="" className="glass-field relative col-span-2 row-start-4 rounded-xl">
          <AuthGlass kind="field" />
          <input id="password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password"
            className={`${inputClass} pr-12`} />
          <button type="button" onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? u("hidePassword") : u("showPassword")}
            className="absolute inset-y-0 right-0 grid w-12 place-items-center text-ink-3 hover:text-ink">
            <EyeIcon off={showPassword} />
          </button>
        </div>

        <button type="submit" name="intent" value="password" disabled={busy} data-glass-host=""
          className={`col-span-2 row-start-5 mt-2 h-12 ${primaryButton}`}>
          <AuthGlass kind="primary" />
          <SignInIcon />
          {emailPending ? c("working") : a("submit")}
        </button>
        <button type="submit" name="intent" value="reset" disabled={busy}
          className="col-start-2 row-start-3 mt-1 text-sm text-ice hover:underline disabled:opacity-60">
          {a("forgotPassword")}
        </button>
        <button type="submit" name="intent" value="link" disabled={busy}
          className="col-span-2 row-start-6 mt-1 inline-flex items-center justify-center gap-2 text-sm text-ice hover:underline disabled:opacity-60">
          <MailIcon />
          {a("magicLinkInstead")}
        </button>
      </form>
    </div>
  );
}
