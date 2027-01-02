// Strict check of what the site's chat sends to POST /api/intake/chat.
// Same rules as the capture routes (src/lib/capture/validate.ts): unknown
// fields are refused, every text has a shape and a maximum length, and a
// refusal is one generic 400. The exact contract: docs/intake-chat-api.md.
import { isObject, onlyKeys, readEmail, readToken, readUuid } from "../capture/validate";
import { isNoticeVersion } from "../ai-notice/text";
import type { PlanItem } from "./format";

export type ChatRequest = {
  intakeSessionId: string | null; // null: start a new chat
  message: string;
  answers: Record<string, string | number | boolean> | null; // the scripted chat's saved answers
  budget: { lowCents: number; highCents: number | null } | null; // from the site's budget buttons
  recommendations: PlanItem[] | null; // the scripted chat's cards (used in scripted mode only)
  referralCode: string | null; // ?ref= from the link (only when starting)
  trafficSource: Record<string, string> | null; // utm_* and the referring page (only when starting)
  consent?: string | null; // the version of the AI notice they agreed to, such as "2027-01-02-en"
  turnstileToken: string;
};

const MAX_MESSAGE = 2000;
const MAX_CENTS = 1_000_000_000; // ten million dollars
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

// A small flat object: at most `max` entries, simple keys, short values.
function readFlat(v: unknown, max: number, allowed: (value: unknown) => boolean): Record<string, never> | null {
  if (!isObject(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > max || entries.some(([k, value]) => !KEY.test(k) || !allowed(value))) return null;
  return v as Record<string, never>;
}

const cents = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_CENTS;

function readBudget(v: unknown): ChatRequest["budget"] | undefined {
  if (!isObject(v) || !onlyKeys(v, ["lowCents", "highCents"]) || !cents(v.lowCents)) return undefined;
  if (v.highCents !== null && v.highCents !== undefined && (!cents(v.highCents) || (v.highCents as number) <= (v.lowCents as number))) {
    return undefined;
  }
  return { lowCents: v.lowCents as number, highCents: (v.highCents as number | null | undefined) ?? null };
}

function readItems(v: unknown): PlanItem[] | undefined {
  if (!Array.isArray(v) || v.length > 6) return undefined;
  const items: PlanItem[] = [];
  for (const i of v) {
    if (!isObject(i) || !onlyKeys(i, ["offer", "reason"]) || typeof i.offer !== "string" || !/^[a-z][a-z0-9_]{1,59}$/.test(i.offer)) {
      return undefined;
    }
    if (i.reason !== undefined && (typeof i.reason !== "string" || i.reason.length > 300)) return undefined;
    items.push({ offer: i.offer, reason: ((i.reason as string | undefined) ?? "").trim() });
  }
  return items;
}

// Where a new chat came from: the referral code and the traffic source. They
// belong to the start of a chat only, so with a chat id they are refused.
type Origin = Pick<ChatRequest, "referralCode" | "trafficSource">;
function readOrigin(body: Record<string, unknown>, intakeSessionId: string | null): Origin | null {
  const { referralCode = null, trafficSource = null } = body;
  if (intakeSessionId && (referralCode !== null || trafficSource !== null)) return null;
  if (referralCode !== null && (typeof referralCode !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(referralCode))) return null;
  const source = trafficSource === null ? null : readFlat(trafficSource, 10, (x) => typeof x === "string" && x.length <= 200);
  return trafficSource !== null && !source ? null : { referralCode, trafficSource: source };
}

export function parseChat(body: unknown): ChatRequest | null {
  const allowed = ["intakeSessionId", "message", "answers", "budget", "recommendations", "referralCode", "trafficSource", "consent", "turnstileToken"];
  if (!isObject(body) || !onlyKeys(body, allowed)) return null;
  const turnstileToken = readToken(body.turnstileToken);
  const intakeSessionId = body.intakeSessionId === undefined ? null : readUuid(body.intakeSessionId);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!turnstileToken || (body.intakeSessionId !== undefined && !intakeSessionId)) return null;
  if (message.length < 1 || message.length > MAX_MESSAGE) return null;

  const consent = body.consent ?? null;
  if (consent !== null && !isNoticeVersion(consent)) return null;

  const answers = body.answers === undefined ? null
    : readFlat(body.answers, 30, (x) => typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.length <= 500));
  const origin = readOrigin(body, intakeSessionId);
  const budget = body.budget === undefined ? null : readBudget(body.budget);
  const recommendations = body.recommendations === undefined ? null : readItems(body.recommendations);
  if ((body.answers !== undefined && !answers) || budget === undefined || recommendations === undefined || !origin) return null;
  return { intakeSessionId, message, answers, budget, recommendations, ...origin, consent, turnstileToken };
}

