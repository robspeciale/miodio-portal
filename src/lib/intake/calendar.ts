// The chat's door to the team's own booking calendar (src/lib/calendar/).
// The chat only needs two things: the open times, and booking one of them.
import "server-only";
import { realCalendar } from "../calendar/real";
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
  book<T>(review: NewReview, save: (booking: BookedReview) => Promise<T>): Promise<BookResult<T>>;
};

// The chat asks for the open times before every reply. Reading Google each
// time would slow the chat down, so an answer is kept for a minute. Booking
// itself always looks again.
const KEEP_MS = 60_000;
let kept: { times: string[]; until: number } | null = null;

export function reviewCalendar(calendar: Pick<BookingCalendar, "openTimes" | "book"> = realCalendar(), now = Date.now): ReviewCalendar {
  return {
    async openTimes() {
      if (kept && kept.until > now()) return kept.times;
      try {
        const times = await calendar.openTimes();
        kept = times && { times, until: now() + KEEP_MS };
        return times;
      } catch (error) {
        console.error("plan review times failed", (error as { code?: string })?.code ?? "unknown");
        return null;
      }
    },
    async book(review, save) {
      kept = null; // whatever happens, the open times are about to change
      try {
        const done = await calendar.book(review.start, review, save);
        return done.ok ? { ok: true, booking: done.call, saved: done.saved } : { ok: false, reason: "refused" };
      } catch (error) {
        console.error("plan review booking failed", (error as { code?: string })?.code ?? "unknown");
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
