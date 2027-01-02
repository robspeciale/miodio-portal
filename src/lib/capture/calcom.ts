// Cal.com booking webhooks: checking the signature and reading the event.
//
// Signature (Cal.com documentation, read December 8, 2026):
//   https://cal.com/help/webhooks ("Verifying the authenticity of the
//   received payload") and https://cal.com/docs/core-features/webhooks
//   Cal.com signs each delivery with the webhook's secret key: an HMAC with
//   SHA-256 over the raw request body, sent as a hex string in the header
//   "X-Cal-Signature-256" (no "sha256=" prefix, no timestamp). A webhook
//   saved without a secret sends the text "no-secret-provided", which we
//   always refuse.
// Payload (same pages): { triggerEvent, createdAt, payload: { uid,
//   eventTypeId, type, startTime, endTime, attendees: [{ name, email }],
//   organizer: { name, email }, rescheduleUid (on a reschedule: the uid of
//   the booking it replaces), ... } }.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isObject, readEmail, readUuid } from "./validate";

export const SIGNATURE_HEADER = "x-cal-signature-256";

// True only when the header is exactly the signature of this body with our secret.
export function verifyCalSignature(rawBody: string, header: string | null, secret: string | undefined): boolean {
  if (!secret || !header || !/^[0-9a-f]{64}$/i.test(header)) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  // Compared in constant time, so the answer's timing gives nothing away.
  return timingSafeEqual(expected, Buffer.from(header, "hex"));
}

export type BookingType = "clarity_remote" | "clarity_onsite" | "kickoff" | "plan_review";
const BOOKING_TYPES: readonly BookingType[] = ["clarity_remote", "clarity_onsite", "kickoff", "plan_review"];

// Which Cal.com event types the portal tracks, from CALCOM_EVENT_TYPES,
// e.g. "123=clarity_remote,456=clarity_onsite,789=kickoff,12=plan_review" (the numbers are
// the event type ids shown in Cal.com). Other event types are ignored.
export function eventTypeMap(setting = process.env.CALCOM_EVENT_TYPES ?? ""): Map<string, BookingType> {
  const map = new Map<string, BookingType>();
  for (const pair of setting.split(",")) {
    const [id, type] = pair.split("=").map((s) => s.trim());
    if (id && /^\d{1,20}$/.test(id) && BOOKING_TYPES.includes(type as BookingType)) map.set(id, type as BookingType);
  }
  return map;
}

export const NEW_EVENTS = ["BOOKING_CREATED", "BOOKING_REQUESTED"] as const;
export const END_EVENTS = ["BOOKING_CANCELLED", "BOOKING_REJECTED"] as const;
export const HANDLED_EVENTS = [...NEW_EVENTS, "BOOKING_RESCHEDULED", ...END_EVENTS] as const;
export type CalTrigger = (typeof HANDLED_EVENTS)[number];

export type CalBooking = {
  trigger: CalTrigger;
  uid: string;
  previousUid: string | null;
  eventTypeId: string | null;
  bookingType: BookingType | null; // null only for cancel/reject (not needed there)
  starts: string | null; // ISO time, UTC
  ends: string | null;
  attendeeName: string | null;
  attendeeEmail: string | null;
  hostEmail: string | null;
  hostName: string | null;
  chatId: string | null; // the website chat that booked it (older bookings; the portal now books Clarity Calls itself)
};

const readUid = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v) ? v : null);
const readTime = (v: unknown) => {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};
const readName = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);

// Reads a delivery. Answers:
//   { kind: "booking", booking }  an event we act on;
//   { kind: "ignore" }            a valid event we do not track (another
//                                 trigger, or an event type not in CALCOM_EVENT_TYPES);
//   { kind: "invalid" }           malformed: refuse it.
export function parseCalWebhook(
  body: unknown,
  types: Map<string, BookingType> = eventTypeMap(),
): { kind: "booking"; booking: CalBooking } | { kind: "ignore" } | { kind: "invalid" } {
  if (!isObject(body) || typeof body.triggerEvent !== "string" || !isObject(body.payload)) return { kind: "invalid" };
  const trigger = body.triggerEvent as CalTrigger;
  if (!HANDLED_EVENTS.includes(trigger)) return { kind: "ignore" };
  const p = body.payload;
  const uid = readUid(p.uid);
  if (!uid) return { kind: "invalid" };
  const eventTypeId = typeof p.eventTypeId === "number" || typeof p.eventTypeId === "string" ? String(p.eventTypeId) : null;
  const empty = { previousUid: null, starts: null, ends: null, attendeeName: null, attendeeEmail: null, hostEmail: null, hostName: null, chatId: null };

  // Ending a booking needs only its uid: the database ignores uids it does not know.
  if ((END_EVENTS as readonly string[]).includes(trigger)) {
    return { kind: "booking", booking: { trigger, uid, eventTypeId, bookingType: null, ...empty } };
  }

  const bookingType = eventTypeId ? types.get(eventTypeId) : undefined;
  if (!bookingType) return { kind: "ignore" };

  const attendee = Array.isArray(p.attendees) && isObject(p.attendees[0]) ? p.attendees[0] : null;
  const organizer = isObject(p.organizer) ? p.organizer : null;
  const starts = readTime(p.startTime);
  const ends = readTime(p.endTime);
  const attendeeEmail = readEmail(attendee?.email);
  const previousUid = p.rescheduleUid === undefined || p.rescheduleUid === null ? null : readUid(p.rescheduleUid);
  if (!starts || !ends || ends <= starts || !attendeeEmail) return { kind: "invalid" };
  if (p.rescheduleUid !== undefined && p.rescheduleUid !== null && !previousUid) return { kind: "invalid" };

  return {
    kind: "booking",
    booking: {
      trigger,
      uid,
      previousUid,
      eventTypeId,
      bookingType,
      starts,
      ends,
      attendeeName: readName(attendee?.name) ?? attendeeEmail,
      attendeeEmail,
      hostEmail: readEmail(organizer?.email),
      hostName: readName(organizer?.name),
      chatId: bookingType === "plan_review" && isObject(p.metadata) ? readUuid(p.metadata.intakeSessionId) : null,
    },
  };
}
