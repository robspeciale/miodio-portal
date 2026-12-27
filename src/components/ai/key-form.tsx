"use client";
// The key part of one card on /team/ai/providers: a line that opens the
// form, the form, and what happens after "Test & Save".
//
//   closed   just the line "Add a key" / "Replace the key"
//   form     the box for the key; a red message when the last test failed
//   testing  a small animation (src/components/ai/key-scene.tsx). The form is
//            gone meanwhile, so a key can't be sent twice.
//   saved    the same picture with a tick, then it closes by itself
//
// The key goes straight to the server action and is never kept in this
// component's state.
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import type { SaveKeyAnswer } from "@/lib/ai/actions";
import { KeyScene } from "./key-scene";
import { button, input, link } from "./form-styles";

// The animation plays at least this long (milliseconds). Many tests finish
// in half a second, and a picture that flashes by looks like a mistake.
const SHOW_AT_LEAST = 1500;
// How long the tick stays before the form closes.
const SHOW_SAVED = 3500;

type Props = {
  action: (form: FormData) => Promise<SaveKeyAnswer>;
  provider: string;
  name: string;      // "Google (Gemini)"
  hasKey: boolean;
};

export function KeyForm({ action, provider, name, hasKey }: Props) {
  const t = useTranslations("ai.providers");
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<SaveKeyAnswer | null>(null);
  const [testing, start] = useTransition();
  const saved = !testing && answer?.ok === true;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setAnswer(null);
    start(async () => {
      const wait = new Promise((done) => setTimeout(done, SHOW_AT_LEAST));
      let result: SaveKeyAnswer;
      try {
        [result] = await Promise.all([action(form), wait]);
      } catch {
        result = { ok: false, error: "generic" };   // the connection dropped, for example
      }
      // Inside "start" again, so the picture and the new card change together.
      start(() => setAnswer(result));
    });
  }

  // Close by itself once the tick has been seen.
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => { setOpen(false); setAnswer(null); }, SHOW_SAVED);
    return () => clearTimeout(timer);
  }, [saved]);

  if (testing || saved) {
    return (
      <div role="status" className="flex flex-col items-center gap-3 rounded-xl border border-hair p-4">
        <KeyScene name={name} done={saved} />
        <p className="text-center text-sm text-ink-2">
          {saved ? t(answer.replaced ? "savedReplaced" : "saved") : t("testing", { name })}
        </p>
      </div>
    );
  }

  return (
    <div>
      <button type="button" className={link} aria-expanded={open} onClick={() => { setOpen(!open); setAnswer(null); }}>
        {hasKey ? t("replace") : t("add")}
      </button>
      {open && (
        <form onSubmit={submit} className="mt-3 flex flex-col gap-2">
          <input type="hidden" name="provider" value={provider} />
          {answer && !answer.ok && (
            <p role="alert" className="rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red">
              {t(`keyErrors.${answer.error}`, { name })}
            </p>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-xs text-ink-3">{t("pasteKey")}</span>
            {/* A password field, so the key is not shown on screen or kept by the browser. */}
            <input type="password" name="key" required minLength={8} maxLength={500}
              autoComplete="off" spellCheck={false} className={input} />
          </label>
          <p className="text-xs text-ink-3">{t("testNote")}</p>
          <div><button type="submit" className={button}>{t("testAndSave")}</button></div>
        </form>
      )}
    </div>
  );
}
