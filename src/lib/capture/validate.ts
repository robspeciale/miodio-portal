// Strict checks for everything the public routes accept.
//
// Each parse function takes the JSON a browser sent and returns either a
// clean, typed value or null ("refuse it"). Rules, everywhere:
//   * unknown fields are refused (nothing sneaks through to the database);
//   * every text has a shape and a maximum length;
//   * numbers must be whole and within a sensible range;
//   * the caller answers a null with one generic error, never details.
// Hand-written on purpose: a few small functions, no extra library.

type Json = Record<string, unknown>;

// The newsletter "source" values the subscribers table accepts from the site.
export const SUBSCRIBE_SOURCES = ["site_footer", "exit_offer", "toolkit", "site_chat", "live_plan", "calculator"] as const;
export type SubscribeSource = (typeof SUBSCRIBE_SOURCES)[number];

// A plain {...} object (not null, not a list).
export function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// True when the object has no field outside the allowed list.
export function onlyKeys(v: Json, allowed: readonly string[]): boolean {
  return Object.keys(v).every((k) => allowed.includes(k));
}

// An email address, trimmed and lower-cased. The pattern is the one browsers
// use for <input type="email"> (WHATWG HTML), so the site's own form check
// and ours agree. At most 254 characters, the practical limit for delivery.
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export function readEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const email = v.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

// A database id (UUID), lower-cased.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function readUuid(v: unknown): string | null {
  return typeof v === "string" && UUID.test(v.toLowerCase()) ? v.toLowerCase() : null;
}

// Which wording of the consent box the visitor saw, e.g. "2026-12-v1".
export function readConsentVersion(v: unknown): string | null {
  return typeof v === "string" && /^[A-Za-z0-9._-]{1,50}$/.test(v) ? v : null;
}

// The Turnstile token: visible characters only, at most 2048 (Cloudflare's limit).
export function readToken(v: unknown): string | null {
  return typeof v === "string" && /^[\x21-\x7e]{1,2048}$/.test(v) ? v : null;
}

// A whole number between min and max.
export function readInt(v: unknown, min: number, max: number): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : null;
}

// What the visitor was SHOWN with the consent box, besides its wording
// (both optional, both stored as proof):
//   consentPrechecked: true when the box was already ticked on screen (the
//                      site pre-ticks it for visitors in the United States only);
//   country:           the two-letter country code the site based that on.
// The country rule itself is the site's job; we store what it reports.
export type ConsentShown = { prechecked?: boolean; country?: string };
// Undefined = malformed (refuse the request).
export function readConsentShown(body: Json): ConsentShown | undefined {
  const shown: ConsentShown = {};
  if (body.consentPrechecked !== undefined) {
    if (typeof body.consentPrechecked !== "boolean") return undefined;
    shown.prechecked = body.consentPrechecked;
  }
  if (body.country !== undefined) {
    if (typeof body.country !== "string" || !/^[A-Za-z]{2}$/.test(body.country)) return undefined;
    shown.country = body.country.toUpperCase();
  }
  return shown;
}
const CONSENT_SHOWN_KEYS = ["consentPrechecked", "country"];

// The optional newsletter box on the calculator and plan forms. Ticked means
// "newsletter: true" plus the wording version; anything else means no.
// Returns undefined for a malformed pair (refuse the request).
function readNewsletter(body: Json): ({ consentVersion: string } & ConsentShown) | null | undefined {
  const shown = readConsentShown(body);
  if (!shown) return undefined;
  if (body.newsletter === undefined || body.newsletter === false) {
    return body.consentVersion === undefined || readConsentVersion(body.consentVersion) ? null : undefined;
  }
  if (body.newsletter !== true) return undefined;
  const consentVersion = readConsentVersion(body.consentVersion);
  return consentVersion ? { consentVersion, ...shown } : undefined;
}

