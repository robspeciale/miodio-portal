// Small display helpers for the team screens (dates with times, dollars).
// They take next-intl's formatter, so they follow the language settings and
// the time zone in src/i18n/request.ts.
import type { getFormatter } from "next-intl/server";

type Formatter = Awaited<ReturnType<typeof getFormatter>>;

// A moment with its time: "Tue, Dec 9, 10:00 AM" (for bookings).
export function moment(format: Formatter, iso: string): string {
  return format.dateTime(new Date(iso), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// A moment as a short day and time: "Dec 9, 10:00 AM" (for activity lines).
export function stamp(format: Formatter, iso: string): string {
  return format.dateTime(new Date(iso), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// Whole dollars: "$3,000".
export function dollars(format: Formatter, amount: number): string {
  return format.number(amount, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}
