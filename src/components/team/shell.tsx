// The frame around every team page:
//   * a menu on the left with the everyday pages in four groups (nav.tsx).
//     On computers it can be pinned open or folded to a strip of icons; on
//     phones and tablets it slides in (frame.tsx does the moving);
//   * a top bar with the quick search (Ctrl+K), the alerts bell, "Add client"
//     for those who may, and the round picture that opens your own menu
//     (user-menu.tsx).
// It only draws; portal.tsx fetches what it shows.
import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Logo } from "@/components/logo";
import { TeamNav, type NavShow } from "./nav";
import { TeamFrame } from "./frame";
import { UserMenu } from "./user-menu";
import { PlusIcon } from "./icons";
import { AlertBell } from "@/components/alerts/bell";
import { QuickSearch } from "@/components/search/quick-search";

type Props = {
  name: string;   // the team member's name (or email when no name is set)
  role: "superadmin" | "admin" | "manager" | null;
  photo: string | null;    // their photo, or null for initials
  menuPinned: boolean;     // was the side menu left open or folded away?
  show: NavShow & { addClient: boolean };
  heldSessions: number;
  unreadAlerts: number;    // the number on the alerts bell
  unreadMessages?: number; // the number on "Messages" in the menu
  children: ReactNode;
};

export async function TeamShell({ name, role, photo, menuPinned, show, heldSessions, unreadAlerts, unreadMessages, children }: Props) {
  const t = await getTranslations("team.shell");

  // The logo at the top of the menu. Folded to a strip, the full logo fades
  // out and the small square one takes its place.
  const brand = (
    <Link href="/team" aria-label={t("homeLink")} className="flex h-full items-center gap-2.5 pl-[18px]">
      <span className="flex items-center gap-2.5 transition-opacity duration-150 motion-reduce:transition-none lg:group-data-[state=rail]/menu:opacity-0">
        <Logo />
        <span className="rounded-md border border-blue/40 px-1.5 py-0.5 font-mono text-[10px] tracking-[0.2em] text-ice">{t("tag")}</span>
      </span>
      {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> shows the kit SVG exactly as supplied */}
      <img src="/brand/icon-dark-rounded.svg" alt="" width={36} height={36}
        className="absolute top-2.5 left-4 size-9 opacity-0 transition-opacity duration-150 motion-reduce:transition-none lg:group-data-[state=rail]/menu:opacity-100" />
    </Link>
  );

  const topBar = (
    <>
      {/* Phones and tablets: the logo sits in the top bar, since the menu is
          hidden. Left out on the very narrowest phones, to make room. */}
      <Link href="/team" className="flex shrink-0 max-[359px]:hidden lg:hidden max-sm:[&_img]:w-[100px]" aria-label={t("homeLink")}>
        <Logo />
      </Link>
      {/* Ctrl+K quick search: pages, companies and quotes. On phones it
          shrinks to a magnifying-glass button. */}
      <div className="ml-auto lg:ml-0">
        <QuickSearch show={show} />
      </div>
      <div className="flex items-center gap-1.5 sm:gap-3 lg:ml-auto">
        <AlertBell href="/team/alerts" unread={unreadAlerts} />
        {show.addClient && (
          <Link href="/team/clients#new-client" aria-label={t("addClient")}
            className="inline-flex size-9 items-center justify-center gap-1.5 rounded-full bg-blue text-sm font-medium text-white hover:opacity-90 sm:w-auto sm:rounded-xl sm:px-3.5">
            <PlusIcon />
            <span className="hidden sm:inline">{t("addClient")}</span>
          </Link>
        )}
        <UserMenu name={name} role={role} photo={photo} show={show} />
      </div>
    </>
  );

  return (
    <TeamFrame brand={brand} topBar={topBar} pinned={menuPinned}
      menu={<TeamNav show={show} heldSessions={heldSessions} unreadMessages={unreadMessages} />}>
      {children}
    </TeamFrame>
  );
}
