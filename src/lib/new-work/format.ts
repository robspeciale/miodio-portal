// The new-work answer formats: what the two AI jobs are told to write, and
// how the portal reads their answers back. Pure (no database, no network),
// so it is easy to test: tests/new-work.test.ts.
//
//   new_work_interview  the AI interviews the client one question at a time
//                       and keeps a draft scope current. Its answer is the
//                       reply to the client, then one fenced JSON block with
//                       the scope.
//   quote_draft         the AI turns a sent request into quote lines for the
//                       team. Its answer is one fenced JSON block: title,
//                       scope text and lines WITHOUT prices.
//
// The fixed instructions are always built in the same order (the editable
// words from ai_prompts, then the catalog, then the answer format), so the
// providers can cache them between turns.
//
// Prices: neither job is ever given a price. The catalog text lists offers
// by key, name and description only, and says plainly that the team prices
// everything. The price guard then checks every amount in what is shown or
// saved (src/lib/ai/price-guard.ts).
import { checkPrices, findAmounts, type PriceCheck } from "../ai/price-guard";
import { SAY_YOU_ARE_AI } from "../ai/honesty";
import { splitAnswer } from "../intake/format";

export { splitAnswer };

// One active offer from the catalog (public.offers), as these jobs need it.
export type OfferInfo = {
  key: string;
  name: string;
  description: string | null;
  pricing: "listed" | "quoted";
  // Every listed figure of this offer (list and founding), for the price
  // guard on quote drafts only. Empty for quoted offers.
  allowedCents: number[];
};

// The draft scope the client sees beside the chat (new_work_requests.scope).
// Every part is optional text; offer is a catalog key. Never a price.
export const SCOPE_KEYS = ["title", "summary", "task", "tools", "volume", "deadline", "offer", "offer_reason"] as const;
export type ScopeKey = (typeof SCOPE_KEYS)[number];
export type Scope = Partial<Record<ScopeKey, string>>;

// The four questions the interview covers. The form shown while the AI is
// paused asks exactly these (plus a short title).
export const QUESTION_KEYS = ["task", "tools", "volume", "deadline"] as const;

const MAX_FIELD = 2000;   // characters in one scope part (the database allows 2000)
const MAX_TITLE = 120;
const MAX_LINES = 10;     // quote lines one AI draft may propose

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[ \t]+/g, " ").trim().slice(0, max) : "");

// The catalog for both jobs: keys, names and descriptions, NO prices.
export function catalogText(offers: OfferInfo[]): string {
  const lines = offers.map((o) => `- ${o.key}: ${o.name}. ${o.description ?? ""}`.replace(/\s+/g, " ").trim());
  return ["OFFER CATALOG (use these keys in the JSON block; the team prices every offer, so never state a price)", ...lines].join("\n");
}

// ---------------------------------------------------------------------
// The interview
// ---------------------------------------------------------------------

// Kept in code, not in the editable instruction, so a wording change by a
// superadmin can never break how the portal reads the answer.
export const INTERVIEW_FORMAT = `ANSWER FORMAT (required for every reply)
First write your reply to the client as plain text (one short question, or the note that the scope is ready). Then end with exactly one fenced JSON block, like this:
\`\`\`json
{"scope": {"title": "<short name>", "summary": "<one or two sentences>", "task": "<what should happen>", "tools": "<apps and systems>", "volume": "<how often, how many>", "deadline": "<when>", "offer": "<catalog key>", "offer_reason": "<one short sentence>"}, "ready": false}
\`\`\`
Rules for the JSON block:
- "scope": the whole current draft scope. Use an empty string for any part still unknown. Never put a price or any amount the client did not type.
- "offer": one key from the offer catalog, or an empty string.
- "ready": true once the task, tools, volume and deadline are all clear.
- The JSON block is never shown to the client.`;

export function interviewInstructions(rules: string, offers: OfferInfo[]): string {
  return `${rules.trim()}\n\n${SAY_YOU_ARE_AI}\n\n${catalogText(offers)}\n\n${INTERVIEW_FORMAT}`;
}

// Reads a scope object strictly: known keys only, short text, an offer that
// is in the catalog. Empty parts are left out.
export function readScope(value: unknown, offers: OfferInfo[]): Scope {
  if (!isObject(value)) return {};
  const keys = new Set(offers.map((o) => o.key));
  const out: Scope = {};
  for (const key of SCOPE_KEYS) {
    const text = clean(value[key], key === "title" ? MAX_TITLE : MAX_FIELD);
    if (!text) continue;
    if (key === "offer" && !keys.has(text)) continue;
    out[key] = text;
  }
  // A reason without an offer means nothing.
  if (!out.offer) delete out.offer_reason;
  return out;
}

export type InterviewData = { scope: Scope; ready: boolean };

export function readInterview(json: unknown, offers: OfferInfo[]): InterviewData {
  const v = isObject(json) ? json : {};
  return { scope: readScope(v.scope, offers), ready: v.ready === true };
}

