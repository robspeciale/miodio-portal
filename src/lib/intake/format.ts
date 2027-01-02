// The Intake Chat's answer format: what the model is told to write, and how
// the portal reads it back.
//
// The model writes its reply to the visitor as plain text, then ONE fenced
// JSON block with the structured part (recommendations, budget, and two
// flags). This file:
//   * builds the fixed instructions (the editable fit rules from ai_prompts,
//     then the offer catalog, then the answer format), always in the same
//     order so providers can cache them between replies;
//   * splits an answer into the visible reply and the JSON block;
//   * checks the JSON strictly: unknown offer keys are dropped, the budget is
//     turned into whole cents, and nothing else gets through;
//   * runs the price guard over everything the visitor will see.
// Pure (no database, no network), so it is easy to test: tests/intake-chat.test.ts.
import { SAY_YOU_ARE_AI } from "../ai/honesty";
import { checkPrices, findAmounts, type PriceCheck } from "../ai/price-guard";
import { orderCents, readOrder, type OrderDraft, type BotOption, type OrderOffer, type OrderView } from "../orders/order";
import { readPlanCard, type PlanCard } from "./plan-card";

// One active offer from the catalog (public.offers), as the chat needs it.
export type OfferInfo = {
  key: string;
  name: string;
  description: string | null;
  pricing: "listed" | "quoted";
  // The price a buyer pays today (the founding price while set); null for quoted offers.
  priceCents: number | null;
  foundingNote?: string | null; // said word for word while the founding price lasts
  // Every listed figure of this offer (list and founding), for the price guard.
  allowedCents: number[];
};

// One line of a Live plan, in the shape live_plans has always stored.
export type PlanItem = { offer: string; reason: string };

// The structured part of one chat answer, after checking.
export type ChatData = {
  recommendations: PlanItem[] | null; // null: the answer did not (re)state them
  alternatives: PlanItem[] | null;
  budget: { lowCents: number; highCents: number | null } | null;
  askBudget: boolean;
  offerBooking: boolean; // show the open times for the free Clarity Call
  plan: PlanCard | null; // "Your plan", once the visitor likes the recommendation
  order: OrderDraft | null; // what they would buy, from the price list
  soFar: unknown; // news for the live card beside the chat, checked by updateSoFar (so-far.ts)
};

const MAX_ITEMS = 4; // at most 4 recommendations (and 4 alternatives) per plan
const MAX_REASON = 300; // characters in one reason
const MAX_BUDGET_DOLLARS = 10_000_000; // ten million: far above any real budget

// "$2,500" for 250000 cents; "$2,500.50" when there are cents.
export function money(cents: number): string {
  const opts = cents % 100 === 0 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2 };
  return `$${(cents / 100).toLocaleString("en-US", opts)}`;
}

// What an onsite Strategy Session costs in all: the session plus the onsite
// extra, two lines in the catalog. Null when either is missing.
export function onsiteCents(offers: OfferInfo[]): number | null {
  const [session, extra] = ["clarity_onsite", "onsite_travel"].map((key) => offers.find((o) => o.key === key)?.priceCents ?? null);
  return session !== null && extra !== null ? session + extra : null;
}

// The part of the instructions that lists the offers. Listed offers carry
// their price; quoted ones say plainly that the team quotes them. This is
// the ONLY place the model learns any price (Build spec, "No AI price for
// quoted offers": AI features receive prices only for listed offers).
// priced: a PRICE LIST follows, so a service without one price is added up from it.
export function catalogText(offers: OfferInfo[], priced = false): string {
  const onsite = onsiteCents(offers);
  // The onsite extra is part of the onsite session's price, not a thing to sell.
  const lines = offers.filter((o) => onsite === null || o.key !== "onsite_travel").map((o) => {
    const cents = o.key === "clarity_onsite" && onsite !== null ? onsite : o.priceCents;
    const price = o.pricing === "listed" && cents !== null
      ? o.foundingNote ?? `Listed price: ${money(cents)}.`
      : priced ? "Priced by what goes into it: see the PRICE LIST."
      : "Quoted by the team after a Strategy Session: never give a price.";
    return `- ${o.key}: ${o.name}. ${o.description ?? ""} ${price}`.replace(/\s+/g, " ").trim();
  });
  return ["OFFER CATALOG (use these keys in the JSON block)", ...lines].join("\n");
}

