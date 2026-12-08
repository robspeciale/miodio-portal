"use client";
// The buttons on the account security page that need the browser:
// adding an app (shows the QR code), adding a passkey (the browser's own
// passkey prompt) and the remove buttons (so their errors can be shown).
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { removeApp, removePasskey, type FormState } from "@/lib/auth/actions";
import { ErrorNote, secondaryButton } from "@/components/auth/form-bits";
import { TotpSetup } from "@/components/auth/totp-setup";

// "Add an authenticator app": opens the same setup used by the team.
// startOpen: open straight away (after a recovery code removed the old app).
export function AddApp({ startOpen = false }: { startOpen?: boolean }) {
  const t = useTranslations("auth.security");
  const [open, setOpen] = useState(startOpen);
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className={secondaryButton}>{t("appAdd")}</button>;
  }
  return (
    <div className="rounded-xl border border-hair p-5">
      <TotpSetup from="security" />
      <button type="button" onClick={() => setOpen(false)} className="mt-4 w-full text-sm text-ink-3 hover:text-ink">
        {t("cancel")}
      </button>
    </div>
  );
}

// "Add a passkey": the browser asks for Face ID, a fingerprint or a security key.
export function AddPasskey() {
  const t = useTranslations("auth.security");
  const e = useTranslations("auth.errors");
  const c = useTranslations("auth.common");
  const router = useRouter();
  const [error, setError] = useState<"passkeyFailed" | "passkeyCancelled" | "passkeyUnsupported" | null>(null);
  const [pending, setPending] = useState(false);

  async function add() {
    setError(null);
    if (!window.PublicKeyCredential) return setError("passkeyUnsupported");
    setPending(true);
    const { error } = await createClient().auth.registerPasskey();
    setPending(false);
    if (error) {
      return setError(error.name === "NotAllowedError" || /cancel|abort/i.test(error.message) ? "passkeyCancelled" : "passkeyFailed");
    }
    // Reload the page's lists from the server, with a "passkey added" note.
    router.replace("/account/security?done=passkey");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      {error && <ErrorNote>{e(error)}</ErrorNote>}
      <button type="button" onClick={add} disabled={pending} className={secondaryButton}>
        {pending ? c("working") : t("passkeyAdd")}
      </button>
    </div>
  );
}

// A "Remove" button for one app or one passkey.
export function RemoveForm({ kind, id }: { kind: "app" | "passkey"; id: string }) {
  const t = useTranslations("auth.security");
  const e = useTranslations("auth.errors");
  const [state, action, pending] = useActionState(kind === "app" ? removeApp : removePasskey, {} as FormState);
  return (
    <form action={action} className="flex flex-col items-end gap-2">
      <input type="hidden" name={kind === "app" ? "factorId" : "passkeyId"} value={id} />
      <button type="submit" disabled={pending} className="text-sm text-red hover:underline disabled:opacity-60">
        {kind === "app" ? t("appRemove") : t("passkeyRemove")}
      </button>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
    </form>
  );
}
