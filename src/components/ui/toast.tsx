"use client";

// A small "Saved" pop-up in the bottom corner of the screen.
//
// Team and client screens used to show a blue bar at the top of the page
// after a change ("Client created."). That bar is easy to miss when the
// form you used is further down the page. This component shows the same
// words as a pop-up that floats above the page, where the eye is, and then
// slides away by itself after a few seconds (or when you press ×).
//
// How it is used: the page (a server component) still decides WHICH words
// to show, exactly as before, and passes them in as children:
//   <Toast>{t("ok.clientCreated")}</Toast>
//
// Extra details:
//   * It is drawn on the server too, so it shows even before the page's
//     scripts load. Only CSS classes are used (no style="..."), because the
//     portal's security rules (src/lib/csp.ts) block inline styles.
//   * Screen readers announce it (role="status").
//   * Once it shows, "?ok=..." is taken out of the address bar, so reloading
//     the page doesn't pop the same message again.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

// How long the pop-up stays before it leaves on its own (milliseconds).
const SHOW_FOR = 6000;

// clear: the address-bar settings this message came from, taken out once
// it shows (most pages use ?ok=...; a few use their own names).
const DEFAULT_CLEAR = ["ok", "drafted", "rejected"];

export function Toast({ children, testId, clear = DEFAULT_CLEAR }: { children: ReactNode; testId?: string; clear?: string[] }) {
  const t = useTranslations("toast");
  // true once the person closed it, or once the time ran out.
  const [gone, setGone] = useState(false);

  useEffect(() => {
    // Remove ?ok= (and the extra numbers some notices carry) from the
    // address without reloading or adding a history entry.
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of clear) {
      if (url.searchParams.has(key)) { url.searchParams.delete(key); changed = true; }
    }
    if (changed) window.history.replaceState(window.history.state, "", url);

    // Leave by itself after a few seconds.
    const timer = window.setTimeout(() => setGone(true), SHOW_FOR);
    return () => window.clearTimeout(timer);
    // Runs once, when the message first shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (gone) return null;
  return (
    <div role="status" data-testid={testId ?? "toast"}
      // Fixed to the bottom right; on phones it sits above the bottom menu.
      className="toast-in fixed inset-x-4 bottom-24 z-50 flex items-start gap-3 rounded-xl border border-blue/40 bg-bg px-4 py-3 text-sm shadow-lg shadow-black/20 sm:inset-x-auto sm:bottom-6 sm:right-6 sm:max-w-sm">
      {/* Round blue tick, so the message reads as "done" at a glance. */}
      <svg aria-hidden="true" viewBox="0 0 20 20" className="mt-0.5 size-4 shrink-0 text-blue">
        <circle cx="10" cy="10" r="9" fill="currentColor" opacity="0.18" />
        <path d="m6 10.5 2.6 2.5L14 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="min-w-0 flex-1">{children}</span>
      {/* Close button (×). */}
      <button type="button" onClick={() => setGone(true)} aria-label={t("close")}
        className="-mr-1 -mt-0.5 rounded-md px-1 text-ink-3 hover:text-ink">
        ×
      </button>
    </div>
  );
}
