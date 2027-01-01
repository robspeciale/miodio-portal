// The browser side of notifications: asking for more, sending changes, and
// telling the other parts of the open page about them, so the bell and the
// Notifications page always agree.
import { writeFilters, type AlertPage, type Change, type Filters } from "./list";

// Sent on the window after every change that was saved.
const EVENT = "portal:alerts-changed";
export type Changed = Change & { unread: number | null };

export function onAlertsChanged(listen: (changed: Changed) => void): () => void {
  const handler = (e: Event) => listen((e as CustomEvent<Changed>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

// One part of a list. Throws when it could not be loaded.
export async function fetchAlerts(filters: Filters, limit: number, after: string | null, signal?: AbortSignal) {
  const params = writeFilters(filters);
  params.set("limit", String(limit));
  if (after) params.set("after", after);
  const res = await fetch(`/api/alerts?${params}`, { cache: "no-store", signal });
  if (!res.ok) throw new Error(`notifications ${res.status}`);
  return (await res.json()) as AlertPage & { unread: number };
}

// The number for the bell, or null when it could not be read just now.
export async function fetchUnread(): Promise<number | null> {
  try {
    const res = await fetch("/api/alerts/unread", { cache: "no-store" });
    return res.ok ? ((await res.json()) as { unread: number }).unread : null;
  } catch {
    return null; // offline, for example: the bell keeps its last number
  }
}

// Saves a change and tells the page. Returns false when it was not saved.
// "keepalive" lets it finish even while the browser moves to another page.
export async function saveChange(change: Change): Promise<boolean> {
  try {
    const res = await fetch("/api/alerts", {
      method: "POST", keepalive: true, headers: { "content-type": "application/json" },
      body: JSON.stringify(change.ids ? change : { action: change.action, all: true }),
    });
    if (!res.ok) return false;
    const { unread } = (await res.json()) as { unread: number | null };
    window.dispatchEvent(new CustomEvent<Changed>(EVENT, { detail: { ...change, unread } }));
    return true;
  } catch {
    return false;
  }
}
