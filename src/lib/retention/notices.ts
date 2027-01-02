// The short messages the Data retention screen (and the export panel on
// Files) shows after a change. Actions put one key in the page address
// (?ok=... or ?error=...); the pages show the matching words from
// messages/en.json ("retention.notices"). Only keys on these lists are ever
// shown, so a hand-typed address cannot make a page say anything else.
export const RETENTION_OK_KEYS = ["periodSaved", "holdSet", "holdLifted", "paused", "resumed", "earlySet", "runDone",
  "runFailed", "exportReady", "chatCleanupOn", "chatCleanupOff", "filingSaved", "filingRemoved"] as const;
export const RETENTION_ERROR_KEYS = ["notAllowed", "invalid", "rateLimited", "exportFailed", "notConfigured", "generic"] as const;

export type RetentionOkKey = (typeof RETENTION_OK_KEYS)[number];
export type RetentionErrorKey = (typeof RETENTION_ERROR_KEYS)[number];

export function readRetentionNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    ok: RETENTION_OK_KEYS.find((k) => k === one(params.ok)),
    error: RETENTION_ERROR_KEYS.find((k) => k === one(params.error)),
  };
}

// The kinds of data, in the order the screen lists them (the same list as
// the database's private.retention_classes()).
export const RETENTION_CLASSES = ["project_data", "lead_data", "records", "saved_logins", "audit_trail", "sms_consents",
  // Added with the keeping rules (migration 20270103100000).
  "newsletter_consents",
  "anonymous_chats", "contact_chats", "stripe_events", "clicks", "exports",
  // Added with the partner program (migration 20261213107000).
  "referrer_records", "referrer_inactive", "partner_applications"] as const;
export type RetentionClass = (typeof RETENTION_CLASSES)[number];
export const isRetentionClass = (v: string): v is RetentionClass => (RETENTION_CLASSES as readonly string[]).includes(v);

// A period typed on the screen: whole days, 1 to 36,500 (100 years).
export function parseDays(value: string): number | null {
  if (!/^\d{1,5}$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= 1 && n <= 36500 ? n : null;
}
