"use client";
// Adds an authenticator app: shows a QR code (and the same key as text), then
// checks the first 6-digit code. Used by the team's required setup page and by
// the account security page (which asks for a name first, to tell several
// apps apart). Nothing is switched on until the code checks out.
import { useActionState, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { confirmEnrollment, startEnrollment, type Enrollment, type FormState } from "@/lib/auth/actions";
import { ErrorNote, primaryButton } from "./form-bits";
import { CodeInput } from "./code-input";

export function TotpSetup({ from, name = "" }: { from: "team" | "security"; name?: string }) {
  const t = useTranslations("auth.setup2fa");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [state, action, pending] = useActionState(confirmEnrollment, {} as FormState);

  // Ask the server for a new key once, when the box first appears.
  // (The ref stops React's development double-run from asking twice.)
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startEnrollment(name).then(setEnrollment);
  }, [name]);

  if (!enrollment) return <p className="text-ink-2">{t("loading")}</p>;
  if ("error" in enrollment) return <ErrorNote>{e(enrollment.error)}</ErrorNote>;

  // Show the key in groups of four, easier to copy by hand.
  const groupedKey = enrollment.secret.match(/.{1,4}/g)?.join(" ");

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-ink-2">{t("step1")}</p>
      {/* The QR code arrives as an SVG picture in a data: address (allowed by our security policy).
          A white tile keeps it scannable in dark mode. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={enrollment.qrCode} alt={t("qrAlt")} width={184} height={184}
        className="self-center rounded-xl bg-white p-3" />
      <div>
        <p className="text-sm text-ink-2">{t("manual")}</p>
        <p data-testid="totp-secret" data-secret={enrollment.secret}
          className="mt-2 select-all break-words rounded-lg border border-hair bg-surface-2 px-3 py-2 font-mono text-sm">
          {groupedKey}
        </p>
      </div>

      <form action={action} className="flex flex-col gap-3">
        <p className="text-sm text-ink-2">{t("step2")}</p>
        {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
        <input type="hidden" name="factorId" value={enrollment.factorId} />
        <input type="hidden" name="from" value={from} />
        <CodeInput label={c("codeLabel")} placeholder={c("codePlaceholder")} />
        <button type="submit" disabled={pending} className={`mt-2 ${primaryButton}`}>
          {pending ? c("working") : t("submit")}
        </button>
      </form>
    </div>
  );
}
