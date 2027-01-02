// POST /api/webhooks/calcom: Cal.com tells us about bookings.
//
// Set up in Cal.com (Settings > Developer > Webhooks):
//   URL:     https://app.miodiollc.com/api/webhooks/calcom
//   Secret:  the same value as CALCOM_WEBHOOK_SECRET on Vercel
//   Events:  Booking created, Booking requested, Booking rescheduled,
//            Booking cancelled, Booking rejected
// and list the tracked event types in CALCOM_EVENT_TYPES
// ("<id>=clarity_remote,<id>=clarity_onsite,<id>=kickoff,<id>=plan_review").
//
// Steps (plan, "Webhook rules"): check the signature before reading the
// body; process each event once; answer fast.
//   1. The signature must match (src/lib/capture/calcom.ts), or 401.
//   2. The event is saved to bookings and linked to the lead by the
//      attendee's email; a note goes on the lead's deal. A Strategy Session
//      starts "held": in stage 1 that note is the alert to the deal's owner,
//      who sends a Stripe payment link by hand and then confirms or declines
//      the booking from the leads list (public.decide_held_booking). The
//      deal's owner (or else the host) also gets an alert in the portal and
//      by the channels they chose (src/lib/alerts), after the answer.
//   3. A Strategy Session from someone with no account gets a "set up your
//      account" email; confirming it creates their free lead account and
//      links the booking (plan, flow 1: "Confirming the email, from the plan
//      or from a booking...").
// Answers: 200 { "ok": true } (also for events we do not track), 400 for a
// malformed body, 401 for a bad signature, 413 if too big, 500 on a server
// error (Cal.com may then deliver it again; a repeat changes nothing).
import { readCapped } from "@/lib/capture/public-route";
import { parseCalWebhook, SIGNATURE_HEADER, verifyCalSignature } from "@/lib/capture/calcom";
import { createAdminClient } from "@/lib/supabase/admin";
import { recordBooking, recordChatReview, recordPlanReview, sendAccountLink } from "@/lib/capture/writes";
import { alertAfter } from "@/lib/alerts/dispatch";
import { scheduleBriefForOrg } from "@/lib/intake/brief";

const answer = (status: number, body: object) => Response.json(body, { status });

export async function POST(request: Request) {
  const raw = await readCapped(request, 256 * 1024);
  if (raw === null) return answer(413, { ok: false, error: "payload_too_large" });
  if (!verifyCalSignature(raw, request.headers.get(SIGNATURE_HEADER), process.env.CALCOM_WEBHOOK_SECRET)) {
    return answer(401, { ok: false, error: "bad_signature" });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer(400, { ok: false, error: "invalid_request" });
  }
  const parsed = parseCalWebhook(body);
  if (parsed.kind === "invalid") return answer(400, { ok: false, error: "invalid_request" });
  if (parsed.kind === "ignore") return answer(200, { ok: true });
  const b = parsed.booking;

  try {
    const db = createAdminClient();
    // Booked from the website chat: also tie it to that chat.
    const fromChat = b.chatId && b.trigger === "BOOKING_CREATED" ? await recordChatReview(db, b.chatId, b) : null;
    // A new Clarity Call without a chat: the person becomes a lead too.
    const newReview = !fromChat && b.bookingType === "plan_review" && b.trigger === "BOOKING_CREATED";
    const saved = fromChat ?? (newReview ? await recordPlanReview(db, b) : await recordBooking(db, {
      p_trigger: b.trigger,
      p_uid: b.uid,
      p_previous_uid: b.previousUid,
      p_booking_type: b.bookingType,
      p_event_type_id: b.eventTypeId,
      p_starts: b.starts,
      p_ends: b.ends,
      p_attendee_name: b.attendeeName,
      p_attendee_email: b.attendeeEmail,
      p_host_email: b.hostEmail,
      p_host_name: b.hostName,
    }));
    // A new Strategy Session is held: alert the deal's owner. The database
    // decides who that is, and checks the booking is still held.
    if (saved.result === "created" && saved.booking_id
        && (b.bookingType === "clarity_remote" || b.bookingType === "clarity_onsite")) {
      alertAfter({ type: "bookingHeld", bookingId: saved.booking_id, orgId: saved.org_id ?? null });
      // A lead who already has an account booked: a fresh brief for the
      // host, after the response (src/lib/intake/brief.ts).
      if (saved.org_id) scheduleBriefForOrg(saved.org_id);
    }
    // A free Clarity Call sends no portal invite, only the call invitation.
    if (saved.needs_account && b.attendeeEmail && b.bookingType !== "plan_review") {
      // The booking is already saved, so a failed email must not make Cal.com
      // send the event again (the repeat would be a no-op anyway).
      await sendAccountLink(db, b.attendeeEmail, new URL(request.url).origin).catch((error) =>
        console.error("calcom account email failed", (error as { code?: string })?.code ?? "unknown"),
      );
    }
    return answer(200, { ok: true });
  } catch (error) {
    console.error("calcom webhook failed", (error as { code?: string })?.code ?? "unknown");
    return answer(500, { ok: false, error: "server_error" });
  }
}
