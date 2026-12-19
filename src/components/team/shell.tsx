// The frame around every team page (desktop-dense on computers, as on the
// mockups; on phones and tablets the menu slides in, see frame.tsx):
//   * a menu on the left: logo with the TEAM tag, the sections, the theme
//     switcher, and the signed-in person with their role and Sign out;
//   * a top bar with the section name, the quick search (Ctrl+K), the
//     alerts bell and, for admins, "Add client".
// It only draws; src/app/(team)/layout.tsx checks who may see it and
// fetches what it shows.
import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Theme } from "@/lib/theme";
import { initials } from "@/lib/client/format";
import { Logo } from "@/components/logo";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { TeamNav } from "./nav";
import { TeamFrame } from "./frame";
import { PlusIcon } from "./icons";
import { AlertBell } from "@/components/alerts/bell";
import { QuickSearch } from "@/components/search/quick-search";

type Props = {
  name: string;   // the team member's name (or email when no name is set)
  role: "superadmin" | "admin" | "manager" | null;
  theme: Theme;
  show: { audit: boolean; viewAs: boolean; addClient: boolean; templates?: boolean; ai: boolean; affiliates?: boolean; retention?: boolean };
  heldSessions: number;
  unreadAlerts: number;   // the number on the alerts bell
  unreadMessages?: number; // the number on "Messages" in the menu
  children: ReactNode;
};

export async function TeamShell({ name, role, theme, show, heldSessions, unreadAlerts, unreadMessages, children }: Props) {
  const t = await getTranslations("team.shell");
  const lang = await getTranslations("translation.menu");
  // The menu and the top bar are drawn here on the server; TeamFrame
  // (frame.tsx) places them for the screen size: a fixed left column on
  // computers, a slide-in menu behind a menu button on phones and tablets.
  const menu = (
    <>
      <Link href="/team" className="flex items-center justify-between gap-3 px-2 pr-12 lg:pr-2" aria-label={t("homeLink")}>
        <Logo />
        <span className="rounded-md border border-blue/40 px-1.5 py-0.5 font-mono text-[10px] tracking-[0.2em] text-ice">
          {t("tag")}
        </span>
      </Link>
      <TeamNav show={show} heldSessions={heldSessions} unreadMessages={unreadMessages} />

      <div className="mt-auto flex flex-col gap-3">
        {/* On smaller screens the top bar has no room for these two links,
            so they move into the menu. */}
        <div className="flex flex-col gap-0.5 xl:hidden">
          <Link href="/account/notifications" className="rounded-xl px-3 py-2 text-sm text-ink-2 hover:bg-surface hover:text-ink">{t("alerts")}</Link>
          <Link href="/account/language" className="rounded-xl px-3 py-2 text-sm text-ink-2 hover:bg-surface hover:text-ink">{lang("language")}</Link>
        </div>
        <ThemeSwitcher initial={theme} />
        {/* Who is signed in. Team accounts always have two-factor on. */}
        <div className="flex items-center gap-3 rounded-2xl border border-hair bg-surface p-3">
          <span aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-full bg-blue font-display text-xs font-semibold text-white">
            {initials(name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{name}</span>
            <span className="block truncate text-xs text-ink-3">
              {t("roleLine", { role: role ?? "manager" })}
            </span>
          </span>
        </div>
        <div className="px-1">
          <SignOutButton subtle />
        </div>
      </div>
    </>
  );

  const topBar = (
    <>
      {/* Phones and tablets: the logo sits in the top bar, since the menu is hidden. */}
      <Link href="/team" className="shrink-0 lg:hidden" aria-label={t("homeLink")}>
        <Logo />
      </Link>
      <p className="hidden truncate text-sm text-ink-3 lg:block">{t("portal")}</p>
      {/* Ctrl+K quick search: pages, companies and quotes. On phones it
          shrinks to a magnifying-glass button. */}
      <div className="ml-auto lg:ml-0">
        <QuickSearch show={show} />
      </div>
      <div className="flex items-center gap-2 sm:gap-3 lg:ml-auto">
        <Link href="/account/notifications" className="hidden text-sm text-ink-2 hover:text-ink xl:inline">{t("alerts")}</Link>
        <Link href="/account/language" className="hidden text-sm text-ink-2 hover:text-ink xl:inline">{lang("language")}</Link>
        <AlertBell href="/team/alerts" unread={unreadAlerts} />
        {show.addClient && (
          <Link href="/team/clients#new-client" aria-label={t("addClient")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue px-2.5 py-2 text-sm font-medium text-white hover:opacity-90 sm:px-3.5">
            <PlusIcon />
            <span className="hidden sm:inline">{t("addClient")}</span>
          </Link>
        )}
      </div>
    </>
  );

  return (
    <TeamFrame menu={menu} topBar={topBar} openLabel={t("openMenu")} closeLabel={t("closeMenu")}>
      {children}
    </TeamFrame>
  );
}
