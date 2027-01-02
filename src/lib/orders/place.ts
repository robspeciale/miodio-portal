// Placing an order, from the website chat or from the portal (Rob,
// 2027-01-02): customers buy anything on the price list without talking to
// anyone, and everything else goes to the team for a price first.
//
// What is ordered is read again here from our own records and priced from the
// catalog. The browser only says which total the person SAW. When that is not
// what we have now, nothing is placed and the page shows the order again.
//
// A placed order becomes one agreement, signed and paid on the same page as
// every MioDio proposal (src/lib/agreements, /o/<code>): they read what is and
// isn't included, tick the boxes, sign, and pay 50% or all of it, by bank or
// by card. MioDio signs when the payment clears (./signing.ts). The outside world comes in through `deps`:
// tests/orders-place.test.ts.
import "server-only";
import type { Buyer } from "../intake/buy";
import { orderCard, type OrderCard } from "./card";
import { botsReady, checkOrder, orderTitle, type BotOption, type OrderDraft, type OrderOffer } from "./order";
import type { OrderSettings } from "./settings";
import { orderWords } from "./words";

export type PriceList = { offers: OrderOffer[]; bots: BotOption[]; settings: OrderSettings };
export type OrderRequest = {
  channel: "website" | "portal";
  sessionId: string | null; // the chat it came from
  orgId: string | null; // the customer's company: the portal's, or the chat's
  userId: string;
  draft: OrderDraft;
  seen: { totalCents: number };
  skippedCall: boolean; // they were offered the free call and never took one
  buyer: Pick<Buyer, "name" | "email"> & Partial<Buyer>;
  ip: string | null;
  userAgent: string | null;
};
export type Placed = {
  status: "placed" | "needs_price"; orderId: string; orgId: string | null; fresh: boolean;
  agreement: { quoteId: string; proposalNumber: number; title: string; totalCents: number; validUntil: string | null; url: string } | null;
};
export type PlaceDeps = {
  priceList: () => Promise<PriceList | null>;
  owned: (orgId: string) => Promise<string[]>;
  // Saves it (order_place). Null: ordering is not set up. "changed": the catalog price moved meanwhile.
  save: (order: Record<string, unknown>, buyer: OrderRequest["buyer"], words: object | null) => Promise<Placed | "changed" | null>;
  emailLink: (agreement: NonNullable<Placed["agreement"]>, buyer: Buyer) => Promise<unknown>;
  alertTeam: (orderId: string, orgId: string | null, kind: Placed["status"]) => void;
};
export type OrderOutcome =
  | { status: "sign"; url: string; title: string; fresh: boolean }
  | { status: "needs_price" }
  | { status: "changed"; order: OrderCard }
  | { status: "details" } // the agreement needs their company details, or the bots by name
  | { status: "unavailable" };

const code = (error: unknown) => (error as { code?: string })?.code ?? "unknown";
const full = (b: OrderRequest["buyer"]): b is Buyer => !!(b.title && b.company && b.entity && b.address);

export async function placeOrder(input: OrderRequest, deps: PlaceDeps): Promise<OrderOutcome> {
  try {
    const list = await deps.priceList();
    if (!list) return { status: "unavailable" };
    const owned = input.orgId ? await deps.owned(input.orgId) : [];
    const view = checkOrder(input.draft, list, owned, list.settings.limitCents);
    const changed = { status: "changed" as const, order: orderCard(view, list.settings) };
    if (view.totalCents !== input.seen.totalCents) return changed;

    const buyNow = view.reasons.length === 0;
    if (buyNow && !(full(input.buyer) && botsReady(view))) return { status: "details" };

    const saved = await deps.save({
      channel: input.channel, kind: buyNow ? "placed" : "needs_price", session: input.sessionId,
      org: input.channel === "portal" ? input.orgId : null, user: input.userId,
      lines: input.draft.lines, unlisted: view.unlisted, reasons: view.reasons, total_cents: view.totalCents,
      title: view.lines.length ? orderTitle(view.lines) : null, bots: view.bots?.chosen ?? [],
      ip: input.ip, user_agent: input.userAgent,
    }, input.buyer, buyNow ? orderWords(view, list.offers, list.settings, { skippedCall: input.skippedCall }) : null);
    if (saved === "changed") return { ...changed, order: orderCard(checkOrder(input.draft, (await deps.priceList()) ?? list, owned, list.settings.limitCents), list.settings) };
    if (!saved) return { status: "unavailable" };
    if (saved.fresh) deps.alertTeam(saved.orderId, saved.orgId, saved.status);
    if (!saved.agreement) return saved.status === "needs_price" ? { status: "needs_price" } : { status: "unavailable" };
    // The link by email too, for someone who closes the page.
    if (saved.fresh && full(input.buyer)) {
      await deps.emailLink(saved.agreement, input.buyer).catch((e) => console.error("order email failed", code(e)));
    }
    return { status: "sign", url: saved.agreement.url, title: saved.agreement.title, fresh: saved.fresh };
  } catch (error) {
    console.error("order failed", code(error));
    return { status: "unavailable" };
  }
}
