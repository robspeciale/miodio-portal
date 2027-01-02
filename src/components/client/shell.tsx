// The frame around every client page:
//   * computers: a menu on the left (logo, company, sections);
//   * phones: a tab bar along the bottom (see nav.tsx);
//   * always: a top bar with the company name, the theme switcher, the
//     alerts bell and the account menu (Profile, Security, Language, Sign out).
// It only draws; src/app/(client)/layout.tsx checks who may see it and
// fetches the numbers.
import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Theme } from "@/lib/theme";
import { initials } from "@/lib/client/format";
import { Avatar } from "@/components/people/avatar";
import { Logo } from "@/components/logo";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { LegalLinks } from "@/components/legal/legal-links";
import { AlertBell } from "@/components/alerts/bell";
import { ClientNav } from "./nav";

type Props = {
  orgName: string | null; // null: not linked to a company yet
  email: string;
  name: string | null;  // null: they have not given one yet
  photo: string | null; // null: no photo, so initials are shown
  theme: Theme; // the saved theme choice, so the switcher starts on the right button
  badges: { approvals: number; messages: number };
  // Unread alerts for the bell, or null to hide it (alerts are personal, so
  // there is no bell while a superadmin views the portal as a client).
  unreadAlerts: number | null;
  children: ReactNode;
};

export async function ClientShell({ orgName, email, name, photo, theme, badges, unreadAlerts, children }: Props) {
  const t = await getTranslations("client.shell");
  const company = orgName ?? t("noOrg");

  return (
    <div className="min-h-dvh lg:flex">
      {/* Left menu, computers only. It stays put while the page scrolls. */}
      <aside className="sticky top-0 hidden h-dvh w-72 shrink-0 flex-col gap-6 border-r border-hair px-5 py-6 lg:flex">
        <Link href="/home" className="px-2" aria-label={t("homeLink")}>
          <Logo />
        </Link>
        <div className="flex items-center gap-3 rounded-2xl border border-hair bg-surface p-3">
          <span aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue font-display text-sm font-semibold text-white">
            {initials(company)}
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{company}</span>
            <span className="block text-xs text-ink-3">{t("clientLabel")}</span>
          </span>
        </div>
        <ClientNav variant="side" badges={badges} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar. On phones the logo sits here, since there is no left menu. */}
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-hair bg-bg/85 px-4 backdrop-blur-md sm:px-6 lg:px-10">
          <Link href="/home" className="shrink-0 lg:hidden" aria-label={t("homeLink")}>
            <Logo />
          </Link>
          <span aria-hidden="true" className="h-5 w-px bg-hair lg:hidden" />
          <p className="min-w-0 truncate text-sm text-ink-2 lg:text-[15px]">{company}</p>

          <div className="ml-auto flex items-center gap-3">
            <div className="hidden sm:block">
              <ThemeSwitcher initial={theme} />
            </div>
            {unreadAlerts !== null && <AlertBell href="/alerts" unread={unreadAlerts} />}
            <AccountMenu email={email} name={name} photo={photo} theme={theme} />
          </div>
        </header>

        {/* The footer leaves room at the bottom on phones, so the tab bar never covers it. */}
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 pt-6 pb-8 sm:px-6 lg:px-10 lg:pt-8">
          {children}
        </main>
        <footer className="pb-28 lg:pb-8"><LegalLinks /></footer>
      </div>

      <ClientNav variant="tabs" badges={badges} />
    </div>
  );
}

// The round button with the person's photo or initials. It opens a small panel
// with their name and email, Profile, Security, Language, the theme switcher
// (phones) and Sign out.
// Built on <details>, so it opens and closes without any JavaScript.
async function AccountMenu({ email, name, photo, theme }: Pick<Props, "email" | "name" | "photo" | "theme">) {
  const t = await getTranslations("client.shell");
  const lang = await getTranslations("translation.menu");
  return (
    <details className="group relative">
      <summary
        aria-label={t("accountMenu")}
        className="flex cursor-pointer list-none items-center rounded-full border border-hair bg-surface p-1 hover:border-ink-3 [&::-webkit-details-marker]:hidden">
        <Avatar name={name ?? email.split("@")[0]} photo={photo} className="size-8 text-xs" />
      </summary>
      <div className="absolute right-0 z-40 mt-2 flex w-72 flex-col gap-1 rounded-2xl border border-hair bg-bg p-2 shadow-2xl">
        <div className="px-3 pt-2 pb-3 text-sm">
          {name && <p className="truncate font-medium">{name}</p>}
          <p className="truncate text-ink-3">{email}</p>
        </div>
        <Link href="/account/profile" className="rounded-xl px-3 py-2 text-sm hover:bg-surface-2">
          {t("profile")}
        </Link>
        <Link href="/account/security" className="rounded-xl px-3 py-2 text-sm hover:bg-surface-2">
          {t("security")}
        </Link>
        <Link href="/account/language" className="rounded-xl px-3 py-2 text-sm hover:bg-surface-2">
          {lang("language")}
        </Link>
        <div className="px-3 py-2 sm:hidden">
          <ThemeSwitcher initial={theme} />
        </div>
        <div className="border-t border-hair px-3 pt-3 pb-2">
          <SignOutButton subtle />
        </div>
      </div>
    </details>
  );
}
