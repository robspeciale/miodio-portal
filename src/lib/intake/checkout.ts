// The two ways to go on at the end of the chat (Rob, 2026-12-29): start now
// (pick a service, sign and pay), or book and pay for a Strategy Session.
// This file decides what the page may offer, from the offer catalog and the
// calendar. The AI has no say in it, and never sees more than "they can pay".
//
// Without Stripe there is nothing to pay with, so nothing is offered here and
// the chat ends with the free plan review, as it did before.
// Pure, apart from the times handed in: tests/pay-or-book.test.ts.
import { onsiteCents, type OfferInfo } from "./format";
import type { SessionTimes } from "./calendar";

export type BuyOption = {
  offer: string; // catalog key, sent back to POST /api/intake/buy
  name: string;
  listedPriceCents: number;
  depositCents: number; // due when they sign; the rest at hand-off
  recommended: boolean; // it is on their plan
};
export type Checkout = {
  buy: BuyOption[]; // empty: nothing on their plan has a listed price
  session: {
    remoteCents: number; onsiteCents: number;
    remoteMinutes: number; onsiteMinutes: number;
    times: SessionTimes; // ISO (UTC), soonest first; an empty list: no open times
  } | null; // null: the catalog has no price for it
};
// What can be sold right now, before looking at the visitor's plan.
export type Shop = {
  canBuy: boolean; // agreements can be sent: MioDio's signature and the link key are in place
  buyable: { key: string; depositPercent: number }[];
  minutes: { remote: number; onsite: number };
  times: SessionTimes;
};

export function checkoutFor(shop: Shop, offers: OfferInfo[], planned: string[]): Checkout | null {
  const price = (key: string) => offers.find((o) => o.key === key)?.priceCents ?? null;
  // Command Center comes in two sizes. When one is on the plan they choose
  // between all of them; when none is, buying online is not their way.
  const buy = shop.canBuy && shop.buyable.some((b) => planned.includes(b.key))
    ? shop.buyable.flatMap(({ key, depositPercent }) => {
        const offer = offers.find((o) => o.key === key);
        return offer?.pricing === "listed" && offer.priceCents !== null
          ? [{ offer: key, name: offer.name, listedPriceCents: offer.priceCents,
               depositCents: Math.round((offer.priceCents * depositPercent) / 100), recommended: planned.includes(key) }]
          : [];
      })
    : [];
  const [remote, onsite] = [price("clarity_remote"), onsiteCents(offers)];
  const session = remote !== null && onsite !== null
    ? { remoteCents: remote, onsiteCents: onsite, remoteMinutes: shop.minutes.remote, onsiteMinutes: shop.minutes.onsite, times: shop.times }
    : null;
  return buy.length || session ? { buy, session } : null;
}
