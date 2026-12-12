// Small checks for referral codes and the portal's own referral cookie.
// No database, no network, so they can be tested alone.

// A referral code: 3 to 32 letters, digits, "-" or "_" (the same rule as
// the database's referral_codes.code). Codes are compared without case.
export const CODE_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;

export function parseCode(value: unknown): string | null {
  return typeof value === "string" && CODE_PATTERN.test(value.trim()) ? value.trim() : null;
}

// The cookie the portal sets when someone arrives through /r/<code> (the
// marketing site keeps its own cookie on its own domain and passes the code
// along; docs/referrals-api.md). Read once by /auth/callback when the lead
// account is created. 90 days, like the site's (setting cookie_days).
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
