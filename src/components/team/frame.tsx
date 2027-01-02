"use client";
// The team portal's layout on every screen size: the side menu on the left,
// the top bar, and the page. It runs in the browser to open, close and fold
// the menu.
//
//   * Computers (lg, 1024px and wider). The pin next to the logo decides:
//       "pinned"  the menu stays open and the page sits beside it;
//       "rail"    not pinned: only a narrow strip of icons is left;
//       "peek"    not pinned, but the mouse (or the Tab key) is on the strip:
//                 the menu opens OVER the page and folds away again after.
//     The choice is remembered (src/lib/team/menu-pin.ts).
//   * Phones and tablets: the menu is hidden and slides in from the left when
//     the menu button (three lines, top left) is tapped. Tapping outside it,
//     pressing Escape or opening a page closes it again. There is no pin.
//
// What goes in the menu, the top bar and the page is drawn on the server
// (src/components/team/shell.tsx) and handed in here as ready-made pieces.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { onPinnedChange, pinnedFromCookies, savePinned } from "@/lib/team/menu-pin";
import { LegalLinks } from "@/components/legal/legal-links";
import { PinIcon } from "./icons";

// true on computers (1024px and wider), where the menu is a normal column.
// Read from the browser; the server assumes a computer, so nothing is hidden
// from it before the page loads.
const WIDE = "(min-width: 1024px)";
function useWide() {
  return useSyncExternalStore(
    (onChange) => { const q = window.matchMedia(WIDE); q.addEventListener("change", onChange); return () => q.removeEventListener("change", onChange); },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}

// How long the mouse must rest on the strip before it opens, and how long
// after leaving it folds away, in thousandths of a second. The short waits
// stop it flapping when the mouse only passes by.
const OPEN_AFTER = 90;
const CLOSE_AFTER = 220;

type Props = {
  brand: ReactNode;      // the logo at the top of the menu
  menu: ReactNode;       // the list of pages
  topBar: ReactNode;     // the top bar's contents, after the menu button
  pinned: boolean;       // the remembered choice, read from the cookie on the server
  children: ReactNode;   // the page itself
};

export function TeamFrame({ brand, menu, topBar, pinned: savedPinned, children }: Props) {
  const t = useTranslations("team.shell");
  // The page the slide-in menu was opened on (phones and tablets only), or
  // null while it is closed. The menu shows only while that page is still
  // open, so opening another page closes it by itself.
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);
  const wide = useWide();

  // Is the menu pinned? In the browser the cookie answers; while the server
  // draws the page, the value it read from that same cookie does.
  const pinned = useSyncExternalStore(onPinnedChange, () => pinnedFromCookies(document.cookie), () => savedPinned);
  // Is the folded menu open for a moment, because the mouse or the Tab key is on it?
  const [peeking, setPeeking] = useState(false);
  const state = pinned ? "pinned" : peeking ? "peek" : "rail";

  // Opens or folds the menu after a short wait. A new call replaces the last one.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const peek = (value: boolean, wait: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPeeking(value), wait);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // The pin: keeps the menu open, or folds it away at once.
  const togglePin = () => {
    clearTimeout(timer.current);
    setPeeking(false);
    savePinned(!pinned);
  };

  // Escape folds the menu away again when it was only open for a moment.
  useEffect(() => {
    if (!peeking) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPeeking(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peeking]);

  // While the slide-in menu is open: Escape closes it, and the page behind it
  // does not scroll (a class, not an inline style, because of the CSP rule).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenOn(null); };
    window.addEventListener("keydown", onKey);
    document.documentElement.classList.add("overflow-hidden", "lg:overflow-auto");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.documentElement.classList.remove("overflow-hidden", "lg:overflow-auto");
    };
  }, [open]);

  const pinLabel = pinned ? t("collapseMenu") : t("pinMenu");

  return (
    <div className="flex min-h-dvh">
      {/* The dark see-through layer behind the open menu; tapping it closes the menu. */}
      {open && (
        <button type="button" aria-label={t("closeMenu")} onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-bg/70 backdrop-blur-sm lg:hidden" />
      )}

      {/* The room the menu takes. Phones/tablets: a panel fixed to the left
          edge, pushed off-screen until opened. Computers: a column that stays
          put, 248px wide when pinned and 68px when folded. "group/menu" lets
          everything inside look at data-state. */}
      {/* While closed on a phone or tablet the menu is off-screen, so it is
          also "inert": the Tab key and screen readers skip it. Tapping a link
          in it forgets the open state, so going Back does not reopen it. */}
      <aside id="team-menu" data-open={open || undefined} data-state={state} inert={!open && !wide}
        onClick={(e) => { if ((e.target as Element).closest("a")) setOpenOn(null); }}
        onMouseEnter={() => peek(true, OPEN_AFTER)}
        onMouseLeave={() => peek(false, CLOSE_AFTER)}
        // Only the keyboard opens it this way; a mouse click also moves the focus.
        onFocus={(e) => { if (e.target.matches(":focus-visible")) peek(true, 0); }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) peek(false, 0); }}
        className={`group/menu fixed inset-y-0 left-0 z-50 h-dvh w-72 max-w-[85vw] shrink-0 transition-transform duration-200 motion-reduce:transition-none lg:sticky lg:top-0 lg:z-40 lg:w-[248px] lg:translate-x-0 lg:transition-[width] lg:data-[state=peek]:w-[68px] lg:data-[state=rail]:w-[68px] ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}>
        {/* The menu itself. While peeking it is wider than its room, so it
            lies over the page. "overflow-clip" cuts off what does not fit. */}
        <div className="flex h-full flex-col overflow-clip border-r border-hair bg-bg transition-[width] duration-200 motion-reduce:transition-none lg:absolute lg:inset-y-0 lg:left-0 lg:w-[248px] lg:group-data-[state=peek]/menu:shadow-2xl lg:group-data-[state=rail]/menu:w-[68px]">
          <div className="relative flex h-14 shrink-0 items-center gap-2 pr-3">
            {brand}
            {/* The pin (computers only). */}
            <button type="button" onClick={togglePin} aria-label={pinLabel} title={pinLabel} aria-pressed={pinned}
              className={`ml-auto hidden size-[34px] shrink-0 place-items-center rounded-[10px] transition-opacity duration-150 hover:bg-surface-2 hover:text-ink motion-reduce:transition-none lg:grid lg:group-data-[state=rail]/menu:opacity-0 ${
                pinned ? "text-ice" : "text-ink-3"}`}>
              <PinIcon filled={pinned} />
            </button>
            {/* Close button inside the menu (phones and tablets only). */}
            <button type="button" onClick={() => setOpen(false)} aria-label={t("closeMenu")}
              className="ml-auto grid size-9 place-items-center rounded-xl text-ink-2 hover:bg-surface hover:text-ink lg:hidden">
              <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="m5 5 10 10M15 5 5 15" />
              </svg>
            </button>
          </div>
          {menu}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b border-hair bg-bg/85 px-3 backdrop-blur-md sm:gap-3 sm:px-6 lg:px-8">
          {/* The menu button (three lines), phones and tablets only. */}
          <button type="button" onClick={() => setOpen(true)} aria-label={t("openMenu")}
            aria-expanded={open} aria-controls="team-menu"
            className="grid size-9 shrink-0 place-items-center rounded-full border border-hair bg-surface text-ink-2 hover:text-ink lg:hidden">
            <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
            </svg>
          </button>
          {topBar}
        </header>
        <main className="mx-auto w-full max-w-[1600px] min-w-0 flex-1 px-4 pt-5 pb-8 sm:px-6 sm:pt-7 lg:px-8">{children}</main>
        <footer className="pb-8"><LegalLinks /></footer>
      </div>
    </div>
  );
}
