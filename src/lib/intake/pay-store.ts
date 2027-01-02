// The real outside world for paying in the chat: what is for sale right now,
// holding a Strategy Session (session.ts), and buying a service (buy.ts).
// Every write goes through the functions in migration
// 20261229230000_chat_pay_or_book.sql.
import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { seal } from "../crypto/seal";
import { readVaultKeyPair } from "../vault/keys";
import { ensureKeyRegistered } from "../vault/service";
import { adminLinkReader, openProposalLink } from "../agreements/proposal-issue";
import { hashLinkCode, linkContext, makeLinkCode, proposalUrl } from "../agreements/proposal-link";
import { proposalEmail } from "../agreements/proposal-emails";
import { isBillingConfigured } from "../billing/config";
import { loadPriceList } from "../orders/store";
import { billingDeps } from "../billing/deps";
import { letGoOfHold, startClarityCheckout } from "../billing/checkout";
import { readRules } from "../calendar/rules";
import { underLimit } from "../capture/rate-limit";
import { sendEmail } from "../email/resend";
import { scheduleBrief } from "./brief";
import { pickTimes, reviewCalendar } from "./calendar";
import type { Shop } from "./checkout";
import type { BuyDeps } from "./buy";
import type { CurrentSession, SessionDeps } from "./session";
import { check, supabaseIntakeStore } from "./store";

const vaultKeys = () => {
  try { return readVaultKeyPair(); } catch { return null; }
};

// What the chat may offer to pay for. Null: nothing (no Stripe keys, or
// something could not be read: the chat then ends with the free Clarity Call).
export async function realShop(db: SupabaseClient): Promise<Shop | null> {
  if (!isBillingConfigured()) return null;
  try {
    const [times, settings, offers, signature, list] = await Promise.all([
      reviewCalendar().sessionTimes(),
      db.from("settings").select("value").eq("key", "booking_calendar").maybeSingle(),
      db.from("offers").select("key, deposit_percent").eq("active", true).eq("buy_online", true).eq("pricing", "listed")
        .eq("offer_type", "service").not("contract_template_key", "is", null).order("sort_order"),
      db.from("countersignatures").select("id").limit(1),
      loadPriceList(db),
    ]);
    const rules = readRules((check(settings) as { value: unknown } | null)?.value);
    return {
      canBuy: (check(signature) as unknown[]).length > 0 && vaultKeys() !== null,
      buyable: (check(offers) as { key: string; deposit_percent: number }[]).map((o) => ({ key: o.key, depositPercent: o.deposit_percent })),
      minutes: { remote: rules.remoteMinutes, onsite: rules.onsiteMinutes },
      times: { remote: pickTimes(times?.remote ?? []), onsite: pickTimes(times?.onsite ?? []) },
      list,
    };
  } catch (error) {
    console.error("chat shop failed", (error as { code?: string })?.code ?? "unknown");
    return null;
  }
}

export function realSessionDeps(portalOrigin: string, db: SupabaseClient): SessionDeps {
  const { loadSession, saveTurn } = supabaseIntakeStore(db);
  return {
    store: {
      loadSession, saveTurn,
      async current(sessionId): Promise<CurrentSession | null> {
        const row = check(await db.from("bookings")
          .select("id, booking_type, starts_at, attendee_email, attendee_name, place_address, status, paid_at")
          .eq("intake_session_id", sessionId).in("booking_type", ["clarity_remote", "clarity_onsite"])
          .in("status", ["held", "confirmed"]).gt("ends_at", new Date().toISOString()).limit(1).maybeSingle()) as {
            id: string; booking_type: string; starts_at: string; attendee_email: string; attendee_name: string;
            place_address: string | null; status: string; paid_at: string | null;
          } | null;
        return row && {
          bookingId: row.id, place: row.booking_type === "clarity_onsite" ? "onsite" : "remote",
          starts: new Date(row.starts_at).toISOString(), email: row.attendee_email, name: row.attendee_name,
          address: row.place_address, paid: row.status === "confirmed" || row.paid_at !== null,
        };
      },
      hold: async (sessionId, userId, input, b) => check(await db.rpc("intake_session_book", {
        p_session: sessionId, p_user: userId, p_uid: b.uid, p_place: input.place, p_starts: b.starts, p_ends: b.ends,
        p_name: input.name, p_email: input.email, p_address: input.address, p_host_email: b.hostEmail, p_host_name: b.hostName,
      })) as string,
    },
    calendar: reviewCalendar(),
    payUrl: (bookingId) => startClarityCheckout(billingDeps(), bookingId, portalOrigin),
    letGo: (bookingId) => letGoOfHold(billingDeps(), bookingId),
    scheduleBrief,
  };
}

export function realBuyDeps(db: SupabaseClient): BuyDeps {
  const { loadSession, saveTurn } = supabaseIntakeStore(db);
  return {
    store: { loadSession, saveTurn },
    async purchase(sessionId, userId, offer, buyer, words) {
      const keys = vaultKeys();
      if (!isBillingConfigured() || !keys || !(await ensureKeyRegistered(db, keys.publicKey, keys.fingerprint))) return null;
      // The link's secret code is sealed for one quote, so its id is chosen here.
      const [quoteId, linkCode] = [randomUUID(), makeLinkCode()];
      const saved = check(await db.rpc("intake_buy", {
        p_session: sessionId, p_user: userId, p_offer_key: offer, p_quote: quoteId, p_buyer: buyer, p_words: words,
        p_code_hash: hashLinkCode(linkCode), p_code_sealed: seal(linkCode, keys.publicKey, linkContext(quoteId)), p_vault_key: keys.fingerprint,
      })) as { quote_id: string; proposal_number: number; title: string; total_cents: number; valid_until: string | null; fresh: boolean };
      // The same purchase was waiting already: its own link, not a new one.
      const url = saved.fresh ? proposalUrl(linkCode) : await openProposalLink(adminLinkReader(db), saved.quote_id);
      return url === null ? null : {
        quoteId: saved.quote_id, proposalNumber: Number(saved.proposal_number), title: saved.title,
        totalCents: Number(saved.total_cents), validUntil: saved.valid_until, url, fresh: saved.fresh,
      };
    },
    // At most 3 an hour per address, so nobody can flood someone else's inbox.
    emailLink: async (p, buyer) => ((await underLimit(db, "plan_email", buyer.email)) ? sendEmail(proposalEmail({
      to: buyer.email, signerName: buyer.name, proposalNumber: p.proposalNumber, title: p.title, clientName: buyer.company,
      totalCents: p.totalCents, validUntil: p.validUntil, url: p.url, quoteId: p.quoteId,
    })) : "rate_limited"),
    scheduleBrief,
  };
}
