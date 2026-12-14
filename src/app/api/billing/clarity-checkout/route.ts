// GET /api/billing/clarity-checkout?booking=<id>: sends a visitor to Stripe
// to pay their held Strategy Session (flow 2, part A, step 2).
//
// The chat, the lead account, the site and the on-site approval email all
// link here. It makes the Checkout Session (or reuses the open one) and
// redirects to Stripe's payment page. The booking id is a random UUID, so
// the link only works for whoever was given it, and all it can do is offer
// that one booking for payment. An on-site request cannot be paid before
// a person approved it.
// Answers: 303 to Stripe; 303 to /pay/unavailable when the booking cannot
// be paid (already paid, released, not approved, or billing not set up).
import { isBillingConfigured } from "@/lib/billing/config";
import { billingDeps, errorCode } from "@/lib/billing/deps";
import { startClarityCheckout } from "@/lib/billing/checkout";
import { isUuid } from "@/lib/billing/queries";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const bookingId = url.searchParams.get("booking");
  const unavailable = Response.redirect(new URL("/pay/unavailable", url.origin), 303);
  if (!isBillingConfigured() || !isUuid(bookingId)) return unavailable;
  try {
    const target = await startClarityCheckout(billingDeps(), bookingId, url.origin);
    return Response.redirect(target, 303);
  } catch (error) {
    console.error("clarity checkout failed", errorCode(error));
    return unavailable;
  }
}