// The price list, for putting an order together (src/lib/orders). Only given
// when people can order right now.
export function priceListText(list: OrderOffer[], delivery: string[], bots: BotOption[] = []): string {
  return [
    "PRICE LIST (use these keys in \"order\", and only there)",
    ...list.map((o) => `- ${o.key}: ${o.name}, ${money(o.unitCents)}${o.monthly ? " a month" : " each"}, at most ${o.max} in one order. ${o.foundingNote ? `${o.foundingNote} ` : ""}${o.description ?? ""}${o.spec || o.monthly ? "" : " No fixed description: the team confirms it before they can pay."}`.trim()),
    ...(bots.length ? ["STANDARD BOTS for a Command Center (use these exact names in \"bots\")", ...bots.map((b) => `- ${b.name}: ${b.description}`)] : []),
    `DELIVERY: ${delivery.join(" ")}`,
  ].join("\n");
}

// How to write an order. Added to the answer format only together with the price list.
export const ORDER_FORMAT = `The "order" part of the JSON block
"order": {"lines": [{"offer": "<price list key>", "quantity": 1}], "unlisted": ["<short words>"], "checks": ["<code>"], "bots": ["<standard bot name>"]}
- Send it in every reply that shows or changes the plan, with everything the visitor would buy, as the full current order. Leave it out otherwise. The portal adds it up, shows it with its prices and lets them buy it.
- Pick the smallest items that truly do what they asked for. MioDio Command Center is one line, mcc_starter or mcc_full. Each separate job for an AI Fiber is one Fiber. When a ready-made Fiber does exactly what they need, pick that one: they can buy it right away. Otherwise use fiber_simple, fiber_standard or fiber_advanced, which the team confirms first. Custom Software starts with software_job_tracker when a job tracker is what they need, and with software_small_app for any other app. Care plans (keys starting with care_) never go in the order: they start from the customer's portal.
- "bots": only with a Command Center: the standard bots that do the jobs they named, by their exact names, at most 5 for a Starter. They can change them before they sign. A bot they need that is not a standard one goes in "unlisted".
- "unlisted": anything they want that is not on the price list, in a few words each. Never squeeze something into an item that does not cover it.
- "checks": every code that applies, or leave it out. protected_data: medical records, card numbers or other protected data. store_app: an app for the Apple or Google store. replaces_system: it replaces an existing system or moves more than 5,000 rows. no_official_connection: one of their apps has no official way to connect. rush_or_discount: they want a rush date or a lower price. over_limit: it goes over a limit written in the price list.
- With anything in "unlisted" or "checks", the team gives the price first. Say so in one friendly sentence, and give no total in that reply.
- When you say what the order costs, use only the prices in the list, or the exact total of the order you send in the same reply. Never work out another sum.`;

