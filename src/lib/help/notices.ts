// The short messages the team's help editor shows after a change. Actions
// put one of these keys in the page address (?ok=... or ?error=...); pages
// show the matching words from messages/en.json (help.notices). Only keys
// on these lists are ever shown, so a hand-typed address cannot make a page
// display anything else.
export const OK_KEYS = ["created", "saved", "published", "unpublished", "deleted"] as const;
export const ERROR_KEYS = ["notAllowed", "invalid", "slugTaken", "generic"] as const;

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

// Turns a database refusal into a message key. Postgres error codes:
// 42501 not allowed (or a rule hid the row); 23505 the slug is already used
// in that language; 23514 / 22001 a rule on the data (length, shape).
export function errorFor(error: { code?: string } | null): ErrorKey {
  switch (error?.code) {
    case "42501": return "notAllowed";
    case "23505": return "slugTaken";
    case "23514": case "22001": case "22P02": return "invalid";
  }
  return "generic";
}
