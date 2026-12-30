// POST /api/intake/buy: the visitor picks a service to start with now. The
// answer carries the page where they sign the agreement and pay.
// The contract is in docs/intake-chat-api.md. Same protections as the chat
// (allowed sites, JSON only, size cap, rate limit, strict checks, Turnstile,
// the visitor's own sign-in and chat); the work is in src/lib/intake/buy.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { parseBuy } from "@/lib/intake/validate";
import { visitorFrom } from "@/lib/intake/visitor";
import { buyService } from "@/lib/intake/buy";
import { realBuyDeps } from "@/lib/intake/pay-store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_buy", bucket: "intake_buy", maxBytes: 4 * 1024, parse: parseBuy },
    async (input, { db }) => {
      const userId = await visitorFrom(db, request.headers.get("authorization"));
      if (!userId) return fail(request, 401, "unauthorized");
      const result = await buyService({ ...input, userId }, realBuyDeps(db));
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, ...result });
    },
  );
}
