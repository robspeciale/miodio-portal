// Links a brand-new lead company to its referrer (Build spec flow 8, step 2),
// right after /auth/callback created the lead account (finishLeadSignup in
// src/lib/capture/writes.ts). The database decides who wins
// (public.referral_attribute_new_lead): a running reservation, else the code
// saved with the site chat, else the portal's referral cookie. It also blocks
// self-referrals and holds a shared email domain for review.
// The referrer's people get a "your referral joined" alert.
// Never throws: a failure here must not stop anyone signing in.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { alertAfter } from "../alerts/dispatch";
import { parseCode } from "./code";

export async function attributeReferral(db: SupabaseClient, orgId: string, userId: string, refCode: string | null): Promise<void> {
  try {
    const { data, error } = await db.rpc("referral_attribute_new_lead", {
      p_org: orgId, p_user: userId, p_cookie_code: parseCode(refCode),
    });
    if (error) throw Object.assign(new Error("attribution"), { code: error.code });
    const result = data as { referrer_org?: string | null } | null;
    if (result?.referrer_org) alertAfter({ type: "referralJoined", referrerOrgId: result.referrer_org });
  } catch (error) {
    console.error("referral attribution failed", (error as { code?: string })?.code ?? "unknown");
  }
}
