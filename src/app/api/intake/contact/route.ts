// POST /api/intake/contact: the visitor leaves their name and email so the
// team can get in touch. The contract is in docs/intake-chat-api.md. Same
// protections as the chat (allowed sites, JSON only, size cap, rate limit,
// strict checks, Turnstile, the visitor's own sign-in and chat); the work is
// in src/lib/intake/contact.ts.
import { fail, handlePublicPost, preflight, reply } from "@/lib/capture/public-route";
import { parseContact } from "@/lib/intake/validate";
import { visitorFrom } from "@/lib/intake/visitor";
import { saveContact } from "@/lib/intake/contact";
import { realContactDeps } from "@/lib/intake/store";

export const OPTIONS = preflight;

export function POST(request: Request) {
  return handlePublicPost(
    request,
    { route: "intake_contact", bucket: "intake_contact", maxBytes: 4 * 1024, parse: parseContact },
    async (input, { db, portalOrigin }) => {
      const userId = await visitorFrom(db, request.headers.get("authorization"));
      if (!userId) return fail(request, 401, "unauthorized");
      const result = await saveContact({ ...input, userId }, realContactDeps(portalOrigin, db));
      if ("notFound" in result) return fail(request, 404, "not_found");
      return reply(request, 200, { ok: true, ...result });
    },
  );
}
