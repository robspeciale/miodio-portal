// POST /api/capture/calculator: "email me my results" from the cost calculator.
//
// Request (JSON):
//   { "email": "ana@example.com",
//     "inputs": { "hoursPerWeek": 6, "people": 3, "task": "invoices" },
//                                      // the calculator's fields: at most 30,
//                                      // each a number, true/false or short text
//     "annualCostCents": 2340000,      // the result shown, in whole cents
//     "hourlyRateCents": 7500,         // optional, default $75
//     "newsletter": true,              // optional: the newsletter box was ticked
//     "consentVersion": "2026-12-v1",  // required when newsletter is true
//     "turnstileToken": "<from the Turnstile widget>" }
// Answer: 200 { "ok": true }. Errors: see src/lib/capture/public-route.ts.
// The result is saved to calculator_results with emailed_at empty; sending
// the email is left to the email job (Resend is not wired up yet).
import { handlePublicPost, preflight } from "@/lib/capture/public-route";
import { parseCalculator } from "@/lib/capture/validate";
import { check, subscribe } from "@/lib/capture/writes";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "calculator", bucket: "calculator", maxBytes: 16 * 1024, parse: parseCalculator },
    async (input, { db, ip }) => {
      check(
        await db.from("calculator_results").insert({
          email: input.email,
          inputs: input.inputs,
          annual_cost_cents: input.annualCostCents,
          hourly_rate_cents: input.hourlyRateCents,
        }),
      );
      if (input.newsletter) await subscribe(db, input.email, "calculator", input.newsletter.consentVersion, ip, input.newsletter);
    },
  );
}
