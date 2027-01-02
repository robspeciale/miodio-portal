// The real outside world for paying in the chat: what is for sale right now,
// starting a Strategy Session purchase (session.ts), and buying a service (buy.ts).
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
import { readRules } from "../calendar/rules";
import { underLimit } from "../capture/rate-limit";
import { sendEmail } from "../email/resend";
import { scheduleBrief } from "./brief";
import { pickTimes, reviewCalendar } from "./calendar";
import type { Shop } from "./checkout";
import type { BuyDeps } from "./buy";
import { orderUrl, sessionLines, startOrder } from "../session-orders/store";
import type { SessionDeps } from "./session";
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

export function realSessionDeps(db: SupabaseClient): SessionDeps {
  const { loadSession, saveTurn } = supabaseIntakeStore(db);
  return {
    loadSession, saveTurn,
    forSale: async () => (await sessionLines(db)) !== null,
    start: async (sessionId, userId, details) => orderUrl((await startOrder(db, { sessionId, userId, channel: "website" }, details)).code),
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
