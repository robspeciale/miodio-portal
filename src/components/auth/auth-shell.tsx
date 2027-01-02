// The frame shared by the sign-in and account pages: logo and theme switcher
// on top, one card in the middle, the help line underneath.
// Same design as the original sign-in screen, so every step looks alike.
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { Logo } from "@/components/logo";
import { LegalLinks } from "@/components/legal/legal-links";
import { ThemeSwitcher } from "@/components/theme-switcher";

type Props = {
  eyebrow: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
  wide?: boolean; // a little more room, for the account pages
};

export async function AuthShell({ eyebrow, title, subtitle, children, wide }: Props) {
  const t = await getTranslations("signIn");
  // The saved theme choice, so the switcher shows the right button from the start.
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <main className={`mx-auto flex min-h-dvh flex-col justify-center gap-8 px-6 py-12 ${wide ? "max-w-xl" : "max-w-md"}`}>
      <header className="flex items-center justify-between">
        <Logo />
        <ThemeSwitcher initial={theme} />
      </header>

      {/* The account pages hold more, so their card has slimmer edges on a phone. */}
      <section className={`rounded-2xl border border-hair bg-surface ${wide ? "p-5 sm:p-8" : "p-8"}`}>
        <p className="font-mono text-xs uppercase tracking-widest text-ice">{eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-2 text-ink-2">{subtitle}</p>}
        <div className="mt-8">{children}</div>
      </section>

      <footer className="flex flex-col gap-3">
        <p className="text-center text-sm text-ink-3">{t("help")}</p>
        <LegalLinks />
      </footer>
    </main>
  );
}