// The new scope over the old one: a part the AI filled replaces the old
// one; a part it left empty keeps what was there.
export function mergeScope(old: Scope, next: Scope): Scope {
  const out: Scope = { ...old, ...next };
  if (next.offer && !next.offer_reason) delete out.offer_reason;
  return out;
}

// The interview's price guard. The client NEVER sees a price here, so no
// catalog price is allowed: only an amount the client typed themselves.
export function interviewPriceCheck(reply: string, scope: Scope, personText: string): PriceCheck {
  return checkPrices([reply, ...Object.values(scope)].join("\n"), [], personText);
}

// Drops the scope parts that fail the guard (each is checked on its own),
// so the rest of the scope still shows.
export function safeScope(scope: Scope, personText: string): Scope {
  const out: Scope = {};
  for (const key of SCOPE_KEYS) {
    const text = scope[key];
    if (text && checkPrices(text, [], personText).ok) out[key] = text;
  }
  if (!out.offer) delete out.offer_reason;
  return out;
}

// ---------------------------------------------------------------------
// The quote draft
// ---------------------------------------------------------------------

export const QUOTE_FORMAT = `ANSWER FORMAT (required)
Answer with exactly one fenced JSON block and nothing else, like this:
\`\`\`json
{"title": "<short name>", "scope": "<the scope of work, plain text, may use short lines>", "items": [{"offer": "<catalog key>", "description": "<one sentence>", "quantity": 1}]}
\`\`\`
Rules: never include a price, rate or any amount in the title, the scope or a line. At most ${MAX_LINES} lines. Use only keys from the offer catalog.`;

export function quoteInstructions(rules: string, offers: OfferInfo[]): string {
  return `${rules.trim()}\n\n${catalogText(offers)}\n\n${QUOTE_FORMAT}`;
}

// One quote line as the AI proposes it (no price: the database refuses a
// price on a quoted line of an AI draft, and fills listed ones itself).
export type DraftLine = { offer: string; description: string; quantity: number };
export type QuoteDraft = { title: string; scope: string; items: DraftLine[] };

export function readQuoteDraft(json: unknown, offers: OfferInfo[]): QuoteDraft {
  const v = isObject(json) ? json : {};
  const keys = new Set(offers.map((o) => o.key));
  const items: DraftLine[] = [];
  for (const line of Array.isArray(v.items) ? v.items : []) {
    if (!isObject(line) || typeof line.offer !== "string" || !keys.has(line.offer)) continue;
    const q = typeof line.quantity === "number" && Number.isInteger(line.quantity) ? line.quantity : 1;
    items.push({ offer: line.offer, description: clean(line.description, MAX_FIELD), quantity: Math.min(Math.max(q, 1), 1000) });
    if (items.length === MAX_LINES) break;
  }
  return { title: clean(v.title, 200), scope: clean(v.scope, 20000), items };
}

// Every listed figure in the catalog (list and founding prices).
export const listedCents = (offers: OfferInfo[]) => offers.flatMap((o) => (o.pricing === "listed" ? o.allowedCents : []));

// The quote draft's price guard over everything saved: title, scope and
// every line. Listed catalog prices and amounts the client typed pass.
export function quotePriceCheck(draft: QuoteDraft, offers: OfferInfo[], personText: string): PriceCheck {
  const text = [draft.title, draft.scope, ...draft.items.map((i) => i.description)].join("\n");
  return checkPrices(text, listedCents(offers), personText);
}

// The last safety step on the lines: a QUOTED offer's line never carries
// any amount at all (it would read as its price); a listed one must pass
// the guard. A failing description is emptied; the line itself stays.
export function cleanLines(items: DraftLine[], offers: OfferInfo[], personText: string): DraftLine[] {
  const byKey = new Map(offers.map((o) => [o.key, o]));
  return items.map((item) => {
    const bad = byKey.get(item.offer)?.pricing === "quoted"
      ? findAmounts(item.description).length > 0
      : !checkPrices(item.description, listedCents(offers), personText).ok;
    return bad ? { ...item, description: "" } : item;
  });
}

// The request, as one message for the quote-draft job: the scope first,
// then the interview.
export type TranscriptEntry = { role: "user" | "assistant"; text: string; at?: string };
export function requestText(scope: Scope, transcript: TranscriptEntry[]): string {
  const parts = SCOPE_KEYS.filter((k) => scope[k]).map((k) => `${k}: ${scope[k]}`);
  const chat = transcript.map((e) => `${e.role === "user" ? "Client" : "Assistant"}: ${e.text}`);
  return [
    "DRAFT SCOPE", ...(parts.length ? parts : ["(empty)"]), "",
    "INTERVIEW", ...(chat.length ? chat : ["(the client used the form; no interview)"]),
  ].join("\n");
}

// Everything the client typed: amounts in it may be repeated. Pass the
// scope only when the CLIENT wrote it (the form while the AI was paused);
// an AI-written scope is never counted as the client's words.
export const personTextOf = (transcript: TranscriptEntry[], scope: Scope = {}) =>
  [...transcript.filter((e) => e.role === "user").map((e) => e.text), ...QUESTION_KEYS.map((k) => scope[k] ?? "")].join("\n");