// ---------------------------------------------------------------------------
// POST /api/capture/subscribe
// { email, consent: true, consentVersion, consentPrechecked?, country?, source?, turnstileToken }
// ---------------------------------------------------------------------------
export type SubscribeInput = {
  email: string; consentVersion: string; source: SubscribeSource; turnstileToken: string;
} & ConsentShown;
export function parseSubscribe(body: unknown): SubscribeInput | null {
  const allowed = ["email", "consent", "consentVersion", "source", "turnstileToken", ...CONSENT_SHOWN_KEYS];
  if (!isObject(body) || !onlyKeys(body, allowed)) return null;
  const email = readEmail(body.email);
  const consentVersion = readConsentVersion(body.consentVersion);
  const turnstileToken = readToken(body.turnstileToken);
  const shown = readConsentShown(body);
  const source = body.source === undefined ? "site_footer" : body.source;
  // Consent must be an explicit yes: a signup without a ticked box is refused.
  if (!email || !consentVersion || !turnstileToken || !shown || body.consent !== true) return null;
  if (!SUBSCRIBE_SOURCES.includes(source as SubscribeSource)) return null;
  return { email, consentVersion, source: source as SubscribeSource, turnstileToken, ...shown };
}

// ---------------------------------------------------------------------------
// POST /api/capture/calculator
// { email, inputs, annualCostCents, hourlyRateCents?, newsletter?, consentVersion?, turnstileToken }
// inputs: the calculator's fields, a flat object of at most 30 entries; each
// value a number, true/false, or a short text.
// ---------------------------------------------------------------------------
export type CalculatorInput = {
  email: string;
  inputs: Record<string, number | boolean | string>;
  annualCostCents: number;
  hourlyRateCents: number;
  newsletter: ({ consentVersion: string } & ConsentShown) | null;
  turnstileToken: string;
};
const MAX_CENTS = 1_000_000_000_000; // ten billion dollars: far above any real result
export function readCalculatorInputs(v: unknown): Record<string, number | boolean | string> | null {
  if (!isObject(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > 30) return null;
  for (const [key, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) return null;
    const ok =
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e12) ||
      (typeof value === "string" && value.length <= 200);
    if (!ok) return null;
  }
  return v as Record<string, number | boolean | string>;
}
export function parseCalculator(body: unknown): CalculatorInput | null {
  const allowed = ["email", "inputs", "annualCostCents", "hourlyRateCents", "newsletter", "consentVersion", "turnstileToken",
    ...CONSENT_SHOWN_KEYS];
  if (!isObject(body) || !onlyKeys(body, allowed)) return null;
  const email = readEmail(body.email);
  const inputs = readCalculatorInputs(body.inputs);
  const annualCostCents = readInt(body.annualCostCents, 0, MAX_CENTS);
  // $75 an hour is the default, the same as the database's.
  const hourlyRateCents = body.hourlyRateCents === undefined ? 7500 : readInt(body.hourlyRateCents, 0, 10_000_000);
  const newsletter = readNewsletter(body);
  const turnstileToken = readToken(body.turnstileToken);
  if (!email || !inputs || annualCostCents === null || hourlyRateCents === null || newsletter === undefined || !turnstileToken) {
    return null;
  }
  return { email, inputs, annualCostCents, hourlyRateCents, newsletter, turnstileToken };
}

// ---------------------------------------------------------------------------
// POST /api/capture/plan
// { email, intakeSessionId?, livePlanId?, newsletter?, consentVersion?, turnstileToken }
// At least one of the two ids is required.
// ---------------------------------------------------------------------------
export type PlanInput = {
  email: string;
  intakeSessionId: string | null;
  livePlanId: string | null;
  newsletter: ({ consentVersion: string } & ConsentShown) | null;
  turnstileToken: string;
};
export function parsePlan(body: unknown): PlanInput | null {
  const allowed = ["email", "intakeSessionId", "livePlanId", "newsletter", "consentVersion", "turnstileToken",
    ...CONSENT_SHOWN_KEYS];
  if (!isObject(body) || !onlyKeys(body, allowed)) return null;
  const email = readEmail(body.email);
  const intakeSessionId = body.intakeSessionId === undefined ? null : readUuid(body.intakeSessionId);
  const livePlanId = body.livePlanId === undefined ? null : readUuid(body.livePlanId);
  const newsletter = readNewsletter(body);
  const turnstileToken = readToken(body.turnstileToken);
  if (!email || newsletter === undefined || !turnstileToken) return null;
  // A given id must be a real UUID; and one of them must be given.
  if ((body.intakeSessionId !== undefined && !intakeSessionId) || (body.livePlanId !== undefined && !livePlanId)) return null;
  if (!intakeSessionId && !livePlanId) return null;
  return { email, intakeSessionId, livePlanId, newsletter, turnstileToken };
}
