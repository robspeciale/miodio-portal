// The short messages Team > Content > Translations shows after an action.
// Actions put one of these keys in the page address (?ok=... or ?error=...);
// the page shows the matching words (translation.notices). Only keys on these
// lists are ever shown, so a hand-typed address cannot make the page say
// anything else. ?n= and ?r= carry the counts of an AI draft (whole numbers).
export const OK_KEYS = ["saved", "approved", "discarded", "drafted", "helpDrafted", "helpApproved"] as const;
export const ERROR_KEYS = [
  "notAllowed", "invalid", "englishChanged", "placeholders", "price", "paused", "nothingToDraft", "generic",
] as const;

export type OkKey = (typeof OK_KEYS)[number];
export type ErrorKey = (typeof ERROR_KEYS)[number];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const count = (v: string | string[] | undefined) => {
  const n = Number(one(v));
  return Number.isInteger(n) && n >= 0 && n < 100_000 ? n : 0;
};

export function readNotices(params: Record<string, string | string[] | undefined>) {
  return {
    ok: OK_KEYS.find((k) => k === one(params.ok)),
    error: ERROR_KEYS.find((k) => k === one(params.error)),
    drafted: count(params.n),
    rejected: count(params.r),
  };
}

// Turns a database refusal into a message key (42501: not allowed or the
// rules hid the row; 23514 / 22001: a rule on the data).
export function errorFor(error: { code?: string } | null): ErrorKey {
  switch (error?.code) {
    case "42501": return "notAllowed";
    case "23514": case "22001": case "22P02": return "invalid";
  }
  return "generic";
}
