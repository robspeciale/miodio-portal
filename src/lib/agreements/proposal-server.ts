// Server side of the proposal link page (/o/<link code>): what the page
// shows, decided from the link and this browser's session cookie.
//   * "unavailable": unknown link, withdrawn, declined or past its date;
//   * "code": the link works but this browser has no session yet, so the
//     page asks for the emailed code;
//   * "open": a session is open, so the page shows the proposal: first the
//     "Before you sign" box (until agreed), then the documents and the
//     signature; once signed, a "signed" note and the pay card (step 5).
// All database calls use the server key, through functions that only the
// server may run (migrations 20261213131000 and 20261213132000).
import "server-only";
import { BINDING_NOTE, NOT_INCLUDED_LIST, orderBoxes } from "../legal/words";
import { cookies, headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { hashLinkCode, isLinkCode } from "./proposal-link";
import { SESSION_COOKIE, hashSessionToken, isSessionToken, maskEmail } from "./proposal-access";
import { LINE_COLUMNS, QUOTE_COLUMNS, type Quote } from "./queries";
import type { ProposalFacts } from "./proposal-docs";
import { applyProposalCheckout } from "./proposal-pay";
import { afterProposalPaid, realAfterPaidDeps } from "./proposal-paid";
import { getStripe, isBillingConfigured } from "@/lib/billing/config";
import { orderPaymentMoved } from "@/lib/orders/after";

export type ProposalPage =
  | { state: "unavailable" }
  | { state: "code"; proposalNumber: number; maskedEmail: string }
  | {
      state: "open";
      quote: Quote;
      consented: boolean;
      signed: boolean;
      // MioDio's signature stamped at issue; null = a test proposal's SAMPLE.
      countersign: { image: string } | null;
    };

// Who is asking: the visitor's address and browser, kept in the trail.
export async function visitor(): Promise<{ ip: string | null; ua: string }> {
  const h = await headers();
  return { ip: clientIpFrom(h), ua: (h.get("user-agent") ?? "").slice(0, 500) };
}

// The link's and this browser's fingerprints, or null without a session cookie.
export async function sessionKeys(code: string): Promise<{ linkHash: string; tokenHash: string } | null> {
  if (!isLinkCode(code)) return null;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return isSessionToken(token) ? { linkHash: hashLinkCode(code), tokenHash: hashSessionToken(token) } : null;
}

// The session's proposal (quote id, consent, signed), or null.
export async function sessionState(keys: { linkHash: string; tokenHash: string }) {
  const { data } = await createAdminClient().rpc("proposal_session_state", {
    p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash,
  });
  const row = (data as { quote_id: string; consented: boolean; signed: boolean }[] | null)?.[0];
  return row ?? null;
}

// One quote with its lines, read with the server key.
export async function readQuote(quoteId: string): Promise<Quote | null> {
  const { data } = await createAdminClient().from("quotes")
    .select(`${QUOTE_COLUMNS}, quote_items(${LINE_COLUMNS})`).eq("id", quoteId).maybeSingle();
  if (!data) return null;
  const quote = data as unknown as Quote;
  quote.quote_items = [...(quote.quote_items ?? [])].sort((a, b) => a.position - b.position);
  return quote;
}

// What the documents need, from the quote. A proposal the team made says the
// same as an online order: what is not included, the same boxes and when it
// binds (the legal expert's answers A7, A8 and A12: every customer, every channel).
export function factsOf(q: Quote): ProposalFacts & { confirmations: string[]; notIncluded: string } {
  return {
    proposalNumber: Number(q.proposal_number),
    title: q.title,
    purpose: q.purpose,
    scope: q.scope,
    deliverables: q.deliverables?.trim() || (q.quote_items ?? []).map((l) => `${l.description || l.offers?.name || ""} (quantity: ${l.quantity})`).join("\n"),
    notIncluded: q.not_included?.trim() || NOT_INCLUDED_LIST.join("\n"),
    confirmations: q.confirmations ?? orderBoxes(false),
    signNote: q.sign_note ?? BINDING_NOTE,
    timeline: q.timeline,
    totalCents: Number(q.total_cents),
    depositPercent: q.deposit_percent,
    allowPayInFull: q.allow_pay_in_full,
    lines: (q.quote_items ?? []).map((l) => ({
      description: l.description || l.offers?.name || "",
      quantity: l.quantity,
      unitPriceCents: Number(l.unit_price_cents ?? 0),
      items: l.price_items,
    })),
    signerName: q.signer_name ?? "",
    signerTitle: q.signer_title,
    signerEmail: q.signer_email ?? "",
    clientLegalName: q.client_legal_name ?? "",
    clientEntity: q.client_entity,
    clientAddress: q.client_address,
  };
}

export async function loadProposalPage(code: string): Promise<ProposalPage> {
  if (!isLinkCode(code)) return { state: "unavailable" };
  const db = createAdminClient();

  // 1. An open session for this link? Then show the proposal.
  const keys = await sessionKeys(code);
  const session = keys ? await sessionState(keys) : null;
  if (session) {
    const quote = await readQuote(session.quote_id);
    if (quote) {
      let countersign: { image: string } | null = null;
      if (quote.countersignature_id) {
        const { data } = await db.from("countersignatures").select("image_png").eq("id", quote.countersignature_id).maybeSingle();
        if (data) countersign = { image: data.image_png as string };
      }
      return { state: "open", quote, consented: session.consented, signed: session.signed, countersign };
    }
  }

  // 2. No session: check the link (this records that it was opened).
  const { ip, ua } = await visitor();
  const { data, error } = await db.rpc("proposal_open", { p_link_hash: hashLinkCode(code), p_ip: ip, p_user_agent: ua });
  const row = (data as { proposal_number: number; signer_email: string }[] | null)?.[0];
  if (error || !row) return { state: "unavailable" };
  return { state: "code", proposalNumber: row.proposal_number, maskedEmail: maskEmail(row.signer_email) };
}

// ---------------------------------------------------------------------------
// Step 5: what the pay card shows.
// ---------------------------------------------------------------------------

// label: the team's name for a requested payment, such as "Second installment".
export type PayOption = { part: "full" | "deposit" | "balance"; ach: number; card: number; label?: string | null };
export type PayRecord = { part: string; method: "ach" | "card"; amount: number; status: "processing" | "paid" | "failed"; paid_at: string | null; label?: string | null };
// remaining: the bank price still unpaid (after a part payment, the page says so).
export type PayView = { configured: boolean; options: PayOption[]; payments: PayRecord[]; remaining: number };

// The parts open now (with bank and card prices) and the payments so far.
// When Stripe sent the client back (?paid=<Checkout id>), its answer is
// recorded first, so the page is right even before the webhook arrives.
export async function loadPayView(code: string, returnedSession?: string): Promise<PayView | null> {
  const keys = await sessionKeys(code);
  if (!keys) return null;
  const db = createAdminClient();
  const configured = isBillingConfigured();
  if (configured && returnedSession && /^cs_[A-Za-z0-9_]{1,200}$/.test(returnedSession)) {
    try {
      const session = await getStripe().checkout.sessions.retrieve(returnedSession, { expand: ["payment_intent"] });
      await applyProposalCheckout(db, session, undefined, (id) => afterProposalPaid(realAfterPaidDeps(db), id),
        (move) => orderPaymentMoved(db, move));
    } catch {
      // Stripe is slow or the id is not ours: the webhook will record it.
    }
  }
  const { data } = await db.rpc("proposal_pay_state", { p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash });
  const row = (data as { payable: PayOption[]; payments: PayRecord[]; remaining_cents: number }[] | null)?.[0];
  if (!row) return null;
  return { configured, options: row.payable, payments: row.payments, remaining: Number(row.remaining_cents ?? 0) };
}
