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
import "server-only";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import type { OfferRow } from "./store";

// The price a buyer pays today: the founding price while it is set.
export function currentPriceCents(offer: Pick<OfferRow, "founding_price_cents" | "list_price_cents">): number | null {
  return offer.founding_price_cents ?? offer.list_price_cents;
}

// The Stripe price this offer needs, or null when it needs none.
export function wantedPrice(offer: OfferRow, productId: string): Stripe.PriceCreateParams | null {
  const amount = currentPriceCents(offer);
  if (offer.pricing !== "listed" || amount === null) return null;
  return {
    product: productId,
    currency: "usd",
    unit_amount: amount,
    tax_behavior: "exclusive",
    ...(offer.offer_type === "care_plan" ? { recurring: { interval: "month" as const } } : {}),
    metadata: { offer_id: offer.id },
  };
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
export async function syncOffer(deps: BillingDeps, offerId: string): Promise<{ productId: string; priceId: string | null }> {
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

  // 2. The price, only when the catalog's price differs from Stripe's.
  const wanted = wantedPrice(offer, productId);
  let priceId = offer.stripe_price_id;
  if (!wanted) {
    priceId = null;
  } else {
    const existing = priceId ? await stripe.prices.retrieve(priceId).catch(() => null) : null;
    if (!existing || existing.product !== productId || !samePrice(existing, wanted)) {
      const price = await stripe.prices.create(wanted);
      // The product's default price follows, and the old price is switched
      // off so nothing new is sold at it (running plans keep it).
      await stripe.products.update(productId, { default_price: price.id });
      if (existing?.active) await stripe.prices.update(existing.id, { active: false });
      priceId = price.id;
    }
  }

  await deps.store.setOfferStripeIds(offer.id, { stripe_product_id: productId, stripe_price_id: priceId });
  return { productId, priceId };
}

// The Stripe price of an offer, syncing it first when it has none yet.
export async function priceFor(deps: BillingDeps, offerId: string): Promise<string> {
  const offer = await deps.store.offer(offerId);
  if (!offer) throw new BillingError("notFound");
  if (offer.stripe_price_id && offer.stripe_product_id) return offer.stripe_price_id;
  const { priceId } = await syncOffer(deps, offerId);
  if (!priceId) throw new BillingError("noPrice");
  return priceId;
}

// The Stripe product of an offer, syncing it first when it has none yet.
export async function productFor(deps: BillingDeps, offer: OfferRow): Promise<string> {
  if (offer.stripe_product_id) return offer.stripe_product_id;
  return (await syncOffer(deps, offer.id)).productId;
}
