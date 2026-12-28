// Settings > Language (/account/language): each person picks the language
// the portal is shown in. English is the default; Spanish is the first
// translation. Texts not translated yet show in English.
// The choice is saved to the person's settings and this device's cookie
// (src/lib/translation/language-actions.ts).
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { locales } from "@/i18n/locales";
import { saveLanguage } from "@/lib/translation/language-actions";
import { AuthShell } from "@/components/auth/auth-shell";
import { AccountFrame, inTeamPortal } from "@/components/account/account-frame";
import { Notice, primaryButton } from "@/components/auth/form-bits";

const ERRORS = ["invalid", "saveFailed"] as const;

export default async function LanguagePage({ searchParams }: PageProps<"/account/language">) {
  const { state } = await guardPage("/account/language");
  const t = await getTranslations("translation.settings");
  const names = await getTranslations("translation.languageNames");
  const c = await getTranslations("auth.common");
  const v = await getTranslations("viewAs");
  const current = await getLocale();
  const params = await searchParams;
  const error = ERRORS.find((e) => e === params.error);

  // Viewing as a client: these would be the superadmin's own settings.
  if (state.viewingAs) {
    return (
      <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={v("hidden")} wide>
        <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>
      </AuthShell>
    );
  }

  return (
    <AccountFrame eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <div className="flex flex-col gap-6">
        {params.saved && <Notice>{t("saved")}</Notice>}
        {error && <Notice>{t(`errors.${error}`)}</Notice>}
        <form action={saveLanguage} className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm text-ink-2">{t("label")}</legend>
            {locales.map((l) => (
              <label key={l} className="flex cursor-pointer items-center gap-3 rounded-xl border border-hair bg-surface-2 px-4 py-3">
                {/* Each language is written in its own words, so a person who
                    cannot read the current one still finds theirs. */}
                <input type="radio" name="language" value={l} defaultChecked={l === current} />
                <span lang={l}>{names(l)}</span>
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-ink-3">{t("note")}</p>
          <button type="submit" className={primaryButton}>{t("save")}</button>
        </form>
        {!(await inTeamPortal()) && <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>}
      </div>
    </AccountFrame>
  );
}
