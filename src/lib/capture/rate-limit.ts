// Per-visitor rate limits for the public routes.
//
// Vercel runs many short-lived copies of the server, so a counter kept in
// memory would reset all the time. The count lives in the database instead
// (public.capture_rate_limit, migration 20261208001200): one row per route,
// visitor and time window.
//
// The visitor is identified by a SHA-256 fingerprint of their IP address (or
// of their email, for the "one email per address" limit), never the raw
// value, and rows older than a day are cleared.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// How many requests each route allows per visitor, per window.
export const LIMITS = {
  subscribe: { limit: 5, windowSeconds: 600 }, // 5 signups per 10 minutes per IP
  calculator: { limit: 10, windowSeconds: 600 }, // 10 saved results per 10 minutes per IP
  plan: { limit: 5, windowSeconds: 600 }, // 5 "email me my plan" per 10 minutes per IP
  plan_email: { limit: 3, windowSeconds: 3600 }, // 3 account emails per hour per address
  signup: { limit: 5, windowSeconds: 3600 }, // 5 "create account" tries per hour per IP (/sign-up)
  intake_chat: { limit: 40, windowSeconds: 600 }, // 40 chat messages per 10 minutes per IP (/api/intake/chat)
  intake_book: { limit: 10, windowSeconds: 3600 }, // 10 Clarity Call bookings tried per hour per IP (/api/intake/book)
  intake_times: { limit: 60, windowSeconds: 600 }, // 60 looks at the open times per 10 minutes per IP (/api/intake/times)
  intake_session: { limit: 10, windowSeconds: 3600 }, // 10 Strategy Session times held per hour per IP (/api/intake/session)
  intake_buy: { limit: 10, windowSeconds: 3600 }, // 10 "sign and pay" links per hour per IP (/api/intake/buy)
  intake_order: { limit: 20, windowSeconds: 3600 }, // 20 orders sent per hour per IP (/api/intake/order)
  portal_chat: { limit: 40, windowSeconds: 600 }, // 40 messages per 10 minutes per person (the portal's order chat)
  portal_order: { limit: 20, windowSeconds: 3600 }, // 20 orders, calls and messages per hour per person (the portal's order page)
  intake_contact: { limit: 10, windowSeconds: 3600 }, // 10 "get in touch with me" per hour per IP (/api/intake/contact)
  toolkit_click: { limit: 30, windowSeconds: 600 }, // 30 counted toolkit clicks per 10 minutes per IP (/api/toolkit/open)
  referral_click: { limit: 20, windowSeconds: 600 }, // 20 referral visits per 10 minutes per IP (/api/referrals/click, /r/<code>)
  partner_apply: { limit: 3, windowSeconds: 3600 }, // 3 partner applications per hour per IP (/api/partners/apply)
  session_page: { limit: 30, windowSeconds: 3600 }, // 30 steps on the Strategy Session page per hour per IP (/strategy-session/<code>)
  proposal_code: { limit: 10, windowSeconds: 3600 }, // 10 "send me a code" per hour per IP (/o/<code>)
  proposal_verify: { limit: 30, windowSeconds: 3600 }, // 30 typed codes per hour per IP (/o/<code>)
  document_verify: { limit: 30, windowSeconds: 600 }, // 30 file checks per 10 minutes per IP (/verify)
  proposal_pay: { limit: 20, windowSeconds: 3600 }, // 20 "pay now" per hour per IP (/o/<code>)
} as const;
export type Bucket = keyof typeof LIMITS;

// The fingerprint stored instead of the IP or email. A missing IP (which
// should not happen on Vercel) shares one "unknown" counter.
export function fingerprint(value: string | null): string {
  return createHash("sha256").update(value ?? "unknown").digest("hex");
}

// Counts this request. True = go ahead; false = too many, refuse it.
// A database error is thrown, so the route answers with a generic error
// rather than letting the request through unchecked.
export async function underLimit(
  db: Pick<SupabaseClient, "rpc">,
  bucket: Bucket,
  value: string | null,
): Promise<boolean> {
  const { limit, windowSeconds } = LIMITS[bucket];
  const { data, error } = await db.rpc("capture_rate_limit", {
    p_bucket: bucket,
    p_key_hash: fingerprint(value),
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new Error("Rate limit check failed");
  return data === true;
}
