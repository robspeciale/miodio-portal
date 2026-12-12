// GET /r/<code>: the portal's own referral link, e.g. https://<portal>/r/acme-co
// (Build spec flow 8, step 1, for links that point at the portal rather
// than the marketing site).
//
// It records the visit (referral_clicks), remembers the code in a
// first-party cookie for 90 days (a later link with another code replaces
// it: the last link wins), and sends the visitor to the sign-up page. When
// they create their account, /auth/callback reads the cookie and links the
// new lead to the referrer (src/lib/referrals/attribute.ts).
//
// Protections: the code must look like a code (otherwise no cookie, no
// click), and visits are rate limited per IP like the public routes (over
// the limit the visitor is still sent on, just not counted). No Turnstile:
// this is a plain link a person clicks, and it writes only a counter row.
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { underLimit } from "@/lib/capture/rate-limit";
import { parseCode, REF_COOKIE, REF_COOKIE_DAYS } from "@/lib/referrals/code";
import { SIGN_UP } from "@/lib/auth/route-for";

export async function GET(request: Request, ctx: RouteContext<"/r/[code]">) {
  const code = parseCode((await ctx.params).code);
  const response = NextResponse.redirect(new URL(SIGN_UP, request.url));
  if (!code) return response;

  response.cookies.set(REF_COOKIE, code, {
    maxAge: REF_COOKIE_DAYS * 86_400, httpOnly: true, sameSite: "lax", path: "/",
    secure: new URL(request.url).protocol === "https:",
  });
  // Count the visit. A failure (no server key in local work, database down)
  // never stops the visitor.
  try {
    const db = createAdminClient();
    if (await underLimit(db, "referral_click", clientIpFrom(request.headers))) {
      await db.rpc("referral_record_click", { p_code: code, p_page: `/r/${code}` });
    }
  } catch {
    console.error("referral link click not recorded");
  }
  return response;
}
