// POST /api/intake/book: the visitor picks a time for the free plan review.
// The contract is in docs/intake-chat-api.md. Same protections as the chat
// (allowed sites, JSON only, size cap, rate limit, strict checks, Turnstile,
// the visitor's own sign-in and chat); the work is in src/lib/intake/book.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { parseBook } from "@/lib/intake/validate";
import { visitorFrom } from "@/lib/intake/visitor";
import { bookPlanReview } from "@/lib/intake/book";
import { realBookDeps } from "@/lib/intake/store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_book", bucket: "intake_book", maxBytes: 4 * 1024, parse: parseBook },
    async (input, { db, portalOrigin }) => {
      const userId = await visitorFrom(db, request.headers.get("authorization"));
      if (!userId) return fail(request, 401, "unauthorized");
      const result = await bookPlanReview({ ...input, userId }, realBookDeps(portalOrigin, db));
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, ...result });
    },
  );
}
