// One Strategy Session purchase: its shape, what it costs, and the words they
// agree to. Pure, so the page, the server and the tests share it:
// tests/session-orders.test.ts.
import { cardCents } from "../billing/card-fee";
import type { PrepAnswer } from "./prep";

export type Place = "remote" | "onsite";
export type Method = "bank" | "card";
export type SessionLine = { offer_id: string | null; description: string; amount_cents: number; is_expense: boolean };
export type SessionOrder = {
  id: string; code: string; intake_session_id: string | null; user_id: string | null; org_id: string | null; made_lead: boolean;
  channel: "website" | "portal";
  status: "open" | "clearing" | "paid" | "booked";
  method: Method | null; place: Place; address: string | null; name: string | null; email: string | null; time_zone: string | null;
  wanted_start: string | null; lines: SessionLine[] | null;
  prep: { version: string; answers: PrepAnswer[]; confirmation: string; at: string } | null;
  terms: { text: string; at: string } | null;
  stripe_checkout_session_id: string | null; booking_id: string | null;
  paid_at: string | null; bank_failed_at: string | null; link_sent_at: string | null; reminded_at: string | null; created_at: string;
};

// The secret in the page's address.
export const isOrderCode = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

// The box they tick next to the payment button (the legal expert has this
// wording as well; "Terms of Service" is a link on the page).
export const SESSION_TERMS =
  "I agree to the Terms of Service. I pay for this session in full now. MioDio refunds it only if MioDio cancels or can't deliver it. I can move it once, up to 48 hours before it starts.";

export const baseCents = (lines: SessionLine[]) => lines.reduce((sum, l) => sum + l.amount_cents, 0);
// By card, the price covers the card company's fee (billing/card-fee.ts).
export const priceOf = (lines: SessionLine[], method: Method) => (method === "card" ? cardCents(baseCents(lines)) : baseCents(lines));

// The paid record's lines: what they bought, then what Stripe added to it.
// Those are expenses: no credit and no referral reward comes from them.
export function paidLines(lines: SessionLine[], method: Method, paidCents: number): SessionLine[] {
  const extra = (description: string, amount_cents: number): SessionLine[] =>
    amount_cents > 0 ? [{ offer_id: null, description, amount_cents, is_expense: true }] : [];
  const price = priceOf(lines, method);
  return [...lines, ...extra("Card processing", price - baseCents(lines)), ...extra("Sales tax", paidCents - price)];
}
