// POST /api/webhooks/resend: Resend tells us about bounces, complaints and
// unsubscribes, so the newsletter stops writing to those addresses.
//
// Set up in Resend (Webhooks > Add endpoint):
//   URL:     https://app.miodiollc.com/api/webhooks/resend
//   Events:  email.bounced, email.complained, contact.updated
//   Secret:  the endpoint's signing secret ("whsec_..."), saved on Vercel
//            as RESEND_WEBHOOK_SECRET.
//
// Order (Build spec, webhook rules): signature first (src/lib/newsletter/
// webhook.ts), then each event processed once (public.newsletter_resend_event
// saves the event id and changes the contact in one step), and a fast answer.
// Answers: 200 { ok } (also for repeats and events we do not use), 400 for
// a bad signature or body, 413 when too big, 500 on a server error (Resend
// retries), 503 when the secret is not set.
import { readCapped } from "@/lib/capture/public-route";
import { createAdminClient } from "@/lib/supabase/admin";
import { readResendEvent, verifyResendSignature } from "@/lib/newsletter/webhook";

const answer = (status: number, body: object) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return answer(503, { ok: false, error: "not_configured" });
  // The raw text exactly as sent: the signature is over these bytes.
  const raw = await readCapped(request, 256 * 1024);
  if (raw === null) return answer(413, { ok: false, error: "payload_too_large" });

  const id = request.headers.get("svix-id");
  const signed = verifyResendSignature(raw, {
    id, timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature"),
  }, secret);
  if (!signed || !id) return answer(400, { ok: false, error: "bad_signature" });
  const event = readResendEvent(raw);
  if (!event) return answer(400, { ok: false, error: "invalid_request" });

  try {
    const { data, error } = await createAdminClient().rpc("newsletter_resend_event", {
      p_id: id, p_type: event.type, p_email: event.email, p_status: event.status,
    });
    if (error) throw Object.assign(new Error("Database call failed"), { code: error.code });
    return answer(200, { ok: true, result: data });
  } catch (error) {
    // The error code only: never the address.
    console.error("resend webhook failed", (error as { code?: string })?.code ?? "unknown");
    return answer(500, { ok: false, error: "server_error" });
  }
}
