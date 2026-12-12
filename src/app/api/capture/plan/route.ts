// POST /api/capture/plan: "Email me my plan" from the site chat.
//
// Request (JSON):
//   { "email": "ana@example.com",
//     "intakeSessionId": "<uuid>",     // the chat, and/or
//     "livePlanId": "<uuid>",          // the Live plan (at least one of the two)
//     "newsletter": true,              // optional: the newsletter box was ticked
//     "consentVersion": "2026-12-v1",  // required when newsletter is true
//     "turnstileToken": "<from the Turnstile widget>" }
// Answers:
//   200 { "ok": true }   the email is saved on the chat and, for a new
//                        address, a "set up your account" email is on its way
//   404 { "ok": false, "error": "not_found" }  no such chat or plan
//   other errors: see src/lib/capture/public-route.ts
// A chat that already belongs to an account answers 200 and changes nothing.
//
// What happens next (plan, flow 1 "Visitor to free lead account"): the
// visitor clicks the emailed link, which confirms the address; the portal's
// /auth/callback then creates the organization marked lead, links the chat
// and the Live plan to it and opens a deal in the CRM
// (capture_finish_lead_signup, migration 20261208001200).
// The AI chat itself (which creates the chat and plan rows) is stage 2.
import { fail, handlePublicPost, preflight } from "@/lib/capture/public-route";
import { underLimit } from "@/lib/capture/rate-limit";
import { parsePlan } from "@/lib/capture/validate";
import { attachPlanEmail, sendAccountLink, subscribe } from "@/lib/capture/writes";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "plan", bucket: "plan", maxBytes: 4 * 1024, parse: parsePlan },
    async (input, { db, ip, portalOrigin }) => {
      // A second limit per address, so nobody can flood one inbox from many IPs.
      if (!(await underLimit(db, "plan_email", input.email))) return fail(request, 429, "rate_limited");

      const status = await attachPlanEmail(db, input.intakeSessionId, input.livePlanId, input.email);
      if (status === "not_found") return fail(request, 404, "not_found");
      if (input.newsletter) await subscribe(db, input.email, "live_plan", input.newsletter.consentVersion, ip, input.newsletter);
      if (status === "pending" && (await sendAccountLink(db, input.email, portalOrigin)) === "rate_limited") {
        return fail(request, 429, "rate_limited");
      }
    },
  );
}
