// The audit log screen's filters, paging and CSV file, as plain functions
// with no outside calls, so they can be tested on their own
// (tests/audit-filters.test.ts). The database work is in ./queries.ts.

// ---------------------------------------------------------------------------
// Filters (from the page address, e.g. /team/audit?org=...&action=vault)
// ---------------------------------------------------------------------------
export type AuditFilters = {
  org: string | null; // a company id
  person: string | null; // part of the person's email ("dana", "@brightside")
  action: string | null; // the start of an action name ("vault", "view_as.start")
  from: string | null; // first day, "YYYY-MM-DD" (New York time)
  to: string | null; // last day, "YYYY-MM-DD" (New York time), included
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Search parameters as Next.js hands them over (a value can be a list).
type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

// Reads the filters, dropping anything malformed (a bad value is ignored
// rather than shown as an error: the page then simply shows everything).
export function parseFilters(params: Params): AuditFilters {
  const org = one(params.org);
  const person = one(params.person).slice(0, 200);
  const action = one(params.action).toLowerCase();
  const from = one(params.from);
  const to = one(params.to);
  const realDay = (d: string) => DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  return {
    org: UUID.test(org) ? org.toLowerCase() : null,
    person: person || null,
    // Action names are lowercase letters, digits, dots and underscores.
    action: /^[a-z0-9_.]{1,100}$/.test(action) ? action : null,
    from: realDay(from) ? from : null,
    to: realDay(to) ? to : null,
  };
}

// The same filters as address parameters (for links and the export form).
export function filtersToParams(f: AuditFilters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v) out[k] = v;
  return out;
}

// For LIKE patterns: makes %, _ and \ match themselves.
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Midnight at the start of a calendar day in a time zone, as an exact moment
// (ISO text). "2026-12-01" in New York is 2026-12-01T05:00:00.000Z.
export function startOfDayIn(ymd: string, timeZone: string): string {
  // The zone's offset from UTC around that day ("GMT-05:00").
  const probe = new Date(`${ymd}T12:00:00Z`);
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(probe).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const offset = name === "GMT" ? "+00:00" : name.replace("GMT", "");
  return new Date(`${ymd}T00:00:00${offset}`).toISOString();
}

// The day after "YYYY-MM-DD" (to include the whole last day of a range).
export function nextDay(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Paging: newest first, by (time, id). The cursor names the last row shown;
// the next page starts just after it. Unlike "page 7", it never skips or
// repeats entries when new ones arrive meanwhile.
// ---------------------------------------------------------------------------
export type Cursor = { at: string; id: number };

export function encodeCursor(c: Cursor): string {
  return `${c.at}|${c.id}`;
}

export function parseCursor(value: string | string[] | undefined): Cursor | null {
  const text = one(value);
  const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))\|(\d{1,18})$/.exec(text);
  if (!m || Number.isNaN(Date.parse(m[1]))) return null;
  return { at: m[1], id: Number(m[2]) };
}

// The PostgREST "or" filter for "older than the cursor". Times are quoted
// because they contain dots and colons.
export function olderThan(c: Cursor): string {
  return `at.lt."${c.at}",and(at.eq."${c.at}",id.lt.${c.id})`;
}

// ---------------------------------------------------------------------------
// Where an IP address came from (migration 20261208000700), as a message key
// ---------------------------------------------------------------------------
export function ipSourceKey(source: string | null): "portal_signed" | "edge" | "reported" | "unknown" {
  return source === "portal_signed" || source === "edge" || source === "reported" ? source : "unknown";
}

// ---------------------------------------------------------------------------
// The "changed columns" view of an entry's details
// ---------------------------------------------------------------------------
// Row changes store { changed: [...], old: {...}, new: {...} }; server events
// store their own facts. Either way: a list of (name, before, after) lines.
// Values are shown as they are stored, "[redacted]" included.
export type DetailLine = { name: string; before: string | null; after: string | null };

const show = (v: unknown): string | null =>
  v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v);

export function detailLines(details: unknown): DetailLine[] {
  if (!details || typeof details !== "object" || Array.isArray(details)) return [];
  const d = details as Record<string, unknown>;
  if (Array.isArray(d.changed)) {
    const old = (d.old ?? {}) as Record<string, unknown>;
    const now = (d.new ?? {}) as Record<string, unknown>;
    return d.changed.map((name) => String(name)).map((name) => ({
      name,
      before: d.old ? show(old[name]) : null,
      after: d.new ? show(now[name]) : null,
    }));
  }
  return Object.entries(d).map(([name, value]) => ({ name, before: null, after: show(value) }));
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------
// One cell: quoted when needed; and a cell that starts like a spreadsheet
// formula (= + - @, tab, return) gets a leading apostrophe, so opening the
// file in Excel or Sheets never runs anything typed into the log.
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(cells: unknown[]): string {
  return cells.map(csvCell).join(",") + "\r\n";
}
