// POST /api/intake/chat: one message of the site's Intake Chat.
//
// The marketing site's chat calls this for every visitor message. The full
// contract for the website team is docs/intake-chat-api.md. In short:
//   headers: Content-Type: application/json
//            Authorization: Bearer <the visitor's (anonymous) Supabase token>
//   body:    { intakeSessionId?, message, answers?, budget?, recommendations?,
//              referralCode?, trafficSource?, turnstileToken }
//   200 { ok: true, mode: "ai", intakeSessionId, livePlanId, reply,
//         recommendations?, alternatives?, askBudget?, soFar?, offerBooking?,
//         bookingTimes?, checkout? }
//   200 { ok: true, mode: "scripted", intakeSessionId, livePlanId }
//        the AI is paused: the site runs its scripted chat (never an error)
//   401 unauthorized  no valid sign-in token
//   404 not_found     no such chat, or not this visitor's
//   other errors: as every capture route (src/lib/capture/public-route.ts)
//
// Protections, the same as the capture routes: allowed sites only (CORS),
// JSON only, a size cap, a per-IP rate limit, strict input checks and
// Cloudflare Turnstile on every message; then the visitor's sign-in, and the
// chat must be theirs. The AI work is in src/lib/intake/chat.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { parseChat } from "@/lib/intake/validate";
import { chatTurn } from "@/lib/intake/chat";
import { realShop } from "@/lib/intake/pay-store";
import { realChatDeps } from "@/lib/intake/store";
import { loadOwned } from "@/lib/orders/store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_chat", bucket: "intake_chat", maxBytes: 16 * 1024, parse: parseChat, signedIn: true },
    async (input, { db, userId }) => {
      if (!userId) return fail(request, 401, "unauthorized");
      const result = await chatTurn({ ...input, userId }, { ...realChatDeps(db), shop: () => realShop(db), owned: (orgId) => loadOwned(db, orgId) });
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, ...result });
    },
  );
}
