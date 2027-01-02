// What the Strategy Session page shows right now.
import "server-only";
import { CONTACT_EMAIL } from "../email/templates/layout";
import { calendarStore, isOn } from "../calendar/store";
import { reviewCalendar, type SessionTimes } from "../intake/calendar";
import { createAdminClient } from "../supabase/admin";
import { getLocale } from "next-intl/server";
import { boxesFor } from "./details";
import { baseCents, type Business, type Method, type Place } from "./order";
import { check, hasCall, isRefunded, orderByCode, sessionLines, sessionMinutes } from "./store";

export type OpenView = {
  state: "open"; formKey: string;
  prices: Record<Place, number>; travelCents: number; minutes: Record<Place, number>; times: SessionTimes;
  start: { place: Place; address: string; name: string; email: string; business: Business; time: string | null };
  emailLocked: boolean; hasCall: boolean; prepDone: boolean; bankFailed: boolean; contact: string;
  boxes: Record<Place, Record<Method, string[]>>; // what they tick before signing
  spanish: boolean; // the documents are in English: say so first
};
export type SessionView = OpenView
  | { state: "gone" | "unavailable" | "confirming" | "clearing" | "refunded" }
  | { state: "paid"; signed: boolean; times: string[] }
  | { state: "booked"; signed: boolean; call: { uid: string; starts: string } | null; email: string; timeZone: string | null };

// paidCheckout: the Stripe page they come back from (?paid=).
export async function loadSessionPage(code: string, paidCheckout: string | null): Promise<SessionView> {
  const db = createAdminClient();
  const order = await orderByCode(db, code);
  if (!order) return { state: "gone" };
  const booking = order.booking_id ? check(await db.from("bookings").select("cal_booking_uid, status, paid_at, stripe_checkout_session_id")
    .eq("id", order.booking_id).maybeSingle()) as { cal_booking_uid: string; status: string; paid_at: string | null; stripe_checkout_session_id: string | null } | null : null;

  if (order.status === "clearing") return { state: "clearing" };
  if (order.status !== "open" && await isRefunded(db, order.id)) return { state: "refunded" };
  if (order.status === "booked") {
    const call = booking && await calendarStore(db).call(booking.cal_booking_uid);
    return { state: "booked", signed: order.agreement !== null, email: order.email ?? "", timeZone: order.time_zone, call: call && isOn(call) ? { uid: call.uid, starts: call.starts } : null };
  }
  const times = (await reviewCalendar().sessionTimes()) ?? { remote: [], onsite: [] };
  if (order.status === "paid") return { state: "paid", signed: order.agreement !== null, times: times[order.place] };

  // Back from Stripe, and its message to us is still on the way.
  const waiting = paidCheckout !== null && ((paidCheckout === order.stripe_checkout_session_id && !order.bank_failed_at)
    || (paidCheckout === booking?.stripe_checkout_session_id && booking.status === "held"));
  if (waiting || booking?.paid_at) return { state: "confirming" };

  const [lines, minutes, called, language] = await Promise.all([sessionLines(db), sessionMinutes(db), hasCall(db, order), getLocale()]);
  if (!lines) return { state: "unavailable" };
  const boxes = (place: Place) => ({ bank: boxesFor(order, lines[place], "bank", language), card: boxesFor(order, lines[place], "card", language) });
  const time = order.wanted_start && new Date(order.wanted_start).toISOString();
  return {
    state: "open", formKey: order.id,
    prices: { remote: baseCents(lines.remote), onsite: baseCents(lines.onsite) },
    travelCents: lines.onsite.filter((l) => l.is_expense).reduce((s, l) => s + l.amount_cents, 0), minutes, times,
    start: { place: order.place, address: order.address ?? "", name: order.name ?? "", email: order.email ?? "", business: order.business ?? { title: "", company: "", entity: "", address: "" }, time },
    emailLocked: order.channel === "portal", hasCall: called, prepDone: order.prep !== null,
    bankFailed: order.bank_failed_at !== null, contact: CONTACT_EMAIL,
    boxes: { remote: boxes("remote"), onsite: boxes("onsite") }, spanish: language === "es",
  };
}
