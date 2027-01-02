// One Strategy Session purchase: its shape, what it costs, and the words they
// agree to. Pure, so the page, the server and the tests share it:
// tests/session-orders.test.ts.
import { bankOnceBox, SESSION_PREP_BOX, SESSION_REFUND_BOX, SIGNING_BOX, SPANISH_BOX } from "../legal/words";
import type { PrepAnswer } from "./prep";

export type Place = "remote" | "onsite";
export type Method = "bank" | "card";
export type SessionLine = { offer_id: string | null; description: string; amount_cents: number; is_expense: boolean };
// Who the agreement is with. The Nondisclosure Agreement needs all of it.
export type Business = { title: string; company: string; entity: string; address: string };
// What they ticked and signed at the payment button, and what was shown then.
export type SessionSigned = {
  at: string; ip: string | null; device: string | null; language: string; words: string; // which version of lib/legal/words.ts
  signature: string; boxes: { text: string; at: string }[];
  title: string; sha256: string; // the agreement they signed (its text: `agreement`)
  documents: { title: string; version: string; sha256: string }[];
  totalCents: number;
};
export type SessionOrder = {
  id: string; code: string; intake_session_id: string | null; user_id: string | null; org_id: string | null; made_lead: boolean;
  channel: "website" | "portal";
  status: "open" | "clearing" | "paid" | "booked";
  method: Method | null; place: Place; address: string | null; name: string | null; email: string | null; time_zone: string | null;
  wanted_start: string | null; lines: SessionLine[] | null;
  prep: { version: string; answers: PrepAnswer[]; confirmation: string; at: string } | null;
  terms: SessionSigned | null;
  business: Business | null;
  agreement: string | null; // the signed text: Proposal, Nondisclosure Agreement, Terms
  countersignature_id: string | null; countersigned_at: string | null; agreement_sent_at: string | null;
  stripe_checkout_session_id: string | null; booking_id: string | null;
  paid_at: string | null; bank_failed_at: string | null; link_sent_at: string | null; reminded_at: string | null; created_at: string;
};

// The secret in the page's address.
export const isOrderCode = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

// What the agreement and the bank's authorization call this order. Made from
// the id, never from the secret code.
export const orderNumber = (order: { id: string }) => `SS-${order.id.slice(0, 8).toUpperCase()}`;

// Every box at the payment button, in order. The page shows them and the
// server checks that each one was ticked, word for word.
export function sessionBoxes(o: { method: Method; total: string; number: string; spanish: boolean }): string[] {
  return [
    SESSION_REFUND_BOX,
    SESSION_PREP_BOX,
    SIGNING_BOX, // they may sign for the business, and electronically
    ...(o.method === "bank" ? [bankOnceBox(o.total, o.number)] : []),
    ...(o.spanish ? [SPANISH_BOX] : []),
  ];
}

export const baseCents = (lines: SessionLine[]) => lines.reduce((sum, l) => sum + l.amount_cents, 0);
// The same price for every way to pay (the legal expert's answer A10). A fee
// for credit cards may come later, as its own line, never for these sessions.

// The paid record's lines: what they bought, then any sales tax Stripe added.
// Tax is an expense: no credit and no referral reward comes from it.
export function paidLines(lines: SessionLine[], paidCents: number): SessionLine[] {
  const tax = paidCents - baseCents(lines);
  return tax > 0 ? [...lines, { offer_id: null, description: "Sales tax", amount_cents: tax, is_expense: true }] : lines;
}
