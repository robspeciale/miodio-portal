// The team's real calendar for the free plan review, through Cal.com's API
// v2 (docs read December 23, 2026):
//   GET  /v2/slots     open times     cal-api-version 2024-09-04
//   POST /v2/bookings  book one       cal-api-version 2024-08-13
// Cal.com knows the hours the team chose and everything already in the
// connected Google Calendar, so only times that are really free come back,
// and Cal.com sends the invitation emails.
//
// Settings: CALCOM_API_KEY, and the event type marked "plan_review" in
// CALCOM_EVENT_TYPES ("<id>=plan_review"). Without both, openTimes() answers
// null and the chat says that times can't be shown right now.
import "server-only";
import { CALCOM_API, CALCOM_BOOKINGS_API_VERSION, calcomClient } from "../billing/calcom-api";
import { eventTypeMap } from "../capture/calcom";

export const CALCOM_SLOTS_API_VERSION = "2024-09-04";
const DAYS_AHEAD = 14;

export type NewReview = { start: string; name: string; email: string; timeZone: string; sessionId: string };
export type BookedReview = {
  uid: string; eventTypeId: string; starts: string; ends: string; hostEmail: string | null; hostName: string | null;
};
// "refused": Cal.com said no (nothing was booked, most often the time just
// went). "unsure": no clear answer, so it may or may not be booked.
export type BookResult = { ok: true; booking: BookedReview } | { ok: false; reason: "refused" | "unsure" };

export type ReviewCalendar = {
  openTimes(): Promise<string[] | null>; // ISO times (UTC), soonest first; null: not available
  book(review: NewReview): Promise<BookResult>;
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const iso = (v: unknown): string | null => {
  const t = typeof v === "string" ? new Date(v) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString() : null;
};

export function reviewCalendar(
  fetchFn: typeof fetch = fetch,
  key = process.env.CALCOM_API_KEY,
  types = eventTypeMap(),
  now: () => Date = () => new Date(),
): ReviewCalendar {
  const eventTypeId = [...types].find(([, type]) => type === "plan_review")?.[0];
  const headers = (version: string) => ({ Authorization: `Bearer ${key}`, "cal-api-version": version });

  return {
    async openTimes() {
      if (!key || !eventTypeId) return null;
      const end = new Date(now().getTime() + DAYS_AHEAD * 86_400_000);
      const query = new URLSearchParams({ eventTypeId, start: now().toISOString(), end: end.toISOString() });
      try {
        const res = await fetchFn(`${CALCOM_API}/slots?${query}`, {
          headers: headers(CALCOM_SLOTS_API_VERSION), cache: "no-store", signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) {
          console.error("plan review times failed", res.status);
          return null;
        }
        // { data: { "2027-01-05": [{ start }, ...], ... } }
        const body: unknown = await res.json();
        if (!isObject(body) || !isObject(body.data)) return null;
        const times = Object.values(body.data).flatMap((day) => (Array.isArray(day) ? day : []))
          .map((slot) => iso(isObject(slot) ? slot.start : slot))
          .filter((t): t is string => t !== null && t > now().toISOString());
        return [...new Set(times)].sort();
      } catch {
        console.error("plan review times failed", "network");
        return null;
      }
    },

    async book(review) {
      if (!key || !eventTypeId) return { ok: false, reason: "refused" };
      let body: unknown;
      try {
        const res = await fetchFn(`${CALCOM_API}/bookings`, {
          method: "POST",
          headers: { ...headers(CALCOM_BOOKINGS_API_VERSION), "Content-Type": "application/json" },
          body: JSON.stringify({
            eventTypeId: Number(eventTypeId),
            start: review.start,
            attendee: { name: review.name, email: review.email, timeZone: review.timeZone, language: "en" },
            metadata: { source: "website_chat", intakeSessionId: review.sessionId },
          }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
          console.error("plan review booking refused", res.status);
          // A 5xx may come after the booking was made; a 4xx is a plain no.
          return { ok: false, reason: res.status >= 500 ? "unsure" : "refused" };
        }
        body = await res.json();
      } catch {
        console.error("plan review booking failed", "network");
        return { ok: false, reason: "unsure" };
      }
      const data = isObject(body) && isObject(body.data) ? body.data : {};
      const starts = iso(data.start);
      const ends = iso(data.end);
      if (typeof data.uid !== "string" || !starts || !ends) return { ok: false, reason: "unsure" };
      // An event type set to "requires confirmation" answers "pending". The
      // review is free, so accept it now; never call a request "booked".
      if (data.status !== "accepted") {
        if (data.status !== "pending" || !(await calcomClient(fetchFn, key).confirm(data.uid)).ok) return { ok: false, reason: "unsure" };
      }
      const host = Array.isArray(data.hosts) && isObject(data.hosts[0]) ? data.hosts[0] : {};
      return {
        ok: true,
        booking: {
          uid: data.uid, eventTypeId, starts, ends,
          hostEmail: typeof host.email === "string" ? host.email : null,
          hostName: typeof host.name === "string" ? host.name : null,
        },
      };
    },
  };
}

// The times to show: up to three a day (early, middle, late) over the next
// six days that have any. Days are the team's days (New York).
export function pickTimes(open: string[]): string[] {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
  const days = new Map<string, string[]>();
  for (const t of open) {
    const key = day.format(new Date(t));
    days.set(key, [...(days.get(key) ?? []), t]);
  }
  return [...days.values()].slice(0, 6).flatMap((times) =>
    [...new Set([0, Math.floor((times.length - 1) / 2), times.length - 1])].map((i) => times[i]));
}
