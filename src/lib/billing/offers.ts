// Copying an offer from the catalog (public.offers) to Stripe.
//
// Each offer maps to one Stripe product and, when it has a price, one
// active Stripe price (Build spec, "Catalog"). Rules:
//   * Every price is created with tax_behavior "exclusive": tax is added on
//     top of the listed price. Stripe never lets this change afterwards, so
//     it is set from day one even though sales tax is off.
//   * The offer's optional tax_code is copied to the product. A product
//     without one uses the default tax code set in Stripe.
//   * Care plan prices bill every month.
//   * Stripe prices cannot be changed. A new price in the catalog (or the
//     founding price set or removed) makes a NEW Stripe price; the old one
//     is switched off, and plans already running keep the price they have.
//   * Quoted offers (AI Fibers, custom software) get a product but no
//     price: each invoice line carries its own amount.
//   * A care plan gets a SECOND monthly price for paying by card:
//     (price + $0.30) / 0.971 (card-fee.ts). Its id is kept in
//     stripe_card_price_id; stripe_price_id stays the bank price.
import "server-only";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import type { OfferRow } from "./store";
import { cardCents, type PlanPayMethod } from "./card-fee";

// The price a buyer pays today: the founding price while it is set.
export function currentPriceCents(offer: Pick<OfferRow, "founding_price_cents" | "list_price_cents">): number | null {
  return offer.founding_price_cents ?? offer.list_price_cents;
}

// The Stripe price this offer needs, or null when it needs none.
// method "card" asks for a care plan's card price (null for anything else).
export function wantedPrice(offer: OfferRow, productId: string, method: PlanPayMethod = "ach"): Stripe.PriceCreateParams | null {
  const base = currentPriceCents(offer);
  if (offer.pricing !== "listed" || base === null) return null;
  const isCarePlan = offer.offer_type === "care_plan";
  // Only care plans have a card price.
  if (method === "card" && !isCarePlan) return null;
  return {
    product: productId,
    currency: "usd",
    unit_amount: method === "card" ? cardCents(base) : base,
    tax_behavior: "exclusive",
    ...(isCarePlan ? { recurring: { interval: "month" as const } } : {}),
    // pay_method tells the two care plan prices apart in Stripe's dashboard.
    metadata: { offer_id: offer.id, ...(isCarePlan ? { pay_method: method, base_cents: String(base) } : {}) },
  };
}

// Makes sure Stripe has the wanted price, reusing `currentId` when it
// still matches. A new price becomes the product's default (bank price
// only) and the old one is switched off. Returns the price id to keep.
async function ensurePrice(
  stripe: Stripe, productId: string, currentId: string | null, wanted: Stripe.PriceCreateParams | null, makeDefault: boolean,
): Promise<string | null> {
  if (!wanted) return null;
  const existing = currentId ? await stripe.prices.retrieve(currentId).catch(() => null) : null;
  if (existing && existing.product === productId && samePrice(existing, wanted)) return currentId;
  const price = await stripe.prices.create(wanted);
  // The product's default price follows, and the old price is switched
  // off so nothing new is sold at it (running plans keep it).
  if (makeDefault) await stripe.products.update(productId, { default_price: price.id });
  if (existing?.active) await stripe.prices.update(existing.id, { active: false });
  return price.id;
}

// Does the existing Stripe price still match what the catalog says?
function samePrice(existing: Stripe.Price, wanted: Stripe.PriceCreateParams): boolean {
  return existing.active
    && existing.unit_amount === wanted.unit_amount
    && existing.currency === wanted.currency
    && (existing.recurring?.interval ?? null) === (wanted.recurring?.interval ?? null);
}

// Creates or updates the product and price of one offer, saves the Stripe
// ids on the offer and returns them.
export async function syncOffer(
  deps: BillingDeps, offerId: string,
): Promise<{ productId: string; priceId: string | null; cardPriceId: string | null }> {
  const offer = await deps.store.offer(offerId);
  if (!offer) throw new BillingError("notFound");
  const { stripe } = deps;

  // 1. The product: name, description, on/off and tax code.
  const productFields = {
    name: offer.name,
    description: offer.description || undefined,
    active: offer.active,
  };
  let productId = offer.stripe_product_id;
  if (!productId) {
    const product = await stripe.products.create(
      { ...productFields, metadata: { offer_id: offer.id, key: offer.key }, ...(offer.tax_code ? { tax_code: offer.tax_code } : {}) },
      { idempotencyKey: `offer-product-${offer.id}` },
    );
    productId = product.id;
  } else {
    // An empty tax_code ("") removes a code set before.
    await stripe.products.update(productId, { ...productFields, tax_code: offer.tax_code ?? "" });
  }

  // 2. The prices, only when the catalog's price differs from Stripe's:
  //    the bank price, and for a care plan also the card price.
  const priceId = await ensurePrice(stripe, productId, offer.stripe_price_id, wantedPrice(offer, productId, "ach"), true);
  const cardPriceId = await ensurePrice(stripe, productId, offer.stripe_card_price_id, wantedPrice(offer, productId, "card"), false);

  await deps.store.setOfferStripeIds(offer.id, {
    stripe_product_id: productId, stripe_price_id: priceId, stripe_card_price_id: cardPriceId,
  });
  return { productId, priceId, cardPriceId };
}

// The Stripe price of an offer, syncing it first when it has none yet.
// method "card" gives a care plan's card price.
export async function priceFor(deps: BillingDeps, offerId: string, method: PlanPayMethod = "ach"): Promise<string> {
  const offer = await deps.store.offer(offerId);
  if (!offer) throw new BillingError("notFound");
  const saved = method === "card" ? offer.stripe_card_price_id : offer.stripe_price_id;
  if (saved && offer.stripe_product_id) return saved;
  const synced = await syncOffer(deps, offerId);
  const id = method === "card" ? synced.cardPriceId : synced.priceId;
  if (!id) throw new BillingError("noPrice");
  return id;
}

// The Stripe product of an offer, syncing it first when it has none yet.
export async function productFor(deps: BillingDeps, offer: OfferRow): Promise<string> {
  if (offer.stripe_product_id) return offer.stripe_product_id;
  return (await syncOffer(deps, offer.id)).productId;
}
