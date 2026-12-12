// Strict check of what the site's chat sends to POST /api/intake/chat.
// Same rules as the capture routes (src/lib/capture/validate.ts): unknown
// fields are refused, every text has a shape and a maximum length, and a
// refusal is one generic 400. The exact contract: docs/intake-chat-api.md.
import { isObject, onlyKeys, readToken, readUuid } from "../capture/validate";
import type { PlanItem } from "./format";

export type ChatRequest = {
  intakeSessionId: string | null; // null: start a new chat
  message: string;
  answers: Record<string, string | number | boolean> | null; // the scripted chat's saved answers
  budget: { lowCents: number; highCents: number | null } | null; // from the site's budget buttons
  recommendations: PlanItem[] | null; // the scripted chat's cards (used in scripted mode only)
  referralCode: string | null; // ?ref= from the link (only when starting)
  trafficSource: Record<string, string> | null; // utm_* and the referring page (only when starting)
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

export function parseChat(body: unknown): ChatRequest | null {
  const allowed = ["intakeSessionId", "message", "answers", "budget", "recommendations", "referralCode", "trafficSource", "turnstileToken"];
  if (!isObject(body) || !onlyKeys(body, allowed)) return null;
  const turnstileToken = readToken(body.turnstileToken);
  const intakeSessionId = body.intakeSessionId === undefined ? null : readUuid(body.intakeSessionId);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!turnstileToken || (body.intakeSessionId !== undefined && !intakeSessionId)) return null;
  if (message.length < 1 || message.length > MAX_MESSAGE) return null;

  const answers = body.answers === undefined ? null
    : readFlat(body.answers, 30, (x) => typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.length <= 500));
  const trafficSource = body.trafficSource === undefined ? null
    : readFlat(body.trafficSource, 10, (x) => typeof x === "string" && x.length <= 200);
  const budget = body.budget === undefined ? null : readBudget(body.budget);
  const recommendations = body.recommendations === undefined ? null : readItems(body.recommendations);
  const referralCode = body.referralCode === undefined ? null
    : typeof body.referralCode === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.referralCode) ? body.referralCode : undefined;
  if ((body.answers !== undefined && !answers) || (body.trafficSource !== undefined && !trafficSource)
      || budget === undefined || recommendations === undefined || referralCode === undefined) {
    return null;
  }
  // The referral and traffic source belong to the start of a chat only.
  if (intakeSessionId && (referralCode || trafficSource)) return null;
  return { intakeSessionId, message, answers, budget, recommendations, referralCode, trafficSource, turnstileToken };
}
