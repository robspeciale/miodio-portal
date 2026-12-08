// Sign-in screen (preview). The buttons are shown but not wired up yet;
// real Google and email sign-in arrive with the permission core.
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { Logo } from "@/components/logo";
import { ThemeSwitcher } from "@/components/theme-switcher";

export default async function SignInPage() {
  const t = await getTranslations("signIn");
  // The saved theme choice, so the switcher shows the right button from the start.
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-8 px-6 py-12">
      <header className="flex items-center justify-between">
        <Logo />
        <ThemeSwitcher initial={theme} />
      </header>

      <section className="rounded-2xl border border-hair bg-surface p-8">
        <p className="font-mono text-xs uppercase tracking-widest text-ink-3">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("subtitle")}</p>

        {/* Google sign-in (disabled in the preview) */}
        <button type="button" disabled className="mt-8 w-full rounded-xl border border-hair bg-surface-2 px-4 py-3 font-medium disabled:opacity-60">
          {t("google")}
        </button>

        <div className="my-6 flex items-center gap-3 text-xs text-ink-3">
          <span className="h-px flex-1 bg-hair" />
          {t("or")}
          <span className="h-px flex-1 bg-hair" />
        </div>

        {/* Email sign-in link (disabled in the preview) */}
        <form className="flex flex-col gap-3">
          <label htmlFor="email" className="text-sm text-ink-2">{t("email")}</label>
          <input id="email" type="email" autoComplete="email" placeholder={t("emailPlaceholder")} disabled
            className="rounded-xl border border-hair bg-surface-2 px-4 py-3 placeholder:text-ink-3 disabled:opacity-60" />
          <button type="submit" disabled className="rounded-xl bg-blue px-4 py-3 font-medium text-white disabled:opacity-60">
            {t("magicLink")}
          </button>
          <button type="button" disabled className="text-sm text-ink-2 disabled:opacity-60">{t("password")}</button>
        </form>

        <p className="mt-6 rounded-lg border border-amber/40 px-3 py-2 text-xs text-amber">{t("preview")}</p>
      </section>

      <p className="text-center text-sm text-ink-3">{t("help")}</p>
    </main>
  );
}
