// POST /api/intake/session: the visitor picks a time for a paid Strategy Session.
// The time is held and the answer carries Stripe's payment page.
// The contract is in docs/intake-chat-api.md. Same protections as the chat
// (allowed sites, JSON only, size cap, rate limit, strict checks, Turnstile,
// the visitor's own sign-in and chat); the work is in src/lib/intake/session.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { parseSession } from "@/lib/intake/validate";
import { chatFor } from "@/lib/intake/no-chat";
import { visitorFrom } from "@/lib/intake/visitor";
import { holdSession } from "@/lib/intake/session";
import { realSessionDeps } from "@/lib/intake/pay-store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_session", bucket: "intake_session", maxBytes: 8 * 1024, parse: parseSession },
    async (input, { db, portalOrigin }) => {
      const userId = await visitorFrom(db, request.headers.get("authorization"));
      if (!userId) return fail(request, 401, "unauthorized");
      const intakeSessionId = await chatFor(db, userId, input);
      const result = await holdSession({ ...input, intakeSessionId, userId }, realSessionDeps(portalOrigin, db));
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, intakeSessionId, ...result });
    },
  );
}
