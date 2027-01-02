"use client";

// "Change my code": where a partner or a customer picks their own referral
// code. Used on /partner, /partner/referrals and /refer.
//
// The button opens the form. While the person types, the database is asked
// (after a short pause) if the code is free, and the page says "Available"
// or "Already taken", offers a few free codes close to a taken one, and
// shows how the new links will look. Saving checks again in the database,
// so the live check is only a help, never the thing that protects a code.
// Before saving they tick two boxes: the notice about dropped codes, and that
// the code is not someone else's name or brand. The words come from the
// database (private.referral_code_notice and referral_code_promise). A code
// that looks like a name or brand waits for the team; until then the old one
// stays.
import { useActionState, useEffect, useId, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { CODE_PATTERN, type CodeCheck } from "@/lib/referrals/code";
import { CLEAN_UP } from "@/lib/referrals/terms/versions";
import { checkCodeAction, saveCodeAction, type SaveCodeResult } from "@/lib/referrals/code-actions";
import { inputClass, outlineButton, primaryButton } from "@/components/billing/parts";

type Props = {
  code: string;             // their code now
  org: string | null;       // the customer's company, or null for a partner
  // The start of each link, without the code ("https://site/?ref=").
  links: string[];
};

// How long to wait after the last key before asking the database.
const PAUSE_MS = 400;

export function CodePicker({ code, org, links }: Props) {
  const t = useTranslations("referrals.code");
  const format = useFormatter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(code);
  // The last answer, and the code it was about. An answer about another
  // code than the one in the box now is never shown.
  const [answer, setAnswer] = useState<{ code: string; check: CodeCheck | null } | null>(null);
  const [saved, save, saving] = useActionState<SaveCodeResult | null, FormData>(async (prev, form) => {
    const result = await saveCodeAction(prev, form);
    if (result.ok) setOpen(false);
    return result;
  }, null);

  const wanted = typed.trim();
  const valid = CODE_PATTERN.test(wanted);

  useEffect(() => {
    if (!open || !CODE_PATTERN.test(wanted)) return;
    let stale = false;   // true once the person typed on: this answer is too late
    const timer = setTimeout(async () => {
      const check = await checkCodeAction(wanted, org).catch(() => null);
      if (!stale) setAnswer({ code: wanted, check });
    }, PAUSE_MS);
    return () => { stale = true; clearTimeout(timer); };
    // `code` is here so the count of changes left is fresh after a save.
  }, [open, wanted, org, code]);

  const known = answer?.code === wanted ? answer : null;
  const check = known?.check ?? null;
  const state = valid ? check?.state ?? null : "invalid";
  const free = state === "available" || state === "yours" || state === "review";
  const waiting = answer?.check?.waiting;
  // Changes left do not depend on the code typed, so the last answer stays.
  const left = answer?.check?.left;
  const nextAt = answer?.check?.next_at;
  const canSave = free && !saving && left !== 0;

  return (
    <div className="mt-5 border-t border-hair pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={outlineButton} aria-expanded={open} aria-controls={id}
          onClick={() => { setTyped(code); setAnswer(null); setOpen(!open); }}>
          {t("change")}
        </button>
        {saved?.ok && !open && <p role="status" className="text-sm text-ice">{t(saved.review ? "savedReview" : "saved", { code: saved.code })}</p>}
      </div>
      {saved?.ok && !saved.review && !open && <p lang="en" className="mt-3 text-sm text-amber">{CLEAN_UP}</p>}

      <div id={id} hidden={!open}>
        {open && (
          <form action={save} className="mt-4 flex flex-col gap-3">
            <input type="hidden" name="old" value={code} />
            {org && <input type="hidden" name="org" value={org} />}
            <label className="flex flex-col gap-1 text-sm">{t("label")}
              <input name="code" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={32} required
                autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={`${id}-state`}
                className={`${inputClass} font-mono`} /></label>

            {/* The live answer, read out by screen readers when it changes. */}
            <p id={`${id}-state`} role="status" className={`min-h-5 text-sm ${free && state !== "review" ? "text-ice" : state && state !== "current" ? "text-amber" : "text-ink-2"}`}>
              {state ? t(`state.${state}`) : known ? t("checkFailed") : t("checking")}
            </p>

            {state === "taken" && check!.suggestions.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-ink-2">{t("try")}</span>
                {check!.suggestions.map((s) => (
                  <button key={s} type="button" onClick={() => setTyped(s)}
                    className="min-h-11 cursor-pointer rounded-xl border border-hair px-3 font-mono hover:border-ink-3">{s}</button>
                ))}
              </div>
            )}

            {free && (
              <div className="text-sm">
                <p className="text-ink-3">{t("preview")}</p>
                {links.map((l) => <p key={l} className="break-all font-mono">{l}<strong className="text-ice">{wanted}</strong></p>)}
              </div>
            )}

            {free && (
              <div className="flex flex-col gap-3 rounded-xl border border-amber/40 p-3 text-sm">
                {/* The saved wording, always in English. */}
                <p lang="en" className="text-amber">{check!.notice}</p>
                <input type="hidden" name="notice" value={check!.notice} />
                <label className="flex cursor-pointer items-start gap-3">
                  <input type="checkbox" name="accept" required className="mt-0.5 size-5 shrink-0 accent-blue" />
                  <span>{t("accept")}</span>
                </label>
                <input type="hidden" name="promise" value={check!.promise} />
                <label className="flex cursor-pointer items-start gap-3">
                  <input type="checkbox" name="confirm" required className="mt-0.5 size-5 shrink-0 accent-blue" />
                  <span lang="en">{check!.promise}</span>
                </label>
                <p className="border-t border-hair pt-3 text-ink-2">{t("dropping", { code })} <span lang="en">{CLEAN_UP}</span></p>
              </div>
            )}

            {waiting && <p role="note" className="text-sm text-amber">{t("waiting", { code: waiting })}</p>}
            <p className="text-xs text-ink-3">{t("help", { code })}</p>
            {left !== undefined && (
              <p className={`text-xs ${left === 0 ? "text-amber" : "text-ink-3"}`}>
                {left > 0 ? t("left", { count: left })
                  : nextAt ? t("next", { date: format.dateTime(new Date(nextAt), { month: "long", day: "numeric", year: "numeric" }) }) : null}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={!canSave} className={primaryButton}>{t("save")}</button>
              {saved && !saved.ok && !saving && <p role="alert" className="text-sm text-amber">{t(`state.${saved.error}`)}</p>}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
