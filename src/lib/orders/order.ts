// The rules of an order: what may go together, what it costs, and when the
// team has to give a price first (Rob's approved price list, 2027-01-02).
// Used by the website chat and the portal, so both follow the same rules.
//
// Prices never come from the browser or the AI: they come from the offer
// catalog (public.offers). The database checks the money again when the order
// is placed (order_place, migration 20270102120000_order_anything.sql).
// Pure (no database, no network): tests/orders.test.ts.

export const ORDER_GROUPS = ["command_center", "ai_fibers", "custom_software", "care_plan", "support"] as const;
export type OrderGroup = (typeof ORDER_GROUPS)[number];

// One item of the price list.
export type OrderOffer = {
  key: string; name: string; description: string | null;
  group: OrderGroup;
  max: number; // the most of it in one order
  unitCents: number;
  foundingNote?: string | null; // "Founding price: ... starts March 31, 2027."
  monthly: boolean; // a care plan: started in the portal, never part of an order
  // Exactly what it is (offers.order_spec). Null: there is no fixed
  // description, so the team writes one before anyone can sign or pay.
  spec: { included: string[]; needs: string[] } | null;
};
// One bot of the team's standard list (Team > Settings > Bots).
export type BotOption = { name: string; description: string };
// What someone wants: read from the AI's answer or from a form.
export type OrderDraft = {
  lines: { offer: string; quantity: number }[];
  unlisted: string[]; // things they asked for that are not on the price list
  checks: Check[]; // what the AI noticed that needs a person
  bots: string[]; // the bots they picked for their Command Center, by name
};
export type OrderLine = { offer: string; name: string; quantity: number; unitCents: number; totalCents: number; foundingNote?: string };

// Things in the request that always go to the team for a price.
export const CHECKS = ["protected_data", "store_app", "replaces_system", "no_official_connection", "rush_or_discount", "over_limit"] as const;
export type Check = (typeof CHECKS)[number];
// Plus what this file finds itself.
export type Reason = Check | "unlisted" | "over_total" | "two_sizes" | "needs_small_app" | "needs_fiber" | "needs_starter" | "needs_earlier_build"
  | "needs_description" | "needs_bots";

export type OrderView = {
  lines: OrderLine[];
  totalCents: number;
  depositCents: number; // the half due now when they pay in two parts
  unlisted: string[];
  // A Command Center: the bots to pick from and the ones they picked. They
  // need at least one and at most max. Null: no bots in this order.
  bots: { max: number; options: BotOption[]; chosen: BotOption[] } | null;
  reasons: Reason[]; // empty: they can buy it right away
};
export const STARTER_BOTS = 5;
export const botsReady = (o: Pick<OrderView, "bots">): boolean => !o.bots || (o.bots.chosen.length > 0 && o.bots.chosen.length <= o.bots.max);

const MAX_UNLISTED = 5, MAX_BOTS = 100;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Reads an order from outside. An item that is not on the list is never
// dropped quietly: it becomes "unlisted", so the team looks at it.
// A bot that is not on the standard list is left out: checkOrder asks for bots.
export function readOrder(value: unknown, offers: OrderOffer[]): OrderDraft | null {
  if (!isObject(value) || !Array.isArray(value.lines)) return null;
  const known = new Set(offers.filter((o) => !o.monthly).map((o) => o.key));
  const counts = new Map<string, number>();
  const unlisted: string[] = [];
  for (const line of value.lines.slice(0, 40)) {
    if (!isObject(line) || typeof line.offer !== "string") continue;
    const quantity = line.quantity === undefined ? 1 : line.quantity;
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) return null;
    if (known.has(line.offer)) counts.set(line.offer, (counts.get(line.offer) ?? 0) + quantity);
    else unlisted.push(line.offer.replace(/_/g, " "));
  }
  for (const v of Array.isArray(value.unlisted) ? value.unlisted : []) if (typeof v === "string") unlisted.push(v);
  const words = [...new Set(unlisted.map((v) => v.replace(/\s+/g, " ").trim().slice(0, 120)).filter(Boolean))].slice(0, MAX_UNLISTED);
  const checks = CHECKS.filter((c) => Array.isArray(value.checks) && value.checks.includes(c));
  const bots = Array.isArray(value.bots) ? value.bots.filter((b): b is string => typeof b === "string" && b.length <= 120) : [];
  if (!counts.size && !words.length) return null;
  return { lines: [...counts].map(([offer, quantity]) => ({ offer, quantity })), unlisted: words, checks, bots: [...new Set(bots)].slice(0, MAX_BOTS) };
}

