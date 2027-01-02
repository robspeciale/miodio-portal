"use client";
// The screen people see before our AI may answer them (answer A6 of the legal
// review). Nothing they type goes to the AI until they click "Start chat".
// After "Not now" they can still write: `children` is what they get instead
// (the message box for our team, or a plain form), with `declined` above it.
import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { agreeToAiNotice } from "@/lib/ai-notice/actions";
import { NOTICE, noticeVersion, PRIVACY_URL } from "@/lib/ai-notice/text";
import { ErrorNote } from "@/components/auth/form-bits";

const LANGUAGES: { code: Locale; name: string }[] = [{ code: "en", name: "English" }, { code: "es", name: "Español" }];

export function AiNotice({ locale, declined, children }: { locale: Locale; declined: string; children: ReactNode }) {
  const t = useTranslations("assistant.notice");
  const [language, setLanguage] = useState<Locale>(locale);
  const [notNow, setNotNow] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, startSaving] = useTransition();
  const n = NOTICE[language];

  if (notNow) {
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="text-sm text-ink-2">
          {declined}{" "}
          <button type="button" onClick={() => setNotNow(false)} className="text-ice underline underline-offset-2 hover:text-ink">{t("reopen")}</button>
        </p>
        {children}
      </div>
    );
  }

  return (
    <section aria-label={n.label} lang={language} data-testid="ai-notice" className="flex flex-col gap-4 rounded-2xl border border-hair bg-surface p-5">
      <div role="group" aria-label={t("language")} className="flex gap-4 text-sm">
        {LANGUAGES.map((l) => (
          <button key={l.code} type="button" lang={l.code} aria-pressed={language === l.code} onClick={() => setLanguage(l.code)}
            className={language === l.code ? "font-medium text-ink underline underline-offset-4" : "text-ink-3 hover:text-ink"}>{l.name}</button>
        ))}
      </div>
      <p className="max-w-prose text-ink-2">
        {n.body}
        <a href={PRIVACY_URL} target="_blank" rel="noopener" className="text-ice underline underline-offset-2 hover:text-ink">{n.privacy}</a>
        {n.end}
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={saving}
          onClick={() => startSaving(async () => setFailed(!(await agreeToAiNotice(noticeVersion(language)))))}
          className="min-h-11 rounded-xl bg-blue px-5 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60">{n.start}</button>
        <button type="button" disabled={saving} onClick={() => setNotNow(true)}
          className="min-h-11 rounded-xl border border-hair px-5 font-medium text-ink-2 hover:text-ink disabled:opacity-60">{n.no}</button>
      </div>
      <p className="max-w-prose text-sm text-ink-3">{n.agree}</p>
      {failed && <ErrorNote>{t("failed")}</ErrorNote>}
    </section>
  );
}

// The short label that stays visible wherever the AI is on.
export function AiSavedLabel({ locale }: { locale: Locale }) {
  return <p className="text-sm text-ink-3" data-testid="ai-label">{NOTICE[locale].label}</p>;
}
