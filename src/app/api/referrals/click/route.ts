// POST /api/referrals/click: the marketing site records a visit that arrived
// with a referral code (?ref=<code>), Build spec flow 8 step 1.
//
// Request (JSON):
//   { "code": "acme-co",                   // the ?ref= value, 3-32 of A-Z a-z 0-9 - _
//     "page": "/pricing",                  // optional: the landing page path only
//     "turnstileToken": "<from the Turnstile widget>" }
// Answer: 200 { "ok": true } whether or not the code exists (the answer never
// says which codes are real). Errors: see src/lib/capture/public-route.ts
// (the same gates as every public route: origin, JSON only, size, rate
// limit per IP, strict input, Turnstile).
// The 90-day cookie that remembers the code is the SITE's job, and the site
// passes the code on (docs/referrals-api.md).
import { handlePublicPost, preflight } from "@/lib/capture/public-route";
import { parseClick } from "@/lib/referrals/validate";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "referral_click", bucket: "referral_click", maxBytes: 2 * 1024, parse: parseClick },
    async (input, { db }) => {
      const { error } = await db.rpc("referral_record_click", { p_code: input.code, p_page: input.page });
      // Only the error's code travels (the route logs it and answers 500).
      if (error) throw Object.assign(new Error("Database call failed"), { code: error.code });
    },
  );
}
