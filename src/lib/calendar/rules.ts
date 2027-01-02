// The booking calendar's rules, with no outside calls, so the server, the
// team's screen and the tests all work out open times in exactly one way.
//
// Times: the team works in New York time. A moment is a plain number
// (milliseconds, like Date.now()). A time of day is minutes after midnight in
// New York (600 = 10:00 AM). A day is written "2027-01-05".

export const TEAM_ZONE = "America/New_York";
export const DAY_MS = 86_400_000;
const MINUTE = 60_000;
export const STEP = 30; // a call can start every half hour

// A stretch of time: [start, end). For open hours in minutes, for events in milliseconds.
export type Span = [number, number];
export type CalendarRules = {
  hours: Record<string, Span[]>; // weekday "1" (Monday) to "7" (Sunday) -> open stretches
  minutes: number;     // how long a call is
  gap: number;         // the break between two calls
  noticeHours: number; // the shortest notice for a booking
  daysAhead: number;   // how far ahead visitors can book
  remoteMinutes: number;     // how long a paid Strategy Session is: by video,
  onsiteMinutes: number;     // or at the client's place
  onsiteNoticeHours: number; // the shortest notice for an onsite one (someone has to get there)
};
// What can be booked: the free Clarity Call, or a paid Strategy Session. The
// names are the booking types in the database.
export type CallKind = "plan_review" | "clarity_remote" | "clarity_onsite";
export const isSession = (kind: CallKind): boolean => kind !== "plan_review";
// A paid session can be moved once, up to two days before (Terms of Service, 7.8).
export const SESSION_MOVE_HOURS = 48;
export const canMove = (call: { kind: CallKind; moved: boolean; starts: string }, now = Date.now()): boolean =>
  !isSession(call.kind) || (!call.moved && Date.parse(call.starts) - now >= SESSION_MOVE_HOURS * 3_600_000);
// What is already on someone's calendar. Calls keep a break around them;
// other events only block their own time.
export type Busy = { events: Span[]; calls: Span[] };

const DEFAULTS: CalendarRules = { hours: {}, minutes: 20, gap: 10, noticeHours: 24, daysAhead: 21, remoteMinutes: 90, onsiteMinutes: 180, onsiteNoticeHours: 120 };

// Reads the saved rules defensively: anything odd falls back to the default,
// and odd hours are dropped (closed is safer than wrongly open).
export function readRules(value: unknown): CalendarRules {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const whole = (key: Exclude<keyof CalendarRules, "hours">, min: number, max: number) => {
    const n = v[key];
    return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : DEFAULTS[key];
  };
  const hours: CalendarRules["hours"] = {};
  const saved = (v.hours && typeof v.hours === "object" ? v.hours : {}) as Record<string, unknown>;
  for (const day of ["1", "2", "3", "4", "5", "6", "7"]) {
    const list = Array.isArray(saved[day]) ? saved[day] : [];
    const cells = new Set<number>();
    for (const s of list) {
      if (!Array.isArray(s) || s.length !== 2 || !s.every((n) => Number.isInteger(n) && n >= 0 && n <= 1440 && n % STEP === 0)) continue;
      for (let m = s[0]; m < s[1]; m += STEP) cells.add(m);
    }
    if (cells.size) hours[day] = spansOf(cells);
  }
  return {
    hours,
    minutes: whole("minutes", 10, 240), gap: whole("gap", 0, 120),
    noticeHours: whole("noticeHours", 0, 720), daysAhead: whole("daysAhead", 1, 60),
    remoteMinutes: whole("remoteMinutes", 30, 480), onsiteMinutes: whole("onsiteMinutes", 30, 480),
    onsiteNoticeHours: whole("onsiteNoticeHours", 0, 720),
  };
}

// The same rules with the length and notice of one kind of call.
export function rulesFor(rules: CalendarRules, kind: CallKind): CalendarRules {
  if (kind === "clarity_remote") return { ...rules, minutes: rules.remoteMinutes };
  if (kind === "clarity_onsite") return { ...rules, minutes: rules.onsiteMinutes, noticeHours: Math.max(rules.noticeHours, rules.onsiteNoticeHours) };
  return rules;
}

