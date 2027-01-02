// GET /r/<code>: the portal's own referral link, e.g. https://<portal>/r/acme-co
// (Build spec flow 8, step 1, for links that point at the portal rather
// than the marketing site).
//
// It records the visit (referral_clicks), remembers the code in the referral
// cookie (src/lib/referrals/links.ts), and sends the visitor to the sign-up
// page. When they create their account, /auth/callback reads the cookie and
// links the new lead to the referrer (src/lib/referrals/attribute.ts).
//
// Protections: the code must look like a code (otherwise no cookie, no
// click), and visits are rate limited per IP like the public routes (over
// the limit the visitor is still sent on, just not counted). No Turnstile:
// this is a plain link a person clicks, and it writes only a counter row.
import type { NextRequest } from "next/server";
import { referralVisit } from "@/lib/referrals/visit";

export async function GET(request: NextRequest, ctx: RouteContext<"/r/[code]">) {
  return referralVisit(request, (await ctx.params).code, false);
}
