"use client";
// The parts of the account security page that run in the browser: the forms,
// the browser's own passkey and security key prompts, and the remove buttons
// (which ask "are you sure?" and can show an error).
import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { FormState } from "@/lib/auth/actions";
import {
  changeEmail, checkRecent, connectGoogle, disconnectGoogle, finishAdding, removeMethod, removePasskey, renamePasskey,
} from "@/lib/auth/security-actions";
import { ErrorNote, inputClass, primaryButton, secondaryButton } from "@/components/auth/form-bits";
import { TotpSetup } from "@/components/auth/totp-setup";
import { keyProblem } from "@/components/auth/key-button";
import { smallButton } from "./rows";

const panel = "flex flex-col gap-4 rounded-xl border border-hair p-4 sm:p-5";
const quietLink = "text-center text-sm text-ink-3 hover:text-ink";

// "Cancel" in an open form: back to the plain page.
function Cancel() {
  const t = useTranslations("auth.security");
  return <Link href="/account/security" prefetch={false} scroll={false} className={quietLink}>{t("cancel")}</Link>;
}

// ---- Email ----------------------------------------------------------------
export function ChangeEmail() {
  const t = useTranslations("auth.security");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [state, action, pending] = useActionState(changeEmail, {} as FormState);
  return (
    <form action={action} className={panel}>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      <div className="flex flex-col gap-2">
        <label htmlFor="new-email" className="text-sm text-ink-2">{t("emailNew")}</label>
        <input id="new-email" name="email" type="email" required autoComplete="email" maxLength={320}
          defaultValue={state.email} className={inputClass} />
        <p className="text-xs text-ink-3">{t("emailHow")}</p>
      </div>
      <button type="submit" disabled={pending} className={primaryButton}>{pending ? c("working") : t("emailSend")}</button>
      <Cancel />
    </form>
  );
}

// ---- Google ---------------------------------------------------------------
export function ConnectGoogle() {
  const t = useTranslations("auth.security");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [state, action, pending] = useActionState(connectGoogle, {} as FormState);
  return (
    <form action={action} className="flex flex-col gap-2">
      <button type="submit" disabled={pending} className={smallButton}>{pending ? c("working") : t("googleConnect")}</button>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
    </form>
  );
}

export function DisconnectGoogle() {
  const t = useTranslations("auth.security");
  return <Confirmed action={disconnectGoogle} label={t("googleDisconnect")} question={t("googleSure")} yes={t("googleYes")} />;
}

// ---- Authenticator app ----------------------------------------------------
// First a name (it can be left empty), then the QR code.
export function AddApp() {
  const t = useTranslations("auth.security");
  const [name, setName] = useState("");
  const [named, setNamed] = useState(false);
  return (
    <div className={panel}>
      {named ? <TotpSetup from="security" name={name} /> : (
        <form onSubmit={(ev) => { ev.preventDefault(); setNamed(true); }} className="flex flex-col gap-4">
          <NameField value={name} onChange={setName} hint={t("appNameHint")} />
          <button type="submit" className={primaryButton}>{t("continue")}</button>
        </form>
      )}
      <Cancel />
    </div>
  );
}

// ---- Security key ---------------------------------------------------------
// Two kinds, and the browser must be told which one to ask for: "platform" is
// this device itself (Face ID, fingerprint, Windows Hello); "cross-platform"
// is something separate, such as a USB key or a phone.
const KINDS = {
  platform: { hints: ["client-device"] },
  "cross-platform": { hints: ["security-key", "hybrid"] },
} as const;
export function AddKey() {
  const t = useTranslations("auth.security");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [name, setName] = useState("");
  const [error, setError] = useState<"keyFailed" | "keyCancelled" | "keyUnsupported" | "nameTaken" | "tooManyMethods" | null>(null);
  const [pending, start] = useTransition();

  const add = (kind: keyof typeof KINDS) => start(async () => {
    setError(null);
    if (!window.PublicKeyCredential) return setError("keyUnsupported");
    // Still confirmed it is them? (Goes to the check page when not.)
    await checkRecent("key");
    const auth = createClient().auth;
    // Supabase wants a different name for every key.
    const friendlyName = name.trim() || `Security key ${new Date().toISOString()}`;
    const { error } = await auth.mfa.webauthn.register({ friendlyName }, {
      hints: [...KINDS[kind].hints],
      authenticatorSelection: { authenticatorAttachment: kind },
      // We do not need to know the maker of the key, and asking for it makes
      // some browsers show a second, worrying question.
      attestation: "none",
    });
    if (error) {
      // The prompt was closed: clear away the half-made entry, so the same
      // name can be used on the next try.
      const { data } = await auth.mfa.listFactors();
      const left = data?.all.filter((f) => f.factor_type === "webauthn" && f.status === "unverified") ?? [];
      for (const f of left) await auth.mfa.unenroll({ factorId: f.id });
      const code = (error as { code?: string }).code;
      return setError(code === "mfa_factor_name_conflict" ? "nameTaken"
        : code === "too_many_enrolled_mfa_factors" ? "tooManyMethods" : keyProblem(error));
    }
    await finishAdding("key"); // writes it down, then moves on
  });

  return (
    <div className={panel}>
      {error && <ErrorNote>{e(error)}</ErrorNote>}
      <NameField value={name} onChange={setName} hint={t("keyNameHint")} />
      <button type="button" disabled={pending} onClick={() => add("platform")} className={primaryButton}>
        {pending ? c("working") : t("keyThisDevice")}
      </button>
      <button type="button" disabled={pending} onClick={() => add("cross-platform")} className={secondaryButton}>{t("keySeparate")}</button>
      <Cancel />
    </div>
  );
}

