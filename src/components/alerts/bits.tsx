"use client";
// Small pieces shared by the bell's dropdown and the Notifications page: the
// round icon for each kind of notification, and "tell me when the end of the
// list comes into view", which is how both load more while scrolling.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { Kind } from "@/lib/notifications/routing";

const SHAPES: Record<Kind, ReactNode> = {
  approvals: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12.2 2.4 2.4 4.6-5" /></>,
  messages: <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />,
  billing: <><rect x="3.5" y="6" width="17" height="12" rx="2" /><path d="M3.5 10h17M7 14.5h3" /></>,
  projects: <path d="M4 7a1 1 0 0 1 1-1h4.5l2 2H19a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />,
  results: <path d="M5 19V11M10 19V6M15 19v-6M20 19V9" />,
  security: <><path d="M12 3.5 5 6v5.5c0 4.3 2.9 7.5 7 9 4.1-1.5 7-4.7 7-9V6z" /><path d="m9.2 11.8 2 2 3.6-3.9" /></>,
};

export function KindIcon({ kind, unread }: { kind: Kind; unread: boolean }) {
  return (
    <span aria-hidden="true"
      className={`grid size-9 shrink-0 place-items-center rounded-full ${unread ? "bg-blue/15 text-blue" : "bg-surface-2 text-ink-3"}`}>
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.7}
        strokeLinecap="round" strokeLinejoin="round">
        {SHAPES[kind]}
      </svg>
    </span>
  );
}

// Calls onSeen each time the element comes into view (or is about to: 200
// pixels early, so the next part is usually there before the end is reached).
// "active" off: stop watching. Change "again" to look once more, for when the
// element is still in view after a part was added.
// box: the element that scrolls; left out when the whole page does.
export function useWhenSeen(onSeen: () => void, active: boolean, again: unknown, box?: RefObject<HTMLElement | null>) {
  const mark = useRef<HTMLDivElement>(null);
  const latest = useRef(onSeen);
  useEffect(() => { latest.current = onSeen; });
  useEffect(() => {
    if (!active || !mark.current) return;
    const watcher = new IntersectionObserver(
      (seen) => { if (seen.some((s) => s.isIntersecting)) latest.current(); },
      { root: box?.current ?? null, rootMargin: "200px 0px" },
    );
    watcher.observe(mark.current);
    return () => watcher.disconnect();
  }, [active, again, box]);
  return mark;
}