// Half-hour cells ("600", "630", ...) as stretches ([600, 660]), and back.
export function spansOf(cells: Iterable<number>): Span[] {
  const out: Span[] = [];
  for (const m of [...cells].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && last[1] === m) last[1] = m + STEP;
    else out.push([m, m + STEP]);
  }
  return out;
}
export function cellsOf(spans: Span[] = []): Set<number> {
  const cells = new Set<number>();
  for (const [from, to] of spans) for (let m = from; m < to; m += STEP) cells.add(m);
  return cells;
}

// ---- New York time ----

const clockFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TEAM_ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
// A moment as New York's day and time of day.
export function inTeamZone(ms: number): { day: string; minute: number } {
  const p = Object.fromEntries(clockFormat.formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
// The other way: a New York day and time of day as a moment. New York is 4 or
// 5 hours behind UTC, so take a guess, see what New York's clock shows then,
// and correct by the difference (twice, for the days the clocks change).
export function momentOf(day: string, minute: number): number {
  const wanted = Date.parse(`${day}T00:00:00Z`) + minute * MINUTE;
  let ms = wanted;
  for (let i = 0; i < 2; i++) {
    const seen = inTeamZone(ms);
    ms += wanted - (Date.parse(`${seen.day}T00:00:00Z`) + seen.minute * MINUTE);
  }
  return ms;
}
// Calendar days are counted in UTC, where every day has 24 hours.
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay() || 7; // 1 = Monday ... 7 = Sunday
export const mondayOf = (day: string): string => addDays(day, 1 - weekday(day));

// The US national (federal) holidays. The website's chat has the same list in
// lib/holidays.ts (miodio-llc): change both together.
// (Any other day off: put an all-day "Busy" event in Google Calendar.)
const FIXED_HOLIDAYS = ["01-01", "06-19", "07-04", "11-11", "12-25"]; // New Year's Day, Juneteenth, July 4, Veterans Day, Christmas
function onHoliday(day: string): boolean {
  const monthDay = day.slice(5);
  if (FIXED_HOLIDAYS.includes(monthDay)) return true;
  const within = (from: string, to: string) => monthDay >= from && monthDay <= to;
  if (weekday(day) === 4) return within("11-22", "11-28");  // Thanksgiving: 4th Thursday of November
  return weekday(day) === 1 && (
    within("01-15", "01-21")       // Martin Luther King Jr. Day: 3rd Monday of January
    || within("02-15", "02-21")    // Presidents' Day: 3rd Monday of February
    || within("05-25", "05-31")    // Memorial Day: last Monday of May
    || within("09-01", "09-07")    // Labor Day: 1st Monday of September
    || within("10-08", "10-14"));  // Columbus Day: 2nd Monday of October
}
// A holiday on a Saturday is also taken on the Friday before, and one on a
// Sunday on the Monday after, as the government does.
export function isHoliday(day: string): boolean {
  return onHoliday(day)
    || (weekday(day) === 5 && onHoliday(addDays(day, 1)))
    || (weekday(day) === 1 && onHoliday(addDays(day, -1)));
}
// No visitor can book on these days, whatever the open hours say.
export const isClosed = (day: string): boolean => weekday(day) > 5 || isHoliday(day);

// ---- open times ----

const overlaps = (from: number, to: number, spans: Span[], around = 0) => spans.some(([a, b]) => from < b + around && to > a - around);

// Is this stretch free on the calendar? (Open hours are not looked at: the
// team may move a call to any free time.)
export const isFree = (from: number, rules: CalendarRules, busy: Busy): boolean => {
  const to = from + rules.minutes * MINUTE;
  return !overlaps(from, to, busy.events) && !overlaps(from, to, busy.calls, rules.gap * MINUTE);
};

// Every time a visitor can book, soonest first.
export function openSlots(rules: CalendarRules, busy: Busy, now: number): number[] {
  const slots: number[] = [];
  const earliest = now + rules.noticeHours * 3_600_000;
  const today = inTeamZone(now).day;
  for (let n = 0; n <= rules.daysAhead; n++) {
    const day = addDays(today, n);
    if (isClosed(day)) continue;
    for (const [from, to] of rules.hours[weekday(day)] ?? []) {
      for (let m = from; m + rules.minutes <= to; m += STEP) {
        const start = momentOf(day, m);
        if (start >= earliest && isFree(start, rules, busy)) slots.push(start);
      }
    }
  }
  return slots;
}
