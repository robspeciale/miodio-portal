// The frame around every team page (desktop-dense, as on the mockups):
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
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 flex h-dvh w-64 shrink-0 flex-col gap-6 border-r border-hair px-4 py-5">
        <Link href="/team" className="flex items-center justify-between px-2" aria-label={t("homeLink")}>
          <Logo />
          <span className="rounded-md border border-blue/40 px-1.5 py-0.5 font-mono text-[10px] tracking-[0.2em] text-ice">
            {t("tag")}
          </span>
        </Link>
        <TeamNav show={show} heldSessions={heldSessions} unreadMessages={unreadMessages} />

        <div className="mt-auto flex flex-col gap-3">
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
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-hair bg-bg/85 px-8 backdrop-blur-md">
          <p className="text-sm text-ink-3">{t("portal")}</p>
          {/* Ctrl+K quick search: pages, companies and quotes. */}
          <QuickSearch show={show} />
          <div className="ml-auto flex items-center gap-3">
            <Link href="/account/notifications" className="text-sm text-ink-2 hover:text-ink">{t("alerts")}</Link>
            <Link href="/account/language" className="text-sm text-ink-2 hover:text-ink">{lang("language")}</Link>
            <AlertBell href="/team/alerts" unread={unreadAlerts} />
            {show.addClient && (
              <Link href="/team/clients#new-client"
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue px-3.5 py-2 text-sm font-medium text-white hover:opacity-90">
                <PlusIcon />
                {t("addClient")}
              </Link>
            )}
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1600px] flex-1 px-8 pt-7 pb-12">{children}</main>
      </div>
    </div>
  );
}
