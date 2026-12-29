"use client";
// The menu behind the round picture at the top right: who is signed in, the
// pages about yourself and the portal's settings, the language and the theme,
// View as client (for those who may) and Log out.
//
// It closes when you press Escape, click anywhere else, move on with the Tab
// key, or open one of its pages.
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { signOut } from "@/lib/auth/actions";
import { themeFromCookies } from "@/lib/theme";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { Avatar } from "@/components/people/avatar";
import { LogOutIcon, MoonIcon } from "./icons";
import { useNavEntries, type NavShow } from "./nav";

type Props = {
  name: string;
  role: "superadmin" | "admin" | "manager" | null;
  photo: string | null;
  show: NavShow;   // which pages this person gets
};

// The look of one line in the menu. Taller on phones, so it is easy to tap.
const row = "flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm lg:h-10 [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-ink-2";

// One block of lines, with a thin line above it.
const Section = ({ children }: { children: ReactNode }) => <div className="border-t border-hair p-1.5">{children}</div>;

export function UserMenu({ name, role, photo, show }: Props) {
  const t = useTranslations("team.shell");
  const themeWords = useTranslations("theme");
  const languages = useTranslations("translation.languageNames");
  const locale = useLocale();
  const entries = useNavEntries(show);
  const pathname = usePathname();

  // Which page the menu was opened on, or null while it is closed. It shows
  // only while that page is still open, so going to another page closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // While it is open: a press anywhere outside closes it, and so does Escape
  // (which also puts the keyboard back on the round picture).
  useEffect(() => {
    if (!open) return;
    const onPress = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpenOn(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpenOn(null); button.current?.focus(); } };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // With the "System" theme, the portal follows the device when it switches
  // between dark and light. The theme buttons below do that only while the
  // menu is open, so this keeps listening while it is closed.
  useEffect(() => {
    const light = matchMedia("(prefers-color-scheme: light)");
    const onChange = () => {
      if (themeFromCookies(document.cookie) !== "system") return;
      document.documentElement.setAttribute("data-theme", light.matches ? "light" : "dark");
    };
    light.addEventListener("change", onChange);
    return () => light.removeEventListener("change", onChange);
  }, []);

  // One line that opens a page. Left out when this person does not get the page.
  const page = (key: (typeof entries)[number]["key"], value?: string) => {
    const entry = entries.find((e) => e.key === key);
    if (!entry) return null;
    const here = pathname === entry.href;
    return (
      <Link href={entry.href} onClick={() => setOpenOn(null)} aria-current={here ? "page" : undefined}
        className={`${row} hover:bg-surface-2 ${here ? "bg-surface-2" : ""}`}>
        <entry.Icon />
        <span className="flex-1">{entry.label}</span>
        {value && <span className="text-ink-3">{value}</span>}
      </Link>
    );
  };

  return (
    <div ref={box} className="relative shrink-0"
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpenOn(null); }}>
      <button ref={button} type="button" onClick={() => setOpenOn(open ? null : pathname)}
        aria-label={t("yourMenu")} aria-expanded={open} aria-controls="user-menu"
        className={`grid place-items-center rounded-full ring-blue ring-offset-2 ring-offset-bg ${open ? "ring-2" : "hover:ring-2 hover:ring-hair"}`}>
        <Avatar name={name} photo={photo} />
      </button>

      {open && (
        // Never taller than the window: on a short screen the menu scrolls.
        <div id="user-menu" role="group" aria-label={t("yourMenu")}
          className="absolute top-full right-0 z-50 mt-2.5 max-h-[calc(100dvh-4.5rem)] w-[324px] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl border border-hair bg-bg shadow-2xl [scrollbar-width:none]">
          <div className="flex items-center gap-3 px-4 py-3.5">
            <Avatar name={name} photo={photo} className="size-10 text-sm" />
            <div className="min-w-0">
              <p className="truncate font-medium">{name}</p>
              {/* Team accounts always have two-factor on. */}
              <p className="truncate text-xs text-ink-3">{t("roleLine", { role: role ?? "manager" })}</p>
            </div>
          </div>
          <Section>
            {page("profile")}
            {page("settings")}
            {page("teamSettings")}
            {page("alertSettings")}
          </Section>
          <Section>
            {page("language", languages(locale))}
            <div className={row}>
              <MoonIcon />
              <span className="flex-1">{themeWords("label")}</span>
              {/* The menu is only ever drawn in the browser, so the saved
                  choice can be read straight from the cookie. */}
              <ThemeSwitcher initial={themeFromCookies(document.cookie)} />
            </div>
          </Section>
          <Section>
            {page("viewAs")}
            <form action={signOut}>
              <button type="submit" className={`${row} hover:bg-surface-2`}>
                <LogOutIcon />
                <span className="flex-1">{t("logOut")}</span>
              </button>
            </form>
          </Section>
        </div>
      )}
    </div>
  );
}
