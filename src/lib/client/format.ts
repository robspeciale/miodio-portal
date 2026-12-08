// Small display helpers for the client portal: dates and file sizes.
// They take next-intl's formatter, so numbers and dates follow the
// person's language settings (src/i18n/request.ts).
import type { getFormatter } from "next-intl/server";

type Formatter = Awaited<ReturnType<typeof getFormatter>>;

// A calendar day stored as "YYYY-MM-DD" (a due date, a start date), shown as
// "Dec 9". Read and shown in UTC so the day never shifts with time zones.
export function day(format: Formatter, ymd: string): string {
  return format.dateTime(new Date(`${ymd}T00:00:00Z`), { month: "short", day: "numeric", timeZone: "UTC" });
}

// A moment in time (when an update was posted, a file was added), shown as "Dec 9".
export function shortDate(format: Formatter, iso: string): string {
  return format.dateTime(new Date(iso), { month: "short", day: "numeric" });
}

// File sizes in the units people expect: "0.8 kB", "14.2 kB", "3.1 MB".
// (Kilobytes are the smallest unit shown, as most file lists do.)
export function fileSize(format: Formatter, bytes: number): string {
  const units = ["kilobyte", "megabyte", "gigabyte"] as const;
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return format.number(value, { style: "unit", unit: units[i], unitDisplay: "short", maximumFractionDigits: 1 });
}

// Two letters for the round badge next to a company or person name.
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? words[0]?.[1] ?? "")).toUpperCase() || "?";
}
