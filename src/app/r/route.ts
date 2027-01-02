// GET /r?code=<code>: the "Have a referral code?" box on the sign-up page.
// Same as a link (/r/<code>), but the code counts as TYPED, and a typed code
// wins over a link.
import type { NextRequest } from "next/server";
import { referralVisit } from "@/lib/referrals/visit";

export async function GET(request: NextRequest) {
  return referralVisit(request, request.nextUrl.searchParams.get("code"), true);
}
