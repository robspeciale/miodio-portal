// POST /api/capture/subscribe: newsletter signup from the marketing site.
//
// Request (JSON):
//   { "email": "ana@example.com",
//     "consent": true,                  // the consent box was ticked (required)
//     "consentVersion": "2026-12-v1",   // which wording of the box was shown
//     "consentPrechecked": true,        // optional: the box was already ticked on screen
//     "country": "US",                  // optional: the country the site used for that
//     "source": "site_footer",          // optional; see SUBSCRIBE_SOURCES
//     "turnstileToken": "<from the Turnstile widget>" }
// Answer: 200 { "ok": true } whether or not the address was already on the
// list (the form never reveals that). Errors: see src/lib/capture/public-route.ts.
// The exit offer calls this with source "exit_offer" (docs/toolkit-newsletter-api.md).
// Single opt-in at launch: the plan asks for the consent record (wording,
// time, IP), not a confirmation email.
import { handlePublicPost, preflight } from "@/lib/capture/public-route";
import { parseSubscribe } from "@/lib/capture/validate";
import { subscribe } from "@/lib/capture/writes";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "subscribe", bucket: "subscribe", maxBytes: 4 * 1024, parse: parseSubscribe },
    async (input, { db, ip }) => {
      await subscribe(db, input.email, input.source, input.consentVersion, ip, input);
    },
  );
}
