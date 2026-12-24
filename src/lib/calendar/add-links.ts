// "Add it to your calendar" for the visitor: a link that opens Google
// Calendar with the call filled in, and a file (.ics) that Apple Calendar and
// Outlook open.
type ForCalendar = { uid: string; starts: string; ends: string; meetUrl: string | null };

// 2027-01-05T15:00:00.000Z -> 20270105T150000Z, the way both want it.
const stamp = (iso: string) => iso.replace(/[-:]|\.\d{3}/g, "");
const TITLE = "MioDio plan review";

export function googleLink(call: ForCalendar, manageUrl: string): string {
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: "TEMPLATE", text: TITLE, dates: `${stamp(call.starts)}/${stamp(call.ends)}`,
    details: [call.meetUrl && `Video call: ${call.meetUrl}`, `Change or cancel: ${manageUrl}`].filter(Boolean).join("\n"),
    ...(call.meetUrl ? { location: call.meetUrl } : {}),
  })}`;
}

// The .ics text (RFC 5545). In text values, \ ; , and line breaks get a \.
export function icsFile(call: ForCalendar, manageUrl: string, now = new Date()): string {
  const text = (s: string) => s.replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
  // Lines may hold 75 characters; a longer one goes on after a line break and a space.
  const fold = (line: string) => line.replace(/(.{74})(?=.)/g, "$1\r\n ");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MioDio//Booking calendar//EN", "BEGIN:VEVENT",
    `UID:${call.uid}@miodiollc.com`, `DTSTAMP:${stamp(now.toISOString())}`, `DTSTART:${stamp(call.starts)}`, `DTEND:${stamp(call.ends)}`,
    `SUMMARY:${TITLE}`, `DESCRIPTION:${text([call.meetUrl && `Video call: ${call.meetUrl}`, `Change or cancel: ${manageUrl}`].filter(Boolean).join("\n"))}`,
    ...(call.meetUrl ? [`LOCATION:${text(call.meetUrl)}`] : []),
    "END:VEVENT", "END:VCALENDAR", "",
  ].map(fold).join("\r\n");
}
