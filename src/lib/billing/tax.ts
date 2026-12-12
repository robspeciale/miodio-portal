// Sales tax: THE one place that decides whether a Stripe request asks
// Stripe Tax to add tax.
//
// Build spec, "Stripe specifics > Sales tax": sales tax is OFF at launch
// (settings row sales_tax_enabled = false). While it is off, the server
// never sets automatic_tax on any Stripe request, so Stripe works out no tax
// and Stripe Tax charges nothing. Every function in src/lib/billing that
// builds an invoice, a Checkout Session or a care plan subscription spreads
// the result of automaticTax() into its request, and nothing else in the
// code writes "automatic_tax". tests/billing-tax.test.ts records every
// request body the billing code sends and checks this.
//
// Turning it on (superadmin, Billing settings) is allowed only when
// Stripe's tax settings report "active" AND the superadmin ticked that the
// state registrations are added in Stripe (canTurnOnSalesTax below).

// What to add to an invoice, Checkout Session or subscription request.
// Off: nothing at all (not even "enabled: false").
export function automaticTax(enabled: boolean): { automatic_tax?: { enabled: true } } {
  return enabled ? { automatic_tax: { enabled: true } } : {};
}

// The one exception, used only at the moment the switch is flipped, for a
// care plan that is already running: on -> enabled true; off -> enabled
// false, sent ONLY to plans that had tax on (none exist while the switch
// has never been on, so at launch this never sends anything).
export function runningPlanTaxChange(enabled: boolean): { automatic_tax: { enabled: boolean } } {
  return { automatic_tax: { enabled } };
}

// Extra customer settings once tax is on: Stripe checks right away that it
// can place the address, so a client whose address it cannot place is asked
// to correct it before an invoice is finalized. Off: nothing.
export function customerTax(enabled: boolean): { tax?: { validate_location: "immediately" } } {
  return enabled ? { tax: { validate_location: "immediately" } } : {};
}

// Checkout needs the buyer's address to work out tax. Off: nothing extra.
export function checkoutTax(enabled: boolean): {
  automatic_tax?: { enabled: true };
  billing_address_collection?: "required";
} {
  return enabled ? { ...automaticTax(true), billing_address_collection: "required" } : {};
}

// The guard on the switch. stripeStatus is Stripe's tax settings status
// ("active" or "pending"); confirmed is the superadmin's tick.
export function canTurnOnSalesTax(stripeStatus: string | null, confirmed: boolean): boolean {
  return stripeStatus === "active" && confirmed === true;
}

// Sum of the tax amounts Stripe lists, in cents (an invoice's total_taxes
// or a line's taxes). Empty or missing means 0.
export function sumTaxes(taxes: { amount: number }[] | null | undefined): number {
  return (taxes ?? []).reduce((sum, t) => sum + (Number.isFinite(t.amount) ? t.amount : 0), 0);
}
