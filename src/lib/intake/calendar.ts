// The chat's door to the team's own booking calendar (src/lib/calendar/).
// The chat only needs two things: the open times (for the free Clarity Call and
// for a paid Strategy Session), and booking one of them.
import "server-only";
import { realCalendar } from "../calendar/real";
import type { CallKind } from "../calendar/rules";
import type { BookingCalendar, NewCall } from "../calendar/service";

export type NewReview = { start: string; name: string; email: string; timeZone: string };
export type BookedReview = NewCall;
// "refused": nothing was booked (most often the time just went). "unsure":
// something broke on the way, so it may or may not be booked.
export type BookResult<T = unknown> = { ok: true; booking: BookedReview; saved: T } | { ok: false; reason: "refused" | "unsure" };

export type ReviewCalendar = {
  openTimes(): Promise<string[] | null>; // ISO times (UTC), soonest first; null: not available
  // `save` writes the booking on the lead. The database refuses it when the
  // time was taken a moment ago, so it is part of booking.
  book<T>(review: NewReview, save: (booking: BookedReview) => Promise<T>, kind?: CallKind): Promise<BookResult<T>>;
};
// Where a Strategy Session happens, and the open times for each.
export type Place = "remote" | "onsite";
export type SessionTimes = Record<Place, string[]>;
export type SessionCalendar = ReviewCalendar & { sessionTimes(): Promise<SessionTimes | null> };
export const KIND = { remote: "clarity_remote", onsite: "clarity_onsite" } as const satisfies Record<Place, CallKind>;

// The chat asks for the open times before every reply. Reading Google each
// time would slow the chat down, so an answer is kept for a minute. Booking
// itself always looks again.
const KEEP_MS = 60_000;
type Times = Record<CallKind, string[]>;
let kept: { times: Times; until: number } | null = null;

export function reviewCalendar(calendar: Pick<BookingCalendar, "openFor" | "book"> = realCalendar(), now = Date.now): SessionCalendar {
  async function all(): Promise<Times | null> {
    if (kept && kept.until > now()) return kept.times;
    try {
      const times: Times | null = await calendar.openFor(["plan_review", "clarity_remote", "clarity_onsite"]);
      kept = times && { times, until: now() + KEEP_MS };
      return times;
    } catch (error) {
      console.error("open times failed", (error as { code?: string })?.code ?? "unknown");
      return null;
    }
  }
  return {
    openTimes: async () => (await all())?.plan_review ?? null,
    async sessionTimes() {
      const times = await all();
      return times && { remote: times.clarity_remote, onsite: times.clarity_onsite };
    },
    async book(review, save, kind) {
      kept = null; // whatever happens, the open times are about to change
      try {
        const done = await calendar.book(review.start, review, save, kind);
        return done.ok ? { ok: true, booking: done.call, saved: done.saved } : { ok: false, reason: "refused" };
      } catch (error) {
        console.error("Clarity Call booking failed", (error as { code?: string })?.code ?? "unknown");
        return { ok: false, reason: "unsure" };
      }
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
