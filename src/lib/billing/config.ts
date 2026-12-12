// The Stripe connection: is billing set up, and the one Stripe client the
// server uses.
//
// Three environment variables (see .env.example):
//   STRIPE_SECRET_KEY                   server only: every Stripe call
//   STRIPE_WEBHOOK_SECRET               server only: checks webhook signatures
//   NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY  the browser's key for Stripe's
//                                       Payment Element (safe to show)
// When any of them is missing, isBillingConfigured() says no, and every
// billing screen shows a calm "Billing is not set up yet" panel instead of
// crashing (src/components/billing/not-set-up.tsx).
//
// The Stripe library ("stripe" on npm, version 23.3.0 when this was
// written) is pinned to the API version its types describe, so the types
// and Stripe's answers always match. Upgrading the package means reading
// its CHANGELOG and moving this constant on purpose.
import "server-only";
import Stripe from "stripe";

// The API version the installed "stripe" package was built for
// (node_modules/stripe/esm/apiVersion.js).
export const STRIPE_API_VERSION = "2026-11-18.endive" as const;

// Thrown by getStripe() when the keys are missing; pages check
// isBillingConfigured() first, so people never see this.
export class BillingNotConfigured extends Error {
  constructor() {
    super("Stripe is not configured");
  }
}

export function isBillingConfigured(): boolean {
  return Boolean(
    process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET && process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  );
}

// The browser's key, handed to the Payment Element by the pages.
export function publishableKey(): string | null {
  return process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || null;
}

// One client per server process, made the first time it is needed (never
// at import time, so a build without keys still works).
let client: Stripe | null = null;

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new BillingNotConfigured();
  if (!client) {
    client = new Stripe(key, {
      apiVersion: STRIPE_API_VERSION,
      // Stripe retries a failed network call itself, with the same
      // idempotency key, so a retry never charges twice.
      maxNetworkRetries: 2,
      appInfo: { name: "miodio-portal" },
    });
  }
  return client;
}
