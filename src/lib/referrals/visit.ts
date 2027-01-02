// What happens when someone arrives with a referral code, by a link
// (/r/<code>) or by typing it on the sign-up page (/r?code=...): remember the
// code in the cookie, count the visit, and go on to sign-up.
import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { underLimit } from "@/lib/capture/rate-limit";
import { SIGN_UP } from "@/lib/auth/route-for";
import { parseCode, REF_COOKIE_DAYS } from "./code";
import { addLink, linkCookieOptions, REFS_COOKIE } from "./links";

export async function referralVisit(request: NextRequest, rawCode: unknown, typed: boolean) {
  const code = parseCode(rawCode);
  const to = new URL(SIGN_UP, request.url);
  // Tell a person who typed a code what happened with it.
  if (typed) to.searchParams.set("code", code ? "saved" : "invalid");
  const response = NextResponse.redirect(to);
  if (!code) return response;

  let days = REF_COOKIE_DAYS;
  // Count the visit, and read how long links are remembered (a team setting).
  // A failure (no server key in local work, database down) never stops the
  // visitor; the cookie then lasts the usual 90 days.
  try {
    const db = createAdminClient();
    const { data } = await db.from("settings").select("value").eq("key", "referrals").maybeSingle();
    const saved = (data as { value?: { cookie_days?: unknown } } | null)?.value?.cookie_days;
    if (typeof saved === "number" && saved >= 1 && saved <= 365) days = saved;
    if (await underLimit(db, "referral_click", clientIpFrom(request.headers))) {
      await db.rpc("referral_record_click", { p_code: code, p_page: typed ? "/r" : `/r/${code}` });
    }
  } catch {
    console.error("referral link click not recorded");
  }
  response.cookies.set(REFS_COOKIE, addLink(request.cookies.get(REFS_COOKIE)?.value, code, typed), linkCookieOptions(new URL(request.url), days));
  return response;
}