// The exact answer format. Kept in code, not in the editable instruction, so
// a wording change by a superadmin can never break how the portal reads it.
export const CHAT_FORMAT = `ANSWER FORMAT (required for every reply)
First write your reply to the visitor as plain text. Everything you write outside the JSON block goes straight to the visitor, so write only the finished reply, once: no notes to yourself, no corrections, no second version. Then end with exactly one fenced JSON block, like this:
\`\`\`json
{"recommendations": [{"offer": "<catalog key>", "reason": "<one short sentence>"}], "alternatives": [{"offer": "<catalog key>", "reason": "<one short sentence>"}], "budget": {"low": 3000, "high": 6000}, "askBudget": false, "offerBooking": false, "plan": {"items": [{"offer": "<catalog key>", "does": ["<one short line>", "<one short line>"]}], "verify": ["<one short line>"]}, "soFar": {"business": "<short line>", "leak": "<short line>", "fibers": [{"name": "<short name>", "why": "<short line>"}]}}
\`\`\`
Rules for the JSON block:
- "recommendations" and "alternatives": include them only in a reply that recommends, and then give the full current list (at most 4 each). Leave them out otherwise.
- When the visitor turns the recommendation down and you do not have a new one yet, send "recommendations": [] so the old one is cleared.
- Use only keys from the offer catalog, and only the services: a Strategy Session or a Clarity Call is never listed as a recommendation. Never put a price or any amount in a reason. The visitor reads each reason on a card, so write it to them as "you" and "your", never as "he", "she", "they" or "the client".
- "budget": only once the visitor has given a comfort range, in whole US dollars as they said it ("high": null means "over the low amount").
- "askBudget": true when this reply asks for the budget comfort range.
- "plan": only in the reply that shows the visitor their plan, after they said they like the recommendation (or are ready to book or buy), and again in full if it changes. "items": the services they said yes to, each with 2 to 4 lines under "does", at most 15 words each, starting with a verb and using their own examples. "verify": 1 to 3 short lines on what the team should check with them before the work starts, such as a tool to connect or a detail still unknown. No prices, amounts or dates anywhere in it: the portal adds the listed price itself.
- "offerBooking": true when this reply shows the plan or invites them to take the next step (start now, a Strategy Session or the free Clarity Call). Their choices then appear under your reply.
- "soFar": a small card beside the chat, titled "Your plan", that fills in while they talk. Send it from your first reply on, whenever you learn something for it, with only the parts that changed. It is your notes in their words, not a recommendation, so fill it in even while it is too early to recommend, and do not mention the card in your reply. Stop sending it once you have recommended.
  - "business": what they do and how big they are, at most 10 words, such as "Plumbing company, 6 people". Only what they told you.
  - "leak": the one problem that costs them most so far, at most 10 words, such as "Missed calls while on a job".
  - "fibers": automations we could build for a problem they told you about, the full current list each time, best first, at most 4. "name": what it does, at most 9 words, such as "Missed call, friendly text back right away". "why": the reason in their terms, at most 10 words, written to them as "you". The card calls these AI Fibers, so leave "fibers" out until they have told you whether they use AI, and which one and through what if they do; send [] once another service fits them better. No prices or amounts anywhere in "soFar".
- The JSON block is never shown to the visitor as it is.`;

// The full fixed instructions for the Intake Chat.
export function chatInstructions(fitRules: string, offers: OfferInfo[], list: OrderOffer[] = [], delivery: string[] = [], bots: BotOption[] = []): string {
  const order = list.length ? [priceListText(list, delivery, bots)] : [];
  return [fitRules.trim(), SAY_YOU_ARE_AI, catalogText(offers, list.length > 0), ...order, CHAT_FORMAT, ...(list.length ? [ORDER_FORMAT] : [])].join("\n\n");
}

