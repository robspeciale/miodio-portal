"use client";
// "Use my security key": the browser shows its own prompt (touch the key,
// Face ID, a fingerprint), Supabase checks the answer, and then onDone runs.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { Method } from "@/lib/auth/two-factor";
import { ErrorNote, secondaryButton } from "./form-bits";
import { KeyIcon } from "./icons";

type RequestOverrides = Parameters<ReturnType<typeof createClient>["auth"]["mfa"]["webauthn"]["authenticate"]>[1];

export type KeyProblem = "keyFailed" | "keyCancelled" | "keyUnsupported";

// The browser says "NotAllowedError" when the person closes its prompt or
// waits too long. Supabase wraps that error, so look inside too.
export function keyProblem(error: unknown): KeyProblem {
  const e = error as { name?: string; message?: string; cause?: { name?: string }; originalError?: { name?: string } } | null;
  const names = [e?.name, e?.cause?.name, e?.originalError?.name];
  return names.includes("NotAllowedError") || names.includes("AbortError") || /cancel|abort|not allowed/i.test(e?.message ?? "")
    ? "keyCancelled" : "keyFailed";
}

// One button per key: the browser must be told which key to ask for.
export function KeyButtons({ keys, onDone }: { keys: Method[]; onDone: () => void }) {
  const t = useTranslations("auth.verify2fa");
  const c = useTranslations("auth.common");
  const e = useTranslations("auth.errors");
  const [busy, setBusy] = useState<string | null>(null); // the key being asked for
  const [problem, setProblem] = useState<KeyProblem | null>(null);

  async function ask(key: Method) {
    setProblem(null);
    if (!window.PublicKeyCredential) return setProblem("keyUnsupported");
    setBusy(key.id);
    const { error } = await createClient().auth.mfa.webauthn.authenticate(
      { factorId: key.id },
      // No hint: Supabase's helper would suggest a USB key only, while this one
      // may just as well be the device itself.
      { hints: [] } as unknown as RequestOverrides,
    );
    setBusy(null);
    if (error) return setProblem(keyProblem(error));
    onDone();
  }

  return (
    <div className="flex flex-col gap-3">
      {problem && <ErrorNote>{e(problem)}</ErrorNote>}
      {keys.map((key) => (
        <button key={key.id} type="button" onClick={() => ask(key)} disabled={busy !== null} className={secondaryButton}>
          <KeyIcon />
          <span className="min-w-0 truncate">
            {busy === key.id ? c("working") : key.name ? t("useKeyNamed", { name: key.name }) : t("useKey")}
          </span>
        </button>
      ))}
    </div>
  );
}
