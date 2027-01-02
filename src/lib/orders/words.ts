// What the agreement of an order says: what is and isn't included, how long it
// takes, and the boxes. Always from the price list and the fixed legal words,
// never from the AI or from what someone typed (legal answer A12).
// Pure: tests/orders.test.ts.
import { BINDING_NOTE, estimatedTime, fullBots, NOT_INCLUDED_LIST, orderBoxes, starterBots } from "../legal/words";
import type { OrderLine, OrderOffer, OrderView, Reason } from "./order";
import type { OrderSettings } from "./settings";

const starts = (lines: OrderLine[], ...prefixes: string[]) => lines.some((l) => prefixes.some((p) => l.offer.startsWith(p)));

// What is being built, in order, for the buyer to know before paying.
export const STEPS = ["Planning: we go over your order with you and agree the details", "Building", "Testing", "Walkthrough: we show you and your team how it works"];

// "How long does it take?", as lines. Shown before they pay and written into
// the agreement. Every time is an estimate, never a promise.
export function deliveryLines(lines: OrderLine[], s: OrderSettings): string[] {
  const center = lines.some((l) => l.offer === "mcc_starter" || l.offer === "mcc_full");
  const other = lines.some((l) => l.offer !== "mcc_starter" && l.offer !== "mcc_full");
  return [
    ...(center ? [estimatedTime(s.starterDays, s.fullDays)] : []),
    ...(other ? [`${center ? "Everything else in your order" : "Estimated time"}: we send you an estimated date in writing after your payment clears and you give us everything we need. It is an estimate, not a guaranteed date.`] : []),
    ...(s.busyNote ? [s.busyNote] : []),
  ];
}

// The same for the chat's AI, which does not know yet what they will order.
export const allDelivery = (s: OrderSettings): string[] =>
  deliveryLines(["mcc_starter", "mcc_full", "other"].map((offer) => ({ offer, name: "", quantity: 1, unitCents: 0, totalCents: 0 })), s);

// A line that ends with a colon is a heading on the page (../agreements/list-sections.ts).
export function orderWords(view: Pick<OrderView, "lines" | "bots">, offers: OrderOffer[], s: OrderSettings, { skippedCall }: { skippedCall: boolean }) {
  const { lines } = view;
  const spec = (key: string) => offers.find((o) => o.key === key)?.spec;
  const bots = view.bots?.chosen ?? [];
  const names = bots.map((b) => b.name);
  const build = starts(lines, "mcc_starter", "mcc_full", "fiber_", "software_job_tracker");
  const needs = [...new Set(lines.flatMap((l) => spec(l.offer)?.needs ?? []))];
  return {
    purpose: "Deliver the services in this order, so the Client can hand over repeating work and run the business with less busywork.",
    deliverables: [
      ...lines.flatMap((l) => [
        `${l.name} (quantity: ${l.quantity}):`,
        ...(spec(l.offer)?.included ?? []),
        ...(l.offer.startsWith("mcc_") ? [l.offer === "mcc_starter" ? starterBots(names) : fullBots(names), ...bots.map((b) => `${b.name}: ${b.description}`)] : []),
      ]),
      ...(build ? ["With this order:", "The first month of the Checkup + Playbooks care plan is free when you start that plan in the portal"] : []),
      ...(needs.length ? ["What you need to provide:", ...needs] : []),
    ].join("\n"),
    timeline: [...deliveryLines(lines, s), ...(build ? ["Steps: planning, building, testing and a walkthrough."] : [])].join("\n"),
    notIncluded: NOT_INCLUDED_LIST.join("\n"), confirmations: orderBoxes(skippedCall), signNote: BINDING_NOTE,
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
  needs_small_app: "These parts are added to our Job tracker app, so the team will check what they'd be added to.",
  needs_fiber: "An extra app is added to an AI Fiber, so the team will check which one.",
  needs_starter: "The upgrade is for a Command Center Starter we built for you, so the team will check yours.",
  needs_earlier_build: "A small change is for something we built for you, so the team will check what it's for.",
  needs_description: "Part of this depends on what you want built, so the team writes down exactly what you'll get, and confirms the price, before you sign or pay.",
  needs_bots: "The team will go over your list of bots with you first.",
};
