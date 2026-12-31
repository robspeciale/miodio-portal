// Reading and changing the signed-in person's own notifications, for the bell
// in the top bar and the Notifications page. Uses their own sign-in, so
// row-level security returns and changes only their rows (migrations
// 20261208000900 and 20261231213000). Notifications they chose to get by
// email only (in_app = false) are left out.
import "server-only";
import { createClient } from "../supabase/server";
import { getAuth } from "../auth/session";
import { CLIENT_HOME, TEAM_HOME, homeFor } from "../auth/route-for";
import { likePattern } from "../search/pattern";
import type { Kind } from "../notifications/routing";
import { afterCursor, cursorAfter, rangeStart, type AlertPage, type AlertRow, type Change, type Cursor, type Filters } from "./list";

// The portal shows every date in this time zone (src/i18n/request.ts).
export const PORTAL_TIME_ZONE = "America/New_York";

// The number on the bell. Any error counts as 0, so the top bar never breaks.
export async function countUnreadAlerts(): Promise<number> {
  return (await readUnreadCount()) ?? 0;
}

// The same number, or null when it could not be read.
export async function readUnreadCount(): Promise<number | null> {
  const supabase = await createClient();
  const { count, error } = await supabase.from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("in_app", true).is("archived_at", null).is("read_at", null);
  return error ? null : count ?? 0;
}

// One part of the list for these filters, starting after the bookmark (or at
// the top). null when the database could not be read.
export async function listMyAlerts(f: Filters, limit: number, after: Cursor | null = null): Promise<AlertPage | null> {
  const supabase = await createClient();
  let query = supabase.from("notifications")
    .select("id, kind, title, body, link, read_at, archived_at, created_at")
    .eq("in_app", true);
  query = f.status === "archived" ? query.not("archived_at", "is", null) : query.is("archived_at", null);
  if (f.status === "unread" || f.status === "read") query = query.is("unread", f.status === "unread");
  if (f.kind !== "all") query = query.eq("kind", f.kind);
  const since = rangeStart(f.range, new Date(), PORTAL_TIME_ZONE);
  if (since) query = query.gte("created_at", since.toISOString());
  // Each typed word must be in the title or the text under it. Quotes would
  // end the value early in the filter's own language, so they are dropped.
  for (const word of f.q.replace(/["']/g, " ").split(/[\s,()]+/).filter(Boolean).slice(0, 8)) {
    const like = likePattern(word).replace(/\\/g, "\\\\");
    query = query.or(`title.ilike."${like}",body.ilike."${like}"`);
  }
  if (after) query = query.or(afterCursor(after, f.sort));
  if (f.sort === "unread") query = query.order("unread", { ascending: false });
  const oldest = f.sort === "oldest";
  // One more than asked for, to know whether there is a next part.
  const { data, error } = await query.order("created_at", { ascending: oldest }).order("id", { ascending: oldest }).limit(limit + 1);
  if (error) return null;

  const items: AlertRow[] = (data ?? []).slice(0, limit).map((r) => ({
    id: r.id as string,
    kind: r.kind as Kind,
    title: r.title as string,
    body: (r.body as string | null) ?? null,
    link: (r.link as string | null) ?? null,
    readAt: (r.read_at as string | null) ?? null,
    archivedAt: (r.archived_at as string | null) ?? null,
    createdAt: r.created_at as string,
  }));
  return { items, next: (data ?? []).length > limit ? cursorAfter(items[items.length - 1]) : null };
}

// Marks notifications read or unread, archives them or brings them back.
// Returns false when the database refused.
export async function changeMyAlerts({ action, ids }: Change): Promise<boolean> {
  const { supabase, claims } = await getAuth();
  const me = claims?.sub as string | undefined;
  if (!me) return false;
  const now = new Date().toISOString();
  const patch = {
    read: { read_at: now }, unread: { read_at: null },
    archive: { archived_at: now }, restore: { archived_at: null },
  }[action];
  let update = supabase.from("notifications").update(patch).eq("user_id", me);
  // Keep the first time it was read or archived.
  if (action === "read") update = update.is("read_at", null);
  if (action === "archive") update = update.is("archived_at", null);
  update = ids ? update.in("id", ids) : update.eq("in_app", true).is("archived_at", null);
  const { error } = await update;
  return !error;
}

// May this person use the notification addresses (src/app/api/alerts)? The
// same rule as the pages: signed in, any two-factor step done. Notifications
// are personal, so not while a superadmin views the portal as a client.
export async function mayUseAlerts(): Promise<boolean> {
  const { state } = await getAuth();
  if (!state.signedIn || state.viewingAs) return false;
  const home = homeFor(state);
  return home === TEAM_HOME || home === CLIENT_HOME;
}
