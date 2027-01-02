// What the card payment (billing/checkout.ts) and the bank payment (pay.ts) of
// a Strategy Session have in common.
import "server-only";
import type Stripe from "stripe";
import { errorCode, type BillingDeps } from "../billing/deps";
import type { BookingRow } from "../billing/store";
import { prepEmail } from "./emails";
import { priceOf, type Method, type SessionOrder } from "./order";

// One line on Stripe's page, for exactly the price our own page showed.
export const sessionLineItem = (order: SessionOrder, method: Method): Stripe.Checkout.SessionCreateParams.LineItem => ({
  quantity: 1,
  price_data: {
    currency: "usd", unit_amount: priceOf(order.lines ?? [], method),
    product_data: { name: (order.lines ?? []).map((l) => l.description).join(" + ") },
  },
});

// MioDio's look on Stripe's page, the same as for proposals (agreements/proposal-pay.ts).
export const miodioLook = (origin: string): Stripe.Checkout.SessionCreateParams.BrandingSettings => ({
  display_name: "MioDio LLC", button_color: "#0A84FF", background_color: "#FFFFFF", border_style: "rounded",
  font_family: "inter", logo: { type: "url", url: `${origin}/MioDio-Logo-Color.png` },
});

// The preparation page by email, to everyone who booked. An email that fails
// never undoes a booking.
export async function sendPrep(deps: Pick<BillingDeps, "email">, order: SessionOrder, booking: BookingRow): Promise<void> {
  await deps.email(prepEmail(order, booking)).catch((e) => console.error("preparation email failed", errorCode(e)));
}
