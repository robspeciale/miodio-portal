// POST /api/partners/apply: the marketing site's "Become a partner" form
// (plan "What partners see"; Build spec affiliates.manage approves partners).
// Signed-in people apply on the portal's /partner page instead.
//
// Request (JSON), see docs/partners-api.md:
//   { "email", "name", "brand"?, "website"?, "promotion"?,
//     "termsVersion": "2027-01-partner", // the partner terms the site showed
//     "turnstileToken" }
// Answer: 200 { "ok": true } also when the address already applied or is a
// partner (the answer never says who is in the program). The team is
// alerted to review it. Errors: the same gates as every public route
// (src/lib/capture/public-route.ts): origin, JSON only, size, 3 per hour
// per IP, strict input, Turnstile.
import { handlePublicPost, preflight } from "@/lib/capture/public-route";
import { parsePublicApplication } from "@/lib/payouts/validate";
import { alertAfter } from "@/lib/alerts/dispatch";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "partner_apply", bucket: "partner_apply", maxBytes: 4 * 1024, parse: parsePublicApplication },
    async (input, { db, ip }) => {
      const { error } = await db.rpc("partner_apply_public", {
        p_email: input.email, p_name: input.name, p_brand: input.brand, p_website: input.website,
        p_promotion: input.promotion, p_terms_version: input.termsVersion,
        // Saved with the acceptance of the terms.
        p_user_agent: request.headers.get("user-agent"), p_ip: ip,
      });
      // 23505: already applied or already a partner. Answered like a success.
      if (error && error.code !== "23505") throw Object.assign(new Error("Database call failed"), { code: error.code });
      if (!error) alertAfter({ type: "partnerApplied" });
    },
  );
}
