// The rules of the notification lists (the bell's dropdown and the
// Notifications page), with no database and no browser code, so both sides
// share them and they can be tested alone (tests/alerts-list.test.ts):
//   * which filters and orders exist, and how they are written in the address;
//   * the "bookmark" (cursor) that says where the next part of a list starts;
//   * what a change (read, unread, archive...) does to a list on the screen;
//   * the headings the page puts above the notifications.
import { KINDS, type Kind } from "../notifications/routing";

export type AlertRow = {
  id: string;
  kind: Kind;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  archivedAt: string | null;
  createdAt: string;
};

// The tabs. "all" is everything that is not archived.
export const STATUSES = ["all", "unread", "read", "archived"] as const;
export type Status = (typeof STATUSES)[number];
// How far back to look. "today" starts at midnight; the others count days.
export const RANGES = ["any", "today", "7", "30", "90"] as const;
export type Range = (typeof RANGES)[number];
export const SORTS = ["newest", "oldest", "unread"] as const;
export type Sort = (typeof SORTS)[number];

export type Filters = { status: Status; kind: Kind | "all"; range: Range; sort: Sort; q: string };
export const NO_FILTERS: Filters = { status: "all", kind: "all", range: "any", sort: "newest", q: "" };

// One part of a list, and where the next part starts (null: that was all).
export type AlertPage = { items: AlertRow[]; next: string | null };

// How many the page and the dropdown load at a time.
export const PAGE_SIZE = 25;
export const BELL_SIZE = 8;
// The most that can be changed in one go by picking them one by one.
export const MAX_IDS = 200;

// ---- Filters in the address bar ("?status=unread&type=billing") ----

type Params = Record<string, string | string[] | undefined>;
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

// Anything unknown falls back to "no filter", so a wrong address still works.
export function readFilters(params: Params): Filters {
  return {
    status: pick(params.status, STATUSES, "all"),
    kind: pick<Kind | "all">(params.type, ["all", ...KINDS], "all"),
    range: pick(params.range, RANGES, "any"),
    sort: pick(params.sort, SORTS, "newest"),
    q: typeof params.q === "string" ? params.q.trim().slice(0, 80) : "",
  };
}

// Only what differs from "no filter" is written, so the address stays short.
export function writeFilters(f: Filters): URLSearchParams {
  const out = new URLSearchParams();
  if (f.status !== "all") out.set("status", f.status);
  if (f.kind !== "all") out.set("type", f.kind);
  if (f.range !== "any") out.set("range", f.range);
  if (f.sort !== "newest") out.set("sort", f.sort);
  if (f.q) out.set("q", f.q);
  return out;
}

// ---- Dates ----

// The day a moment falls on in a time zone, as "2026-12-31".
export const dayOf = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

const HOUR = 3_600_000;

// The earliest moment a range includes, or null for "any time".
export function rangeStart(range: Range, now: Date, timeZone: string): Date | null {
  if (range === "any") return null;
  if (range !== "today") return new Date(now.getTime() - Number(range) * 24 * HOUR);
  // Midnight today: go back by the time on the clock there. On the two days
  // a year the clocks change that can be an hour off, so step to the day's edge.
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(now);
  const part = (type: string) => Number(clock.find((p) => p.type === type)?.value ?? 0);
  let start = new Date(now.getTime() - (part("hour") * 3600 + part("minute") * 60 + part("second")) * 1000 - now.getMilliseconds());
  const today = dayOf(now, timeZone);
  if (dayOf(start, timeZone) !== today) start = new Date(start.getTime() + HOUR);
  else if (dayOf(new Date(start.getTime() - 1), timeZone) === today) start = new Date(start.getTime() - HOUR);
  return start;
}

// ---- The bookmark for "load more" ----
//
// It holds the last notification shown (unread or not, its time, its id), and
// the next part starts just after it. Unlike counting rows, this neither
// skips nor repeats any when new ones arrive in between.

