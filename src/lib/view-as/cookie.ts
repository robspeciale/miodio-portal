// The "view as client" cookie, and the header the database reads.
//
// How view-as works, in plain words:
//   1. A superadmin starts a session on /team/view-as. The database creates
//      it (public.start_view_as, migration 20261208000200) and returns its id.
//   2. Our server stores that id in a cookie the browser cannot read
//      (httpOnly), together with the time it ends.
//   3. On every request while the cookie is there, our server sends the id
//      to the database in the "x-view-as" header (src/lib/supabase/server.ts).
//      The database then shows only that client, as its Owner sees it, and
//      refuses every change. The database checks the id itself: someone
//      else's id, a made-up id, an ended or expired session, or a sign-in
//      without two-factor simply does nothing (docs/stage-0-proofs.md, item 3).
//
// This file has no outside calls, so it can be tested on its own
// (tests/view-as-cookie.test.ts).

// The cookie's name. Our own server reads and writes it; the browser only
// carries it back.
export const VIEW_AS_COOKIE = "miodio_view_as";

// The request header the database reads (private.viewing_org()).
export const VIEW_AS_HEADER = "x-view-as";

// A session id looks like 8-4-4-4-12 hex digits.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ViewAsCookie = {
  sessionId: string;
  expiresAt: number; // when the session ends, in milliseconds since 1970
};

// The cookie's value: "<session id>.<end time in whole seconds>".
export function encodeViewAsCookie(sessionId: string, expiresAtMs: number): string {
  return `${sessionId}.${Math.floor(expiresAtMs / 1000)}`;
}

// Reads the cookie. Null when it is missing, malformed or already past its
// end time (the database would ignore such a session anyway).
export function parseViewAsCookie(value: string | undefined | null, nowMs: number): ViewAsCookie | null {
  if (!value) return null;
  const [sessionId, seconds, extra] = value.split(".");
  if (extra !== undefined || !sessionId || !UUID.test(sessionId) || !/^\d{1,12}$/.test(seconds ?? "")) return null;
  const expiresAt = Number(seconds) * 1000;
  return expiresAt > nowMs ? { sessionId, expiresAt } : null;
}

// The extra header for database calls: { "x-view-as": "<id>" } while the
// cookie is set and its time has not run out, otherwise nothing.
export function viewAsHeaders(value: string | undefined | null, nowMs: number): Record<string, string> {
  const parsed = parseViewAsCookie(value, nowMs);
  return parsed ? { [VIEW_AS_HEADER]: parsed.sessionId } : {};
}

// Cookie settings: only our server reads it (httpOnly), only over HTTPS in
// production, sent on normal links but not on cross-site form posts (lax),
// and it disappears by itself when the session ends (maxAge). It stays on
// this host only (no shared domain): only the portal uses it.
export function viewAsCookieOptions(expiresAtMs: number, nowMs: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)),
  };
}

// Seconds left, never below zero (for the banner's countdown).
export function secondsLeft(expiresAtMs: number, nowMs = Date.now()): number {
  return Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
}

// Has this moment (ISO text) passed? For "ended" and "expired" labels.
export function hasPassed(iso: string, nowMs = Date.now()): boolean {
  return Date.parse(iso) <= nowMs;
}

// "27:14" from a number of seconds.
export function mmss(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
