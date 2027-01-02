// What the agreement of an order says it delivers, and when. Always from this
// file and the price list, never from the AI or from what someone typed.
// Pure: tests/orders.test.ts.
import type { OrderLine, OrderOffer, Reason } from "./order";
import type { OrderSettings } from "./settings";

const MCC_BOTH = [
  "The exact list of bots, agreed in writing at kickoff before the build starts",
  "Setup in the Client's own accounts, with a walk-through for the people who will use it",
];
const BUILDS: Record<string, string[]> = {
  mcc_starter: ["Up to 5 AI agent bots for the Client's core jobs, with their instructions, skills and routines, and the automations they run", ...MCC_BOTH],
  mcc_full: ["AI agent bots for the whole business, as many as it needs within reason (usually up to about 20), with their instructions, skills and routines, and the automations they run", ...MCC_BOTH],
};
const starts = (lines: OrderLine[], ...prefixes: string[]) => lines.some((l) => prefixes.some((p) => l.offer.startsWith(p)));

// What is being built, in order, for the buyer to know before paying.
export const STEPS = ["Planning: we go over your order with you and agree the details", "Building", "Testing", "Walkthrough: we show you and your team how it works"];

// "How long does it take?", as lines. Shown before they pay and written into the agreement.
export function deliveryLines(lines: OrderLine[], s: OrderSettings): string[] {
  const out: string[] = [];
  const ready = (name: string, days: number) => `${name}: ready within ${days} business days, once your payment clears and we have what we need from you.`;
  if (starts(lines, "mcc_starter")) out.push(ready("MioDio Command Center Starter", s.starterDays));
  if (starts(lines, "mcc_full")) out.push(ready("MioDio Command Center Full", s.fullDays));
  if (lines.some((l) => l.offer !== "mcc_starter" && l.offer !== "mcc_full")) {
    out.push(`${out.length ? "Everything else" : "Your order"}: building takes time, so we agree the delivery date with you in writing before the work starts, once your payment clears.`);
  }
  if (s.busyNote) out.push(s.busyNote);
  return out;
}

// The same for the chat's AI, which does not know yet what they will order.
export const allDelivery = (s: OrderSettings): string[] =>
  deliveryLines(["mcc_starter", "mcc_full", "other"].map((offer) => ({ offer, name: "", quantity: 1, unitCents: 0, totalCents: 0 })), s);

export function orderWords(lines: OrderLine[], offers: OrderOffer[], s: OrderSettings) {
  const about = new Map(offers.map((o) => [o.key, o.description ?? ""]));
  const build = starts(lines, "mcc_starter", "mcc_full", "fiber_", "software_small");
  return {
    purpose: "Deliver the services in this order, so the Client can hand over repeating work and run the business with less busywork.",
    deliverables: [
      ...lines.flatMap((l) => BUILDS[l.offer] ?? [`${l.quantity > 1 ? `${l.quantity} x ` : ""}${l.name}: ${about.get(l.offer)}`]),
      ...(build ? ["Free checkups for the first month after hand-off"] : []),
    ].join("\n"),
    timeline: [...deliveryLines(lines, s), ...(build ? ["Steps: planning, building, testing and a walkthrough."] : [])].join("\n"),
    notIncluded: s.notIncluded, confirmations: s.confirmations, signNote: s.signNote,
  };
}

// Why an order goes to the team first, in words for the customer.
export const REASON_WORDS: Record<Reason, string> = {
  unlisted: "Part of this isn't on our price list, so the team will price it for you.",
  over_total: "It's a bigger order, so the team checks it with you first.",
  over_limit: "It's larger than our standard sizes, so the team will price it for you.",
  protected_data: "It involves protected data, such as medical records or card numbers, so the team needs to look at it first.",
  store_app: "An app for the Apple or Google store is priced by the team.",
  replaces_system: "Replacing an existing system is priced by the team.",
  no_official_connection: "One of the apps may have no official way to connect, so the team checks that first.",
  rush_or_discount: "The team looks at a rush date or a special price first.",
  two_sizes: "You only need one size of the Command Center, so the team will help you pick.",
  needs_small_app: "These parts are added to a small app, so the team will check what they'd be added to.",
  needs_fiber: "An extra app is added to an AI Fiber, so the team will check which one.",
  needs_starter: "The upgrade is for a Command Center Starter we built for you, so the team will check yours.",
  needs_earlier_build: "A small change is for something we built for you, so the team will check what it's for.",
};
