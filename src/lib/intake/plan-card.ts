// "Your plan": the short breakdown the chat shows once the visitor likes the
// recommendation (Rob, 2026-12-23). The AI writes only the plain lines; the
// portal adds each service's name and, for Command Center alone, its listed
// price from the catalog. The AI can never put an amount on it.
// Pure (no database, no network): tests/plan-review.test.ts.
import { findAmounts } from "../ai/price-guard";
import type { OfferInfo } from "./format";

export type PlanCardItem = {
  offer: string; // catalog key
  name: string;
  does: string[]; // what it will do for this visitor, one short line each
  listedPriceCents?: number; // only on offers with a listed price
};
export type PlanCard = {
  items: PlanCardItem[];
  verify: string[]; // what a team member will check on the call
};

const MAX_ITEMS = 3;
const MAX_LINES = 5;
const MAX_CHARS = 160;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Short, clean lines. A line that names any amount of money is dropped:
// the only price on the card is the one the portal adds itself.
function readLines(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter((x) => x.length > 0 && x.length <= MAX_CHARS && findAmounts(x).length === 0)
    .slice(0, MAX_LINES);
}

// The "plan" part of the AI's data block, checked. Unknown offers and empty
// services are dropped; null when nothing usable is left.
export function readPlanCard(value: unknown, offers: OfferInfo[]): PlanCard | null {
  if (!isObject(value) || !Array.isArray(value.items)) return null;
  const byKey = new Map(offers.map((o) => [o.key, o]));
  const items: PlanCardItem[] = [];
  for (const v of value.items) {
    if (!isObject(v) || typeof v.offer !== "string") continue;
    const offer = byKey.get(v.offer);
    const does = readLines(v.does);
    if (!offer || !does.length || items.some((i) => i.offer === offer.key)) continue;
    items.push({
      offer: offer.key, name: offer.name, does,
      ...(offer.pricing === "listed" && offer.priceCents !== null ? { listedPriceCents: offer.priceCents } : {}),
    });
    if (items.length === MAX_ITEMS) break;
  }
  return items.length ? { items, verify: readLines(value.verify).slice(0, 3) } : null;
}

// The card in words, for the AI's own memory of what the visitor saw.
export function planCardText(card: PlanCard): string {
  return card.items.map((i) => `${i.name}: ${i.does.join("; ")}`).join(" | ");
}
