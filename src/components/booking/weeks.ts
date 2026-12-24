// Sorts the open times into weeks of five (sometimes six) columns for the booking page, on
// the visitor's own calendar.
import { addDays, mondayOf, weekday } from "@/lib/calendar/rules";

export type Slot = { start: string; minute: number }; // minute: time of day in the visitor's zone
export type WeekOfSlots = { days: { day: string; slots: Slot[] }[] };

export function weeksOf(times: string[], timeZone: string): { list: WeekOfSlots[]; fromHour: number; toHour: number } {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  const slots = times.map((start) => {
    const p = Object.fromEntries(format.formatToParts(new Date(start)).map((x) => [x.type, x.value]));
    return { start, day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
  });
  if (!slots.length) return { list: [], fromHour: 9, toHour: 17 };

  // Our Monday to Friday is Tuesday to Saturday in Australia: then the five
  // columns start a day later. In Japan late times can fall on Monday AND
  // Saturday: then there are six.
  const has = (n: number) => slots.some((s) => weekday(s.day) === n);
  const columns = [1, 2, 3, 4, 5, 6].filter((n) => (n > 1 || has(1) || !has(6)) && (n < 6 || has(6)));
  const mondays = slots.map((s) => mondayOf(s.day)).sort();
  const list: WeekOfSlots[] = [];
  for (let monday = mondays[0]; monday <= mondays[mondays.length - 1]; monday = addDays(monday, 7)) {
    list.push({
      days: columns.map((n) => {
        const day = addDays(monday, n - 1);
        return { day, slots: slots.filter((s) => s.day === day).map(({ start, minute }) => ({ start, minute })) };
      }),
    });
  }
  // The same hours on every week, at least six, so nothing jumps.
  const minutes = slots.map((s) => s.minute);
  const fromHour = Math.floor(Math.min(...minutes) / 60);
  const toHour = Math.max(Math.floor(Math.max(...minutes) / 60) + 1, Math.min(fromHour + 6, 24));
  return { list, fromHour, toHour };
}