// Adds the order up and says whether it can be bought right away.
// owned: the catalog keys this customer already bought from us.
export function checkOrder(draft: OrderDraft, { offers, bots: options }: { offers: OrderOffer[]; bots: BotOption[] }, owned: string[], limitCents: number): OrderView {
  const count = (key: string) => draft.lines.find((l) => l.offer === key)?.quantity ?? 0;
  const has = (key: string) => count(key) > 0;
  // In catalog order, so the same order always looks the same.
  const lines = offers.filter((o) => has(o.key)).map((o) => ({
    offer: o.key, name: o.name, quantity: count(o.key), unitCents: o.unitCents, totalCents: count(o.key) * o.unitCents,
    ...(o.foundingNote && { foundingNote: o.foundingNote }),
  }));
  const totalCents = lines.reduce((sum, l) => sum + l.totalCents, 0);
  const group = (g: OrderGroup) => offers.filter((o) => o.group === g && has(o.key));

  const reasons = new Set<Reason>(draft.checks);
  if (draft.unlisted.length) reasons.add("unlisted");
  if (totalCents > limitCents) reasons.add("over_total");
  if (offers.some((o) => count(o.key) > o.max)) reasons.add("over_limit");
  // One size of the Command Center; the upgrade is for a Starter they have.
  if (["mcc_starter", "mcc_full", "mcc_upgrade"].filter(has).length > 1) reasons.add("two_sizes");
  if (has("mcc_upgrade") && !owned.includes("mcc_starter")) reasons.add("needs_starter");
  // No fixed description: the team looks at it before anyone signs or pays.
  if (offers.some((o) => has(o.key) && !o.spec)) reasons.add("needs_description");
  // Parts of an app need the app they are written for. A small app of their
  // own has no fixed description, so that order is with the team already.
  if (group("custom_software").some((o) => o.key !== "software_small_app" && o.key !== "software_job_tracker")
    && !has("software_small_app") && !has("software_job_tracker") && !owned.includes("software_job_tracker")) reasons.add("needs_small_app");
  // A Command Center lists its bots by name.
  const center = ["mcc_starter", "mcc_full", "mcc_upgrade"].some(has);
  if (center && !options.length) reasons.add("needs_bots");
  const bots = center && options.length ? {
    max: has("mcc_starter") ? Math.min(STARTER_BOTS, options.length) : options.length, options, chosen: options.filter((b) => draft.bots.includes(b.name)),
  } : null;
  // A Fiber has at most 5 apps: a Simple has room for 3 more, a Standard for 2,
  // an Advanced for none. A Fiber they already have: the team looks first.
  const room = count("fiber_simple") * 3 + count("fiber_standard") * 2;
  if (count("fiber_extra_app") > room) reasons.add(room === 0 ? "needs_fiber" : "over_limit");
  // A small change is a change to something we built.
  if (group("support").length && !owned.length) reasons.add("needs_earlier_build");

  return { lines, totalCents, depositCents: Math.round(totalCents / 2), unlisted: draft.unlisted, bots, reasons: [...reasons] };
}

// Every amount the AI may say about an order: each line, the total and the half.
export const orderCents = (o: OrderView): number[] => [...o.lines.map((l) => l.totalCents), o.totalCents, o.depositCents];

// The title on the agreement: "AI Fiber, Standard and 2 more".
export function orderTitle(lines: OrderLine[]): string {
  const [first, ...rest] = lines.map((l) => (l.quantity > 1 ? `${l.quantity} x ${l.name}` : l.name));
  return !rest.length ? first : rest.length === 1 ? `${first} and ${rest[0]}` : `${first} and ${rest.length} more`;
}
