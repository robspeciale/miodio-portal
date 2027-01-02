// POST /api/intake/order: the visitor skips the free call and buys the order
// shown in their chat, or sends it to the team for a price.
// The contract is in docs/intake-chat-api.md. Same protections as the chat
// (allowed sites, JSON only, size cap, rate limit, strict checks, Turnstile,
// the visitor's own sign-in and chat); the work is in src/lib/intake/order.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { scheduleBrief } from "@/lib/intake/brief";
import { hadCall } from "@/lib/intake/no-chat";
import { orderFromChat } from "@/lib/intake/order";
import { supabaseIntakeStore } from "@/lib/intake/store";
import { parseOrder } from "@/lib/intake/validate";
import { realPlaceDeps } from "@/lib/orders/store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_order", bucket: "intake_order", maxBytes: 8 * 1024, parse: parseOrder, signedIn: true },
    async (input, { db, ip, userId }) => {
      if (!userId) return fail(request, 401, "unauthorized");
      const { loadSession, saveTurn } = supabaseIntakeStore(db);
      const result = await orderFromChat(
        { ...input, userId, ip, userAgent: request.headers.get("user-agent") },
        { ...realPlaceDeps(db), loadSession, saveTurn, scheduleBrief, hadCall: (email) => hadCall(db, email) },
      );
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, ...result });
    },
  );
}
