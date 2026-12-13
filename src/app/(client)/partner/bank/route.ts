// GET /partner/bank?referrer=<id>&back=partner|refer
// "Add bank account": sends the person to Stripe's hosted bank form.
//
//   1. The person must make the money choices for this referrer (the
//      partner, or a client company's Owner): referral_can_manage.
//   2. Cash payouts must be switched on (src/lib/payouts/provider.ts). When
//      they are not, the person is sent back with ?bank=off and the page
//      shows "payouts not switched on yet". No Stripe call is made.
//   3. The referrer's Stripe recipient is made once (its id saved, state
//      "pending" until Stripe's webhook says the bank account is ready).
//   4. A fresh one-time link to Stripe's form. Stripe sends the person back
//      to the page they came from; an expired link comes back here (the
//      refresh address) for a new one.
// The portal never sees bank details: only the recipient id.
import { NextResponse, type NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/billing/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { portalUrl } from "@/lib/email/templates/layout";
import { isPayoutsConfigured, stripePayoutProvider } from "@/lib/payouts/provider";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const referrer = params.get("referrer");
  const back = params.get("back") === "refer" ? "/refer" : "/partner";
  const to = (query: string) => NextResponse.redirect(portalUrl(`${back}?bank=${query}`), 303);

  const auth = await getAuth();
  if (!auth.state.signedIn || auth.state.staffRole || auth.state.viewingAs || !isUuid(referrer)) return to("error");
  const { data: allowed } = await auth.supabase.rpc("referral_can_manage", { p_referrer: referrer });
  if (allowed !== true) return to("error");
  if (!isPayoutsConfigured()) return to("off");

  try {
    const admin = createAdminClient();
    const { data: row } = await admin.from("referrers").select("stripe_recipient_id, brand_name").eq("id", referrer).maybeSingle();
    const saved = row as { stripe_recipient_id: string | null; brand_name: string | null } | null;
    const provider = stripePayoutProvider();
    let recipient = saved?.stripe_recipient_id ?? null;
    if (!recipient) {
      recipient = await provider.createRecipient({
        referrerId: referrer, email: auth.email || null, name: saved?.brand_name || auth.email || "MioDio referrer",
      });
      const { error } = await admin.rpc("referrer_set_recipient", { p_referrer: referrer, p_recipient: recipient, p_status: "pending" });
      if (error) throw new Error(error.code ?? "db_error");
    }
    const self = portalUrl(`/partner/bank?referrer=${referrer}&back=${back.slice(1)}`);
    const link = await provider.onboardingLink(recipient, portalUrl(`${back}?bank=done`), self);
    return NextResponse.redirect(link, 303);
  } catch (error) {
    console.error("bank onboarding failed", (error as { code?: string })?.code ?? "unknown");
    return to("error");
  }
}
