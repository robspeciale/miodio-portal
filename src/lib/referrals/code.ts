// Small checks for referral codes and the portal's own referral cookie.
// No database, no network, so they can be tested alone.

// A referral code: 3 to 32 letters, digits, "-" or "_" (the same rule as
// the database's referral_codes.code). Codes are compared without case.
export const CODE_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;

export function parseCode(value: unknown): string | null {
  return typeof value === "string" && CODE_PATTERN.test(value.trim()) ? value.trim() : null;
}

// The database's answer about a code someone is typing (referral_check_code).
export type CodeCheck = {
  state: "current" | "yours" | "available" | "review" | "taken" | "blocked" | "invalid";
  suggestions: string[];      // free codes close to a taken one
  left: number;               // changes left in these 30 days
  next_at: string | null;     // when the next change opens, if none is left
  // "review": it looks like a well-known brand, so the team looks first.
  notice: string;             // the words to accept before saving (legal text, English)
  promise: string;            // and the words to confirm about names and brands
  waiting: string | null;     // a code of theirs the team is looking at now
};

// The only reasons to never let anyone else use a code. To add one, add it
// here, in the database (private.referral_code_grounds) and its words in
// messages "referrals.keep.ground".
export const GROUNDS = ["my_name", "business_name", "nickname", "brand"] as const;
export type Ground = (typeof GROUNDS)[number];

// The OLDER portal cookie: one code, no time. Still read, so links used
// before the change keep counting; the one written now is in ./links.ts.
// Links are remembered 90 days unless the team changes cookie_days.
export const REF_COOKIE = "miodio_ref";
export const REF_COOKIE_DAYS = 90;

// A landing page path to record with a click: a path only (no host, no
// query string), at most 300 characters. Anything else is dropped.
export function parsePage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.split(/[?#]/)[0];
  return /^\/[A-Za-z0-9/_.\-~%]{0,299}$/.test(path) ? path : null;
}

// A plain email check for the "register a lead" form (the database checks again).
export function parseEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 320 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null;
}

// The marketing site, where a shared link usually points (?ref=<code>).
export const SITE_URL = "https://miodiollc.com";
