// The words around the portal's order chat: what the AI is told about the
// customer, and the summary the team gets when they ask for a person.
// Pure: tests/orders-portal.test.ts.
import { planCardText } from "../intake/plan-card";
import type { TranscriptEntry } from "../intake/chat";
import type { OrderDraft, OrderOffer } from "./order";

const short = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const lastOf = <K extends "soFar" | "plan" | "order">(entries: TranscriptEntry[], key: K) => entries.findLast((e) => e[key])?.[key] ?? null;
export const lastOrder = (entries: TranscriptEntry[]): OrderDraft | null => lastOf(entries, "order");

// "2 x AI Fiber, Simple; Extra app on a Fiber". Prices are left out on purpose.
const orderNames = (order: OrderDraft, offers: Pick<OrderOffer, "key" | "name">[]) => [
  ...order.lines.map((l) => `${l.quantity > 1 ? `${l.quantity} x ` : ""}${offers.find((o) => o.key === l.offer)?.name ?? l.offer}`),
  ...order.unlisted.map((u) => `${u} (not on the price list)`),
].join("; ");

export type Customer = {
  name: string | null; company: string;
  bought: string[]; // names of what they already bought
  carePlan: string | null;
  projects: { name: string; status: string }[];
  earlier: TranscriptEntry[][]; // their other chats, newest first
};

// What the AI knows before they type anything.
export function aboutCustomer(c: Customer, offers: Pick<OrderOffer, "key" | "name">[]): string {
  const earlier = c.earlier.slice(0, 3).map((chat) => {
    const [soFar, plan, order] = [lastOf(chat, "soFar"), lastOf(chat, "plan"), lastOrder(chat)];
    return [soFar?.business, soFar?.leak && `biggest problem: ${soFar.leak}`, plan && `their plan: ${short(planCardText(plan), 300)}`,
      order && `looked at: ${short(orderNames(order, offers), 200)}`].filter(Boolean).join(", ");
  }).filter(Boolean);
  return [
    `They are ${c.name ? `${short(c.name, 80)} at ` : ""}${short(c.company, 100)}.`,
    c.bought.length ? `Already bought from us: ${c.bought.join(", ")}.` : "No finished orders with us yet.",
    c.carePlan ? `Their care plan: ${c.carePlan}.` : "They have no care plan.",
    c.projects.length ? `Their projects: ${c.projects.slice(0, 6).map((p) => `${short(p.name, 80)} (${p.status.replace(/_/g, " ")})`).join(", ")}.` : "",
    earlier.length ? `From their earlier chats: ${earlier.join(". ")}.` : "",
  ].filter(Boolean).join(" ");
}

// Under their message to the team, so nobody has to ask again. The customer
// reads it too: it is part of their own message.
export function chatSummary(entries: TranscriptEntry[], offers: Pick<OrderOffer, "key" | "name">[]): string {
  const [soFar, plan, order] = [lastOf(entries, "soFar"), lastOf(entries, "plan"), lastOrder(entries)];
  const said = entries.filter((e) => e.role === "user").map((e) => short(e.text, 240));
  if (!said.length) return "";
  return [
    "From my chat with the AI assistant:",
    soFar?.business && `- Business: ${soFar.business}`,
    soFar?.leak && `- Biggest problem: ${soFar.leak}`,
    plan && `- Plan: ${plan.items.map((i) => i.name).join(", ")}`,
    order && `- Order so far: ${orderNames(order, offers)}`,
    `- I first asked: ${said[0]}`,
    said.length > 1 && `- I last said: ${said[said.length - 1]}`,
  ].filter(Boolean).join("\n");
}
