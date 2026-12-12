// The short messages Content > Toolkit and Content > Newsletter show after a
// change. Actions put one of these keys in the page address (?ok=... or
// ?error=...); pages show the matching words from messages/en.json
// (toolkit.notices). Only keys on these lists are ever shown, so a
// hand-typed address cannot make a page display anything else.
export const OK_KEYS = [
  "itemSaved", "itemAdded", "itemRetired", "itemRestored",
  "draftSaved", "draftDeleted", "sent", "settingsSaved", "unsubscribed",
] as const;
export const ERROR_KEYS = [
  "notAllowed", "invalid", "slugTaken", "generic", "needsAddress", "notConfigured", "alreadySent", "sendFailed", "noSubscribers",
] as const;

export type OkKey = (typeof OK_KEYS)[number];
export type ErrorKey = (typeof ERROR_KEYS)[number];

// Reads ?ok= and ?error= from a page's search params, keeping only known keys.
export function readNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    ok: OK_KEYS.find((k) => k === one(params.ok)),
    error: ERROR_KEYS.find((k) => k === one(params.error)),
  };
}

// The page address with a message, for redirect().
export function withNotice(path: string, notice: { ok?: OkKey; error?: ErrorKey }): string {
  const query = new URLSearchParams();
  if (notice.ok) query.set("ok", notice.ok);
  if (notice.error) query.set("error", notice.error);
  return query.size ? `${path}?${query}` : path;
}

// Turns a database refusal into a message key. Postgres error codes:
// 42501 not allowed; 23505 the slug is used; 23514 / 22P02 / 23502 bad data.
export function errorFor(error: { code?: string } | null): ErrorKey {
  if (error?.code === "42501") return "notAllowed";
  if (error?.code === "23505") return "slugTaken";
  if (error?.code === "23514" || error?.code === "22P02" || error?.code === "23502") return "invalid";
  return "generic";
}
