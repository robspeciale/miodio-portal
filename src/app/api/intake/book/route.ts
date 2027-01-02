// POST /api/intake/book: the visitor picks a time for the free Clarity Call.
// The contract is in docs/intake-chat-api.md. Same protections as the chat
// (allowed sites, JSON only, size cap, rate limit, strict checks, Turnstile,
// the visitor's own sign-in and chat); the work is in src/lib/intake/book.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { parseBook } from "@/lib/intake/validate";
import { ALREADY, chatFor, hasComingCall } from "@/lib/intake/no-chat";
import { visitorFrom } from "@/lib/intake/visitor";
import { bookPlanReview } from "@/lib/intake/book";
import { realBookDeps } from "@/lib/intake/store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_book", bucket: "intake_book", maxBytes: 8 * 1024, parse: parseBook },
    async (input, { db }) => {
      const userId = await visitorFrom(db, request.headers.get("authorization"));
      if (!userId) return fail(request, 401, "unauthorized");
      // Without a chat, one call at a time per email address, like on /book.
      if (!input.intakeSessionId && (await hasComingCall(db, input.email))) {
        return reply(request, 200, { ok: true, status: "already", reply: ALREADY });
      }
      const intakeSessionId = await chatFor(db, userId, input);
      const result = await bookPlanReview({ ...input, intakeSessionId, userId }, realBookDeps(db));
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, intakeSessionId, ...result });
    },
  );
}