// What the site sends to POST /api/intake/book: the time the visitor picked
// for the free call, and who they are. Without a chat (the "Book a call"
// button), intakeSessionId is left out and a chat is started for them.
export type BookBody = Origin & { intakeSessionId: string | null; start: string; name: string; email: string; timeZone: string; turnstileToken: string };

export function parseBook(body: unknown): BookBody | null {
  if (!isObject(body) || !onlyKeys(body, ["intakeSessionId", "start", "name", "email", "timeZone", "referralCode", "trafficSource", "turnstileToken"])) return null;
  const intakeSessionId = body.intakeSessionId === undefined ? null : readUuid(body.intakeSessionId);
  const origin = readOrigin(body, intakeSessionId);
  const start = readStart(body.start);
  const name = readPersonName(body.name);
  const email = readEmail(body.email);
  const timeZone = readTimeZone(body.timeZone);
  const turnstileToken = readToken(body.turnstileToken);
  if ((body.intakeSessionId !== undefined && !intakeSessionId) || !origin) return null;
  if (!start || !name || !email || !timeZone || !turnstileToken) return null;
  return { intakeSessionId, ...origin, start, name, email, timeZone, turnstileToken };
}

// What the site sends to POST /api/intake/session: they want a paid Strategy
// Session. The rest is asked on the page they go to. Older copies of the site
// also send what they asked already (a time, who and where, and "agreed"):
// the page then starts filled in.
export type SessionBody = Origin & {
  intakeSessionId: string | null; place: "remote" | "onsite" | null; address: string | null;
  start: string | null; name: string | null; email: string | null; timeZone: string | null; turnstileToken: string;
};

export function parseSession(body: unknown): SessionBody | null {
  if (!isObject(body) || !onlyKeys(body, ["intakeSessionId", "place", "address", "agreed", "start", "name", "email", "timeZone", "referralCode", "trafficSource", "turnstileToken"])) return null;
  const intakeSessionId = body.intakeSessionId === undefined ? null : readUuid(body.intakeSessionId);
  const origin = readOrigin(body, intakeSessionId);
  const turnstileToken = readToken(body.turnstileToken);
  if ((body.intakeSessionId !== undefined && !intakeSessionId) || !origin || !turnstileToken) return null;
  const place = body.place === "remote" || body.place === "onsite" ? body.place : null;
  const given = { address: readLine(body.address, 5, 300), start: readStart(body.start), name: readPersonName(body.name), email: readEmail(body.email), timeZone: readTimeZone(body.timeZone) };
  // Left out is fine, wrong is not. An address belongs to an onsite session.
  if ((body.place !== undefined && !place) || (given.address && place !== "onsite")) return null;
  for (const [key, value] of Object.entries(given)) if (body[key] !== undefined && value === null) return null;
  return { intakeSessionId, ...origin, place, ...given, turnstileToken };
}

// What the site sends to POST /api/intake/buy: the service, and who signs.
export type BuyBody = {
  intakeSessionId: string; offer: string; name: string; title: string; email: string;
  company: string; entity: string; address: string; turnstileToken: string;
};

export function parseBuy(body: unknown): BuyBody | null {
  if (!isObject(body) || !onlyKeys(body, ["intakeSessionId", "offer", "name", "title", "email", "company", "entity", "address", "turnstileToken"])) return null;
  const intakeSessionId = readUuid(body.intakeSessionId);
  const offer = typeof body.offer === "string" && /^[a-z][a-z0-9_]{1,59}$/.test(body.offer) ? body.offer : null;
  const name = readLine(body.name, 1, 100);
  const title = readLine(body.title, 1, 100);
  const email = readEmail(body.email);
  const company = readLine(body.company, 1, 200);
  const entity = readLine(body.entity, 2, 100);
  const address = readLine(body.address, 5, 300);
  const turnstileToken = readToken(body.turnstileToken);
  if (!intakeSessionId || !offer || !name || !title || !email || !company || !entity || !address || !turnstileToken) return null;
  return { intakeSessionId, offer, name, title, email, company, entity, address, turnstileToken };
}

