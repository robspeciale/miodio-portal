"use client";
// The preparation page, as a pop-up over the purchase (Rob, 2027-01-02): it
// dims everything behind it and fills the screen on phones. The box at the end
// unlocks once they have scrolled there and answered the questions. Closing it
// loses nothing: what they typed stays, and they just can't pay yet.
import { useEffect, useId, useRef, useState, useTransition, type Ref } from "react";
import { useTranslations } from "next-intl";
import { field, outline, primary } from "@/components/orders/ui";
import { savePrep } from "@/lib/session-orders/actions";
import { PREP_ANSWER_MAX, PREP_CONFIRM, PREP_INTRO, PREP_QUESTIONS, PREP_TITLE, prepParts, readAnswers } from "@/lib/session-orders/prep";

export function PrepDialog({ ref, code, place, minutes, done, onSaved }: {
  ref: Ref<HTMLDialogElement>; code: string; place: "remote" | "onsite"; minutes: number;
  done: boolean; // saved before: they can read it again
  onSaved: () => void;
}) {
  const t = useTranslations("session");
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [ticked, setTicked] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, run] = useTransition();

  // The end of the page came into view once.
  useEffect(() => {
    if (!end.current) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) setAtEnd(true); }, { root: scroller.current });
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [done]);

  const answered = readAnswers(answers) !== null;
  const open = atEnd && answered;
  const close = (e: { currentTarget: HTMLElement }) => e.currentTarget.closest("dialog")?.close();

  return (
    <dialog ref={ref} aria-labelledby={`${id}-title`}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-hair bg-bg p-0 text-ink shadow-2xl backdrop:bg-black/70 sm:m-auto sm:h-[min(52rem,90dvh)] sm:w-[min(44rem,calc(100vw-2rem))] sm:rounded-3xl sm:border">
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-4 border-b border-hair px-5 py-4 sm:px-7">
          <h2 id={`${id}-title`} className="font-display text-lg font-semibold tracking-tight sm:text-xl">{PREP_TITLE}</h2>
          <button type="button" onClick={close} className={`${outline} shrink-0`}>{t("prep.close")}</button>
        </div>
        <div ref={scroller} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-6 sm:px-7" data-testid="prep-scroll">
          <p className="text-ink-2">{PREP_INTRO}</p>
          {prepParts(place, minutes).map((p) => (
            <section key={p.title} className="mt-6">
              <h3 className="font-medium">{p.title}</h3>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-ink-2">{p.lines.map((l) => <li key={l}>{l}</li>)}</ul>
            </section>
          ))}
          {!done && (
            <form className="mt-8 flex flex-col gap-5 border-t border-hair pt-6" onSubmit={(e) => {
              e.preventDefault(); setNote(null);
              const box = e.currentTarget.closest("dialog");
              run(async () => {
                const r = await savePrep(code, answers, ticked).catch(() => ({ status: "failed" as const }));
                if (r.status !== "saved") return setNote(t(`errors.${r.status}`));
                onSaved();
                box?.close();
              });
            }}>
              <div>
                <h3 className="font-medium">{t("prep.questions")}</h3>
                <p className="mt-1 text-sm text-ink-3">{t("prep.questionsHint")}</p>
              </div>
              {PREP_QUESTIONS.map((q) => (
                <label key={q.id} className="flex flex-col gap-1.5">
                  <span>{q.question}{!q.required && <span className="text-ink-3"> ({t("prep.optional")})</span>}</span>
                  <textarea name={q.id} rows={2} required={q.required} maxLength={PREP_ANSWER_MAX} placeholder={q.hint} className={field}
                    value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
                </label>
              ))}
              <label className={`flex gap-3 rounded-2xl border border-hair p-4 ${open ? "" : "opacity-60"}`}>
                <input type="checkbox" required disabled={!open} checked={open && ticked} onChange={(e) => setTicked(e.target.checked)} className="mt-1 size-5 shrink-0 accent-blue" />
                <span>{PREP_CONFIRM}</span>
              </label>
              {!open && <p className="text-sm text-ink-3">{t(answered ? "prep.scroll" : "prep.answer")}</p>}
              {note && <p role="alert" className="text-sm text-red">{note}</p>}
              <div><button type="submit" disabled={busy || !open || !ticked} className={`${primary} disabled:cursor-not-allowed`}>{busy ? t("prep.saving") : t("prep.save")}</button></div>
            </form>
          )}
          <div ref={end} className="h-px" />
        </div>
      </div>
    </dialog>
  );
}