// The name box shared by apps and keys, to tell several apart later.
function NameField({ value, onChange, hint }: { value: string; onChange: (v: string) => void; hint: string }) {
  const t = useTranslations("auth.security");
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="method-name" className="text-sm text-ink-2">{t("nameLabel")}</label>
      <input id="method-name" value={value} onChange={(ev) => onChange(ev.target.value)} maxLength={60} autoComplete="off"
        placeholder={hint} className={inputClass} />
    </div>
  );
}

// ---- Passkeys -------------------------------------------------------------
// The browser asks for Face ID, a fingerprint or a security key.
export function AddPasskey() {
  const t = useTranslations("auth.security");
  const e = useTranslations("auth.errors");
  const c = useTranslations("auth.common");
  const [error, setError] = useState<"passkeyFailed" | "passkeyCancelled" | "passkeyUnsupported" | null>(null);
  const [pending, start] = useTransition();

  const add = () => start(async () => {
    setError(null);
    if (!window.PublicKeyCredential) return setError("passkeyUnsupported");
    await checkRecent("passkey");
    const { error } = await createClient().auth.registerPasskey();
    if (error) return setError(keyProblem(error) === "keyCancelled" ? "passkeyCancelled" : "passkeyFailed");
    await finishAdding("passkey");
  });

  return (
    <div className="flex shrink-0 flex-col gap-2">
      <button type="button" onClick={add} disabled={pending} className={smallButton}>{pending ? c("working") : t("passkeyAdd")}</button>
      {error && <ErrorNote>{e(error)}</ErrorNote>}
    </div>
  );
}

export function RenamePasskey({ id, name }: { id: string; name: string }) {
  const t = useTranslations("auth.security");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(renamePasskey, {} as FormState);
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className="text-sm text-ice hover:underline">{t("rename")}</button>;
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={id} />
      <input name="name" defaultValue={name} required maxLength={60} aria-label={t("nameLabel")}
        className="w-40 rounded-lg border border-hair bg-surface px-3 py-1.5 text-sm focus:border-blue focus:outline-none" />
      <button type="submit" disabled={pending} className="text-sm text-ice hover:underline">{pending ? c("working") : t("save")}</button>
      <button type="button" onClick={() => setOpen(false)} className="text-sm text-ink-3 hover:text-ink">{t("cancel")}</button>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
    </form>
  );
}

// ---- Removing -------------------------------------------------------------
export function RemoveButton({ kind, id }: { kind: "method" | "passkey"; id: string }) {
  const t = useTranslations("auth.security");
  return <Confirmed action={kind === "method" ? removeMethod : removePasskey} id={id} label={t("remove")} question={t("removeSure")} yes={t("removeYes")} />;
}

// A button that asks once more before it does anything.
function Confirmed({ action, id, label, question, yes }: {
  action: (prev: FormState, form: FormData) => Promise<FormState>; id?: string; label: string; question: string; yes: string;
}) {
  const t = useTranslations("auth.security");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [asking, setAsking] = useState(false);
  const [state, submit, pending] = useActionState(action, {} as FormState);
  if (!asking) {
    return <button type="button" onClick={() => setAsking(true)} className="shrink-0 text-sm text-red hover:underline">{label}</button>;
  }
  return (
    <form action={submit} className="flex flex-col items-start gap-2">
      {id && <input type="hidden" name="id" value={id} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-ink-2">{question}</span>
        <button type="submit" disabled={pending} className="font-medium text-red hover:underline disabled:opacity-60">{pending ? c("working") : yes}</button>
        <button type="button" onClick={() => setAsking(false)} className="text-ink-3 hover:text-ink">{t("cancel")}</button>
      </div>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
    </form>
  );
}
