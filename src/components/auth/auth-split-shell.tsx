// A two-panel frame for the sign-in and sign-up pages.
//   * Behind everything (desktop only): the website's red scene 01 fibers
//     (FiberPanel), filling the whole window, so they also flow behind the form.
//   * Left (desktop only): the brand panel. A short headline and three reasons
//     to join, over the fibers. It is dark in both themes, like the website.
//   * Right: logo, theme switcher and the form, on a liquid glass panel that is
//     only very slightly see-through (the fibers show, the form stays easy to read).
// On phones the fibers and brand panel are hidden and the form fills the screen.
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { Logo } from "@/components/logo";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { FiberPanel } from "./fiber-panel";
import { SiteCursor } from "./site-cursor";
import { AuthGlass } from "./auth-glass";

type Props = { eyebrow: string; title: string; subtitle?: string; children: ReactNode; footer?: ReactNode };

export async function AuthSplitShell({ eyebrow, title, subtitle, children, footer }: Props) {
  const t = await getTranslations("signIn");
  const b = await getTranslations("signUp.brand");
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  const points = ["one", "two", "three"] as const;

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* The website's mouse pointer (dot, lens ring and light tail), on computers with a mouse */}
      <SiteCursor />
      {/* The fibers fill the whole window behind both sides (desktop) */}
      <div aria-hidden="true" className="fixed inset-0 hidden bg-[#050b1a] lg:block">
        <FiberPanel />
      </div>

      {/* Brand panel (desktop) */}
      <aside className="relative hidden overflow-hidden text-[#f4f7fc] lg:flex lg:flex-col lg:p-12">
        {/* Darkens the top edge (behind the logo) and the bottom (behind the text).
            The mask fades each shade out toward the form, so there is no hard edge. */}
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-[#050b1a] to-transparent [mask-image:linear-gradient(to_right,black_70%,transparent)]" />
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[62%] bg-gradient-to-t from-[#050b1a] via-[#050b1a]/95 to-transparent [mask-image:linear-gradient(to_right,black_70%,transparent)]" />

        <div className="relative [&_b]:text-[#0a84ff]"><Logo /></div>

        <div className="relative mt-auto max-w-md pb-10">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#7cc4ff]">{b("eyebrow")}</p>
          <h2 className="mt-3 font-display text-4xl font-semibold leading-tight tracking-tight">{b("title")}</h2>
          <ul className="mt-8 flex flex-col gap-5">
            {points.map((p) => (
              <li key={p} className="flex gap-4">
                <span aria-hidden="true" className="mt-1 grid size-6 shrink-0 place-items-center rounded-full border border-[#0a84ff]/50 bg-[#0a84ff]/15">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#7cc4ff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                </span>
                <span>
                  <span className="block font-medium">{b(`${p}Title`)}</span>
                  <span className="mt-0.5 block text-sm text-[#a6b1c4]">{b(`${p}Body`)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-sm text-[#6b7487]">{t("help")}</p>
      </aside>

      {/* Form side: the whole right half. On desktop it sits on glass that is
          only very slightly see-through, so the fibers flow faintly behind it.
          The glass sheet is made a little bigger than this half (it reaches
          past the top, right and bottom, which are clipped off), so its
          rounded glass edge, which bends the fibers like a lens, shows only
          along the LEFT side, where the form meets the fibers. Before the
          glass is ready, or where it can't run, the CSS look (90% solid page
          colour with a light blur) stands in for it. */}
      <div className="relative flex flex-col lg:overflow-hidden">
        <div data-glass-host="" aria-hidden="true"
          className="absolute hidden lg:-bottom-16 lg:-right-16 lg:-top-16 lg:left-0 lg:block lg:rounded-[28px] lg:bg-bg/90 lg:backdrop-blur-sm">
          <AuthGlass kind="panel" />
        </div>
        <div className="relative flex flex-1 flex-col px-6 py-6 sm:px-10 lg:px-16">
          <header className="flex items-center justify-between">
            <span className="lg:invisible"><Logo /></span>
            <ThemeSwitcher initial={theme} glass />
          </header>

          <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-4">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{eyebrow}</p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
            {subtitle && <p className="mt-2 text-ink-2">{subtitle}</p>}
            <div className="mt-7">{children}</div>
            {footer && <div className="mt-6">{footer}</div>}
          </div>

          <p className="text-center text-sm text-ink-3 lg:hidden">{t("help")}</p>
        </div>
      </div>
    </main>
  );
}
