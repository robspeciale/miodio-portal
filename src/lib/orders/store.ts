// The real outside world for ordering: the price list, what a customer already
// has, and saving an order through order_place() (migration
// 20270102120000_order_anything.sql).
import "server-only";
import { currentPriceCents, foundingNote } from "@/lib/billing/founding";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { seal } from "../crypto/seal";
import { readVaultKeyPair } from "../vault/keys";
import { ensureKeyRegistered } from "../vault/service";
import { adminLinkReader, openProposalLink } from "../agreements/proposal-issue";
import { hashLinkCode, linkContext, makeLinkCode, proposalUrl } from "../agreements/proposal-link";
import { proposalEmail } from "../agreements/proposal-emails";
import { alertAfter } from "../alerts/dispatch";
import { isBillingConfigured } from "../billing/config";
import { underLimit } from "../capture/rate-limit";
import { sendEmail } from "../email/resend";
import type { BotOption, OrderGroup, OrderOffer } from "./order";
import type { PlaceDeps, PriceList } from "./place";
import { readOrderSettings } from "./settings";

function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("order store"), { code: result.error.code ?? "db_error" });
  return result.data;
}
const vaultKeys = () => {
  try { return readVaultKeyPair(); } catch { return null; }
};

// The price list. Null: nothing can be ordered here (no Stripe keys, no MioDio
// signature for the agreement, or no key for its link).
export async function loadPriceList(db: SupabaseClient): Promise<PriceList | null> {
  if (!isBillingConfigured() || !vaultKeys()) return null;
  const [offers, bots, settings, signature] = await Promise.all([
    db.from("offers").select("key, name, description, offer_type, list_price_cents, founding_price_cents, order_group, order_max, order_spec")
      .eq("active", true).not("order_group", "is", null).order("sort_order"),
    db.from("standard_bots").select("name, description").eq("active", true).order("position"),
    db.from("settings").select("value").eq("key", "orders").maybeSingle(),
    db.rpc("countersignature_in_use"),
  ]);
  if (!check(signature)) return null;
  const rows = check(offers) as {
    key: string; name: string; description: string | null; offer_type: string; list_price_cents: number;
    founding_price_cents: number | null; order_group: OrderGroup; order_max: number; order_spec: { included: string[]; needs: string[] } | null;
  }[];
  return {
    offers: rows.map((o): OrderOffer => ({
      key: o.key, name: o.name, description: o.description, group: o.order_group, max: o.order_max,
      unitCents: currentPriceCents(o)!, foundingNote: foundingNote(o), monthly: o.offer_type === "care_plan",
      spec: o.order_spec && { included: o.order_spec.included, needs: o.order_spec.needs },
    })),
    bots: check(bots) as BotOption[],
    settings: readOrderSettings((check(settings) as { value: unknown } | null)?.value),
  };
}

export async function loadOwned(db: SupabaseClient, orgId: string): Promise<string[]> {
  return check(await db.rpc("order_owned", { p_org: orgId })) as string[];
}

export function realPlaceDeps(db: SupabaseClient): PlaceDeps {
  return {
    priceList: () => loadPriceList(db),
    owned: (orgId) => loadOwned(db, orgId),
    async save(order, buyer, words) {
      const keys = vaultKeys();
      if (!keys || !(await ensureKeyRegistered(db, keys.publicKey, keys.fingerprint))) return null;
      // The link's secret code is sealed for one quote, so its id is chosen here.
      const [quoteId, linkCode] = [randomUUID(), makeLinkCode()];
      const saved = check(await db.rpc("order_place", {
        p_order: order, p_buyer: buyer, p_words: words ?? {}, p_quote: quoteId,
        p_link: { hash: hashLinkCode(linkCode), sealed: seal(linkCode, keys.publicKey, linkContext(quoteId)), vault_key: keys.fingerprint },
      })) as {
        status: "placed" | "needs_price" | "changed"; order_id: string; org_id: string | null; quote_id: string | null;
        proposal_number: number; title: string; total_cents: number; valid_until: string | null; fresh: boolean;
      };
      if (saved.status === "changed") return "changed";
      // The same order was waiting already: its own link, not a new one.
      const url = saved.quote_id === null ? null
        : saved.fresh ? proposalUrl(linkCode) : await openProposalLink(adminLinkReader(db), saved.quote_id);
      return {
        status: saved.status, orderId: saved.order_id, orgId: saved.org_id, fresh: saved.fresh,
        agreement: saved.quote_id === null || url === null ? null : {
          quoteId: saved.quote_id, proposalNumber: Number(saved.proposal_number), title: saved.title,
          totalCents: Number(saved.total_cents), validUntil: saved.valid_until, url,
        },
      };
    },
    // At most 3 an hour per address, so nobody can flood someone else's inbox.
    emailLink: async (a, buyer) => ((await underLimit(db, "plan_email", buyer.email)) ? sendEmail(proposalEmail({
      to: buyer.email, signerName: buyer.name, proposalNumber: a.proposalNumber, title: a.title, clientName: buyer.company,
      totalCents: a.totalCents, validUntil: a.validUntil, url: a.url, quoteId: a.quoteId,
    })) : "rate_limited"),
    alertTeam: (orderId, orgId, kind) => alertAfter({ type: "orderPlaced", orderId, orgId, what: kind }),
  };
}
