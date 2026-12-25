// Times in words, for the chat, the booking page and emails.
import { TEAM_ZONE } from "./rules";

// "Tuesday, January 5 at 10:00 AM EST", in the visitor's own time zone (the
// team's when theirs is unknown).
export function timeWords(start: string, timeZone: string | null): string {
  const d = new Date(start);
  const zone = timeZone || TEAM_ZONE;
  const day = d.toLocaleDateString("en-US", { timeZone: zone, weekday: "long", month: "long", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `${day} at ${time}`;
}
