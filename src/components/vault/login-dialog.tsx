"use client";
// "Add a login" and "Replace": a button that opens a small window with the
// saved-login form. The form posts to the saveLoginAction server action,
// which seals the secret ON THE SERVER (src/lib/vault/service.ts). Nothing
// is sealed or stored in the browser, and the secret never comes back.
//
// The window is the browser's own <dialog>, so the Escape key, focus and the
// dimmed background work without extra code.
import { useActionState, useEffect, useId, useRef, startTransition, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { saveLoginAction, type VaultFormState } from "@/lib/vault/actions";
import { LIMITS_FOR_FORMS, VAULT_TYPE_LIST } from "./limits";
import { ErrorNote, inputClass } from "@/components/auth/form-bits";

type Props = {
  orgId: string;
  // To replace an existing login; leave out to add a new one.
  item?: { id: string; systemName: string; type: (typeof VAULT_TYPE_LIST)[number]; projectId: string | null };
  // The company's projects: the login is deleted 30 days after its project ends.
  projects: { id: string; name: string }[];
  trigger: { label: string; className: string; icon?: ReactNode };
};

export function LoginDialog({ orgId, item, projects, trigger }: Props) {
  const t = useTranslations("vault.form");
  const e = useTranslations("vault.errors");
  const c = useTranslations("auth.common");
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<VaultFormState, FormData>(saveLoginAction, {});

  // Saved: clear the form (the secret leaves the page) and close the window.
  useEffect(() => {
    if (state.done) {
      form.current?.reset();
      dialog.current?.close();
    }
  }, [state]);

  // Sent by hand instead of <form action>, so a refused save keeps what was
  // typed (React empties a form after its action runs).
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  }

  const title = item ? t("replaceTitle", { name: item.systemName }) : t("addTitle");

  return (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()} className={trigger.className}>
        {trigger.icon}
        {trigger.label}
      </button>
      <dialog ref={dialog} aria-labelledby={`${ids}-title`}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-3xl border border-hair bg-bg p-0 text-ink shadow-2xl backdrop:bg-black/60">
        <form ref={form} onSubmit={onSubmit} className="flex flex-col gap-4 p-6">
          <h2 id={`${ids}-title`} className="font-display text-xl font-semibold tracking-tight">{title}</h2>
          <p className="text-sm text-ink-2">{t("intro")}</p>
          <input type="hidden" name="org" value={orgId} />
          {item && <input type="hidden" name="item" value={item.id} />}

          <label className="flex flex-col gap-1 text-sm text-ink-2">
            {t("systemName")}
            <input name="systemName" required maxLength={LIMITS_FOR_FORMS.systemName} defaultValue={item?.systemName}
              placeholder={t("systemNamePlaceholder")} className={`${inputClass} text-ink`} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            {t("type")}
            <select name="type" defaultValue={item?.type ?? "login"} className={`${inputClass} text-ink`}>
              {VAULT_TYPE_LIST.map((type) => <option key={type} value={type}>{t(`types.${type}`)}</option>)}
            </select>
          </label>
          {projects.length > 0 && (
            <label className="flex flex-col gap-1 text-sm text-ink-2">
              {t("project")}
              <select name="project" defaultValue={item?.projectId ?? ""} className={`${inputClass} text-ink`}>
                <option value="">{t("allWork")}</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            {t("username")}
            <input name="username" maxLength={LIMITS_FOR_FORMS.username} autoComplete="off" spellCheck={false}
              placeholder={t("usernamePlaceholder")} className={`${inputClass} text-ink`} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            {t("secret")}
            <input name="secret" type="password" required maxLength={LIMITS_FOR_FORMS.secret} autoComplete="new-password"
              className={`${inputClass} text-ink`} />
          </label>
          <p className="text-xs text-ink-3">{item ? t("replaceNote") : t("sealNote")}</p>

          {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => dialog.current?.close()}
              className="min-h-11 rounded-xl px-4 text-sm text-ink-3 hover:text-ink">
              {t("cancel")}
            </button>
            <button type="submit" disabled={pending}
              className="min-h-11 rounded-xl bg-blue px-5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60">
              {pending ? c("working") : item ? t("replaceSubmit") : t("addSubmit")}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
