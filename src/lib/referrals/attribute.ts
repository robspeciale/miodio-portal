// Links a brand-new lead company to its referrer (Build spec flow 8, step 2),
// right after /auth/callback created the lead account (finishLeadSignup in
// src/lib/capture/writes.ts). The database decides who wins
// (public.referral_attribute_new_lead): a running reservation, else the last
// valid code: one they typed first, then links from the cookie and the site
// chat, newest first. It also blocks self-referrals and people MioDio already
// knew, and holds a shared email domain for review.
// The referrer's people get a "your referral joined" alert.
// Never throws: a failure here must not stop anyone signing in.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { alertAfter } from "../alerts/dispatch";
import type { UsedLink } from "./links";

export async function attributeReferral(db: SupabaseClient, orgId: string, userId: string, links: UsedLink[]): Promise<void> {
  try {
    const { data, error } = await db.rpc("referral_attribute_new_lead", {
      p_org: orgId, p_user: userId, p_links: links,
    });
    if (error) throw Object.assign(new Error("attribution"), { code: error.code });
    const result = data as { referral_id?: string; referrer_org?: string | null } | null;
    if (result?.referrer_org) alertAfter({ type: "referralJoined", referrerOrgId: result.referrer_org });
    else if (result?.referral_id) {
      // A partner's referral (a partner has no company): look up the
      // partner and alert them (stage 3, src/lib/payouts/alerts.ts).
      const { data: row } = await db.from("referrals").select("referrer_id").eq("id", result.referral_id).maybeSingle();
      const referrerId = (row as { referrer_id?: string } | null)?.referrer_id;
      if (referrerId) alertAfter({ type: "partnerReferralJoined", referrerId });
    }
  } catch (error) {
    console.error("referral attribution failed", (error as { code?: string })?.code ?? "unknown");
  }
}