// What the site sends to POST /api/intake/order: who is ordering, the total
// they saw, and the words next to the box they ticked. The company details are
// left out (all four) for an order the team prices first.
export type OrderBody = {
  intakeSessionId: string; totalCents: number; name: string; email: string;
  title: string | null; company: string | null; entity: string | null; address: string | null; turnstileToken: string;
  bots: string[] | null; // the bots they ticked for a Command Center; null: as the chat has them
};

export function parseOrder(body: unknown): OrderBody | null {
  if (!isObject(body) || !onlyKeys(body, ["intakeSessionId", "totalCents", "name", "email", "title", "company", "entity", "address", "bots", "turnstileToken"])) return null;
  const bots = body.bots ?? null;
  if (bots !== null && !(Array.isArray(bots) && bots.length <= 100 && bots.every((b) => typeof b === "string" && b.length <= 120))) return null;
  const intakeSessionId = readUuid(body.intakeSessionId);
  const totalCents = typeof body.totalCents === "number" && Number.isSafeInteger(body.totalCents) && body.totalCents >= 0 ? body.totalCents : null;
  const optional = (v: unknown, min: number, max: number) => (v === undefined || v === null ? { ok: true, value: null } : { ok: readLine(v, min, max) !== null, value: readLine(v, min, max) });
  // Compared with our own wording as it is, so it may hold any character.
  const name = readLine(body.name, 1, 100);
  const email = readEmail(body.email);
  const [title, company, entity, address] = [optional(body.title, 1, 100), optional(body.company, 1, 200), optional(body.entity, 2, 100), optional(body.address, 5, 300)];
  const turnstileToken = readToken(body.turnstileToken);
  if (!intakeSessionId || totalCents === null || !name || !email || !turnstileToken) return null;
  if (![title, company, entity, address].every((f) => f.ok)) return null;
  return { intakeSessionId, totalCents, name, email, title: title.value, company: company.value, entity: entity.value, address: address.value, bots, turnstileToken };
}

// What the site sends to POST /api/intake/contact: who to get in touch with.
export type ContactBody = { intakeSessionId: string; name: string; email: string; phone: string | null; turnstileToken: string };

export function parseContact(body: unknown): ContactBody | null {
  if (!isObject(body) || !onlyKeys(body, ["intakeSessionId", "name", "email", "phone", "turnstileToken"])) return null;
  const intakeSessionId = readUuid(body.intakeSessionId);
  const name = readPersonName(body.name);
  const email = readEmail(body.email);
  const phone = body.phone === undefined ? null : readPhone(body.phone);
  const turnstileToken = readToken(body.turnstileToken);
  if (!intakeSessionId || !name || !email || (body.phone !== undefined && !phone) || !turnstileToken) return null;
  return { intakeSessionId, name, email, phone, turnstileToken };
}

// A phone number as people write it: digits, spaces and ()+-./x, 7 to 30 characters.
export function readPhone(v: unknown): string | null {
  const phone = typeof v === "string" ? v.trim() : "";
  return /^[0-9 ()+\-./x]{7,30}$/i.test(phone) && (phone.match(/\d/g)?.length ?? 0) >= 7 ? phone : null;
}

// Text on one line, between two lengths. These lines go into agreements, so
// characters that could change how a document is laid out are refused.
export function readLine(v: unknown, min: number, max: number): string | null {
  const line = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return line.length >= min && line.length <= max && !/[<>{}[\]*_`|\\\p{Cc}]/u.test(line) ? line : null;
}

// A name of 1 to 100 characters, on one line.
export function readPersonName(v: unknown): string | null {
  const name = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return name.length >= 1 && name.length <= 100 ? name : null;
}

// One of the times the portal offered, always as "2027-01-05T15:00:00.000Z".
export function readStart(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T[\d:.]{5,12}Z$/.test(v)) return null;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

// A real time zone name such as "America/Chicago".
export function readTimeZone(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 60) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: v }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
