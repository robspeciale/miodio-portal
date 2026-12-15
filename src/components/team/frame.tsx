"use client";
// The team portal's layout on every screen size. It runs in the browser only
// to open and close the menu on phones and tablets.
//   * Computers (lg, 1024px and wider): the menu stays on the left, as before.
//   * Phones and tablets: the menu is hidden and slides in from the left when
//     the menu button (three lines, top left) is tapped. Tapping outside it,
//     pressing Escape or opening a page closes it again.
// What goes in the menu, the top bar and the page is drawn on the server
// (src/components/team/shell.tsx) and handed in here as ready-made pieces.
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";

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

type Props = {
  menu: ReactNode;       // the left menu (logo, sections, theme, person)
  topBar: ReactNode;     // the top bar's contents, after the menu button
  openLabel: string;     // words for screen readers: "Open menu"
  closeLabel: string;    // and "Close menu"
  children: ReactNode;   // the page itself
};

export function TeamFrame({ menu, topBar, openLabel, closeLabel, children }: Props) {
  // The page the slide-in menu was opened on (phones and tablets only), or
  // null while it is closed. The menu shows only while that page is still
  // open, so opening another page closes it by itself.
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);
  const wide = useWide();

  // While the menu is open: Escape closes it, and the page behind it does
  // not scroll (a class, not an inline style, because of the CSP rule).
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

  return (
    <div className="flex min-h-dvh">
      {/* The dark see-through layer behind the open menu; tapping it closes the menu. */}
      {open && (
        <button type="button" aria-label={closeLabel} onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-bg/70 backdrop-blur-sm lg:hidden" />
      )}

      {/* The menu. Phones/tablets: a panel fixed to the left edge, pushed
          off-screen until opened. Computers: a normal column that stays put. */}
      {/* While closed on a phone or tablet the menu is off-screen, so it is
          also "inert": the Tab key and screen readers skip it. Tapping a link
          in it forgets the open state, so going Back does not reopen it. */}
      <aside id="team-menu" data-open={open || undefined} inert={!open && !wide}
        onClick={(e) => { if ((e.target as Element).closest("a")) setOpenOn(null); }}
        className={`fixed inset-y-0 left-0 z-50 flex h-dvh w-72 max-w-[85vw] shrink-0 flex-col gap-6 overflow-y-auto border-r border-hair bg-bg px-4 py-5 transition-transform duration-200 lg:sticky lg:top-0 lg:z-auto lg:w-64 lg:translate-x-0 lg:bg-transparent lg:transition-none ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}>
        {/* Close button inside the menu (phones and tablets only). */}
        <button type="button" onClick={() => setOpen(false)} aria-label={closeLabel}
          className="absolute top-4 right-3 grid size-9 place-items-center rounded-xl text-ink-2 hover:bg-surface hover:text-ink lg:hidden">
          <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="m5 5 10 10M15 5 5 15" />
          </svg>
        </button>
        {menu}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-hair bg-bg/85 px-3 backdrop-blur-md sm:gap-3 sm:px-6 lg:px-8">
          {/* The menu button (three lines), phones and tablets only. */}
          <button type="button" onClick={() => setOpen(true)} aria-label={openLabel}
            aria-expanded={open} aria-controls="team-menu"
            className="grid size-9 shrink-0 place-items-center rounded-xl border border-hair bg-surface text-ink-2 hover:text-ink lg:hidden">
            <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
            </svg>
          </button>
          {topBar}
        </header>
        <main className="mx-auto w-full max-w-[1600px] min-w-0 flex-1 px-4 pt-5 pb-12 sm:px-6 sm:pt-7 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