// Now and then the model writes a note to itself before the real reply, such
// as "Let's keep the recommendation clean, crisp, and under 75 words" (seen
// once in nine test chats, 2026-12-31). These patterns only fit planning: a
// sentence about what AI Fibers write ("each customer reply, under 50 words")
// belongs to the real reply and stays.
const SELF_NOTE = [
  /\blet['’]s keep (?:the|this|my) (?:reply|recommendation|answer)\b/i,
  /^(?:let['’]s|I should|I need to|I must|we need to)\b.*\b(?:recommendation|reply|answer)\b.*\b(?:under|within|at most|up to) \d+ words\b/i,
  /\b(?:JSON block|catalog key)\b/i,
];

// The reply without such notes. The finished reply comes after them, so
// everything up to and including the last note goes. Nothing left means the
// answer had no real reply, and the chat asks the model again (chat.ts).
export function withoutSelfNotes(reply: string): string {
  const parts = reply.split(/\n\s*\n/);
  const last = parts.findLastIndex((part) => SELF_NOTE.some((note) => note.test(part)));
  return last === -1 ? reply : parts.slice(last + 1).join("\n\n").trim();
}

// Splits an answer into the visible reply and the parsed JSON block (the
// LAST fenced block in the answer). json is null when there is no block or
// it is not valid JSON; the reply is then the whole text.
export function splitAnswer(text: string): { reply: string; json: unknown } {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  const last = blocks.at(-1);
  if (!last || last.index === undefined) {
    // A data block that was opened but never closed (the reply was cut off):
    // drop it so the visitor never sees raw JSON. No plan comes from it.
    const open = text.search(/```(?:json)?/i);
    return { reply: withoutSelfNotes((open === -1 ? text : text.slice(0, open)).trim()), json: null };
  }
  const reply = withoutSelfNotes((text.slice(0, last.index) + text.slice(last.index + last[0].length)).trim());
  try {
    return { reply, json: JSON.parse(last[1]) };
  } catch {
    return { reply, json: null };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A list of {offer, reason}: only active catalog keys, each once, at most 4.
// Anything else is dropped quietly (the visitor still gets the reply).
export function readPlanItems(value: unknown, offerKeys: Set<string>): PlanItem[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const items: PlanItem[] = [];
  for (const v of value) {
    if (!isObject(v) || typeof v.offer !== "string" || !offerKeys.has(v.offer) || seen.has(v.offer)) continue;
    seen.add(v.offer);
    const reason = typeof v.reason === "string" ? v.reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON) : "";
    items.push({ offer: v.offer, reason });
    if (items.length === MAX_ITEMS) break;
  }
  return items;
}

// The budget comfort range, from whole dollars to whole cents. Null when
// missing or not a sensible range.
export function readBudget(value: unknown): ChatData["budget"] {
  if (!isObject(value)) return null;
  const dollars = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_BUDGET_DOLLARS ? Math.round(v) : null;
  const low = dollars(value.low);
  const high = value.high === null || value.high === undefined ? null : dollars(value.high);
  if (low === null || (value.high !== null && value.high !== undefined && high === null)) return null;
  if (high !== null && high <= low) return null;
  return { lowCents: low * 100, highCents: high === null ? null : high * 100 };
}

// The whole structured part. A missing or broken block gives "nothing new".
export function readChatData(json: unknown, offers: OfferInfo[], list: OrderOffer[] = []): ChatData {
  const keys = new Set(offers.map((o) => o.key));
  const v = isObject(json) ? json : {};
  return {
    recommendations: readPlanItems(v.recommendations, keys),
    alternatives: readPlanItems(v.alternatives, keys),
    budget: readBudget(v.budget),
    askBudget: v.askBudget === true,
    offerBooking: v.offerBooking === true,
    plan: readPlanCard(v.plan, offers),
    order: readOrder(v.order, list),
    soFar: v.soFar,
  };
}

// Everything the visitor will see from one answer: the reply and every reason.
export function visibleText(reply: string, data: ChatData): string {
  const reasons = [...(data.recommendations ?? []), ...(data.alternatives ?? [])].map((i) => i.reason);
  return [reply, ...reasons].join("\n");
}

// Every listed figure in the catalog: the only prices the AI may state.
export function listedCents(offers: OfferInfo[]): number[] {
  const onsite = onsiteCents(offers);
  return [...offers.flatMap((o) => (o.pricing === "listed" ? o.allowedCents : [])), ...(onsite === null ? [] : [onsite])];
}

// The price guard over one answer (src/lib/ai/price-guard.ts). With a price
// list, its prices may be said too, and what the order on screen adds up to.
export function priceCheck(
  reply: string, data: ChatData, offers: OfferInfo[], personText: string, list: OrderOffer[] = [], order: OrderView | null = null,
): PriceCheck {
  const allowed = [...listedCents(offers), ...list.map((o) => o.unitCents), ...(order ? orderCents(order) : [])];
  return checkPrices(visibleText(reply, data), allowed, personText, { ownMath: true });
}

// The last safety step on the plan, run on every answer that is kept:
//   * a QUOTED offer's reason never carries any dollar amount at all (not
//     even a listed one, which would read as its price);
//   * a listed offer's reason must pass the price guard.
// A reason that fails is emptied; the offer itself stays on the plan.
export function cleanReasons(items: PlanItem[] | null, offers: OfferInfo[], personText: string): PlanItem[] | null {
  if (!items) return null;
  const byKey = new Map(offers.map((o) => [o.key, o]));
  return items.map((item) => {
    const offer = byKey.get(item.offer);
    const bad = offer?.pricing === "quoted"
      ? findAmounts(item.reason).length > 0
      : !checkPrices(item.reason, listedCents(offers), personText).ok;
    return bad ? { offer: item.offer, reason: "" } : item;
  });
}
