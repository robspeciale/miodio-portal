"use client";
// The team's "Reveal" button for one saved login, ready for a team page
// (for example /team/clients/<org id>/vault). Clients never get it: the
// database refuses vault.reveal to every client role anyway.
//
// How it works:
//   1. "Reveal" opens a small form asking WHY (10 to 500 characters). The
//      client's Owner sees this reason and the team member's name in their
//      access log.
//   2. The revealLoginAction server action asks the database, which checks
//      vault.reveal, a code from the authenticator app entered in the last
//      5 minutes, and the reason, and writes the access log first. Only then
//      does our server open the sealed secret and send it back here, once.
//   3. The value shows for 30 seconds, then this page forgets it.
// If the code is too old, the button links to the code page, which sends the
// person straight back to this page (returnTo) after a fresh code.
import { useEffect, useId, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { revealLoginAction, type RevealResult } from "@/lib/vault/actions";
import { ErrorNote, inputClass } from "@/components/auth/form-bits";

const SHOW_SECONDS = 30;

type Props = {
  itemId: string;
  systemName: string;
  // The team page this button sits on, such as "/team/clients/<org id>/vault".
  returnTo: string;
};

export function RevealButton({ itemId, systemName, returnTo }: Props) {
  const t = useTranslations("vault.reveal");
  const e = useTranslations("vault.errors");
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<RevealResult | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  // Next.js keeps a page you leave alive in the background, so coming back
  // would show the old form, error or even a revealed value. When the page is
  // hidden (or closed), forget everything and start closed next time.
  useEffect(() => () => {
    setOpen(false);
    setResult(null);
    setSecondsLeft(0);
  }, []);

  // Counts down while a value is shown, then forgets it.
  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setTimeout(() => {
      if (secondsLeft === 1) setResult(null);
      setSecondsLeft(secondsLeft - 1);
    }, 1000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
    startTransition(async () => {
      const answer = await revealLoginAction({ itemId, reason, back: returnTo });
      setResult(answer);
      if (answer.ok) {
        setOpen(false);
        setSecondsLeft(SHOW_SECONDS);
      }
    });
  }

  function hide() {
    setResult(null);
    setSecondsLeft(0);
  }

  // The value, for 30 seconds.
  if (result?.ok) {
    return (
      <div data-testid="revealed" className="flex flex-col gap-2 rounded-xl border border-amber/40 bg-amber/10 p-3 text-sm">
        {result.value.username && (
          <p><span className="text-ink-3">{t("username")} </span><span className="break-all font-mono">{result.value.username}</span></p>
        )}
        <p><span className="text-ink-3">{t("secret")} </span><span className="break-all font-mono">{result.value.secret}</span></p>
        <div className="flex items-center gap-3 text-xs text-ink-3">
          <span>{t("hidesIn", { seconds: secondsLeft })}</span>
          <button type="button" onClick={hide} className="font-medium text-blue hover:underline">{t("hide")}</button>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="flex flex-col gap-2">
        <button type="button" onClick={() => { setOpen(true); setResult(null); }}
          aria-label={t("buttonLabel", { name: systemName })}
          className="min-h-9 self-start rounded-lg border border-hair px-3 text-sm font-medium hover:border-ink-3">
          {t("button")}
        </button>
        {result && !result.ok && <RevealError result={result} message={e(result.code)} linkLabel={t("enterCode")} />}
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2">
      <label htmlFor={reasonId} className="text-sm text-ink-2">{t("reasonLabel", { name: systemName })}</label>
      <textarea id={reasonId} name="reason" required minLength={10} maxLength={500} rows={2}
        placeholder={t("reasonPlaceholder")} className={`${inputClass} resize-y text-sm text-ink`} />
      {result && !result.ok && <RevealError result={result} message={e(result.code)} linkLabel={t("enterCode")} />}
      <div className="flex gap-2">
        <button type="submit" disabled={pending}
          className="min-h-10 rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60">
          {pending ? t("working") : t("submit")}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="min-h-10 rounded-xl px-3 text-sm text-ink-3 hover:text-ink">
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

// A refused reveal. When a fresh code is needed, a link to the code page,
// which brings the person back here afterwards.
function RevealError({ result, message, linkLabel }: {
  result: Extract<RevealResult, { ok: false }>;
  message: string;
  linkLabel: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <ErrorNote>{message}</ErrorNote>
      {result.verifyUrl && (
        <Link href={result.verifyUrl} className="self-start text-sm font-medium text-blue hover:underline">{linkLabel}</Link>
      )}
    </div>
  );
}