export type Cursor = { unread: boolean; at: string; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A database time, kept as the exact text ("2026-12-31T21:18:45.123456+00:00"):
// a JavaScript date would drop the last three digits.
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(\+00:00|Z)$/;

export const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export const cursorAfter = (a: AlertRow): string => [a.readAt ? "r" : "u", a.createdAt, a.id].join("|");

// null when the text is not a bookmark we wrote. The parts go into a database
// filter, so their shape is checked strictly.
export function readCursor(text: string | null): Cursor | null {
  const [state, at, id, more] = (text ?? "").split("|");
  if (more !== undefined || !/^[ur]$/.test(state) || !TIME.test(at ?? "") || !isId(id)) return null;
  return { unread: state === "u", at, id };
}

// The database filter (PostgREST "or" text) for "after this bookmark".
export function afterCursor(c: Cursor, sort: Sort): string {
  const way = sort === "oldest" ? "gt" : "lt";
  const later = `created_at.${way}."${c.at}"`;
  const tie = `created_at.eq."${c.at}",id.${way}.${c.id}`;
  if (sort !== "unread") return `${later},and(${tie})`;
  // Unread first: what is left of the same half, then (from the unread half)
  // all of the read half.
  const half = `unread.is.${c.unread}`;
  return `and(${half},${later}),and(${half},${tie})${c.unread ? ",unread.is.false" : ""}`;
}

// ---- Changes ----

export const ACTIONS = ["read", "unread", "archive", "restore"] as const;
export type Action = (typeof ACTIONS)[number];
// ids null: every notification in the main list (only for "read").
export type Change = { action: Action; ids: string[] | null };

// Does this notification belong under this tab?
const belongs = (a: AlertRow, status: Status) =>
  status === "archived" ? !!a.archivedAt : !a.archivedAt && (status === "all" || (status === "unread") === !a.readAt);

// The list after a change: the notifications changed, and the ones that no
// longer belong under the open tab gone (such as a read one under "Unread").
export function applyChange(items: AlertRow[], change: Change, status: Status, now: string): AlertRow[] {
  const ids = change.ids && new Set(change.ids);
  return items.flatMap((a) => {
    if (ids ? !ids.has(a.id) : a.archivedAt) return [a];
    const next = { ...a };
    if (change.action === "read") next.readAt ??= now;
    else if (change.action === "unread") next.readAt = null;
    else next.archivedAt = change.action === "archive" ? now : null;
    return belongs(next, status) ? [next] : [];
  });
}

// Adds more to a list, leaving out any that are already in it.
export function addNew(items: AlertRow[], more: AlertRow[]): AlertRow[] {
  const have = new Set(items.map((a) => a.id));
  return [...items, ...more.filter((a) => !have.has(a.id))];
}

// ---- Headings on the page ----

export type GroupKey = "today" | "yesterday" | "earlier" | "unread" | "read";
export type Group = { key: GroupKey; items: AlertRow[] };

// By day; or, when sorted with unread ones first, by unread and read.
export function groupAlerts(items: AlertRow[], sort: Sort, now: Date, timeZone: string): Group[] {
  const today = dayOf(now, timeZone);
  // Noon yesterday is safely inside yesterday, also when the clocks change.
  const yesterday = dayOf(new Date(Date.parse(`${today}T12:00:00Z`) - 24 * HOUR), "UTC");
  const keyOf = (a: AlertRow): GroupKey => {
    if (sort === "unread") return a.readAt ? "read" : "unread";
    const day = dayOf(new Date(a.createdAt), timeZone);
    return day === today ? "today" : day === yesterday ? "yesterday" : "earlier";
  };
  const order: GroupKey[] = sort === "unread" ? ["unread", "read"]
    : sort === "oldest" ? ["earlier", "yesterday", "today"] : ["today", "yesterday", "earlier"];
  return order.map((key) => ({ key, items: items.filter((a) => keyOf(a) === key) })).filter((g) => g.items.length > 0);
}

// The bell's open list and where its next part starts.
export type OpenList = { items: AlertRow[]; next: string | null };

// Puts a freshly read first part on top of the open list. When it shares
// nothing with the list, more came in than one part holds, and there may be
// others in between: then the list starts again from the fresh part, so that
// scrolling loads those too.
export function putOnTop(have: OpenList, fresh: OpenList): OpenList {
  const known = new Set(have.items.map((a) => a.id));
  if (!fresh.items.some((a) => known.has(a.id))) return fresh;
  return { items: [...fresh.items.filter((a) => !known.has(a.id)), ...have.items], next: have.next };
}

// Puts notifications back where they were in the order (after "Undo").
export function putBack(items: AlertRow[], back: AlertRow[], sort: Sort): AlertRow[] {
  const newestFirst = (a: AlertRow, b: AlertRow) =>
    a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1;
  return addNew(items, back).sort((a, b) =>
    sort === "oldest" ? newestFirst(b, a)
      : (sort === "unread" ? Number(!!a.readAt) - Number(!!b.readAt) : 0) || newestFirst(a, b));
}
