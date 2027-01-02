"use server";
// What the Strategy Session page does (/strategy-session/<code>): keep the
// preparation, go and pay, and pick a time once a bank payment cleared.
// Nobody is signed in: the 32 random characters in the address are the key to
// this one purchase, and each internet address has a limit. Prices always come
// from the catalog; the page only says which total the customer saw.
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { letGoOfHold, startClarityCheckout } from "../billing/checkout";
import { billingDeps, errorCode } from "../billing/deps";
import { underLimit } from "../capture/rate-limit";
import { readEmail } from "../capture/validate";
import { KIND, reviewCalendar, type NewReview } from "../intake/calendar";
import { readLine, readPersonName, readStart, readTimeZone } from "../intake/validate";
import { createAdminClient } from "../supabase/admin";
import { clientIpFrom } from "../supabase/client-ip";
import { portalUrl } from "../email/templates/layout";
import { priceOf, SESSION_TERMS, type Place, type SessionOrder } from "./order";
import { closeBankCheckout, finishBooking, startBankCheckout } from "./pay";
import { PREP_CONFIRM, PREP_VERSION, readAnswers } from "./prep";
import { check, hasCall, isRefunded, orderByCode, sessionLines, updateOrder } from "./store";

// moved: paid or closed meanwhile (the page shows what is true now).
export type Problem = { status: "invalid" | "busy" | "prep" | "changed" | "taken" | "moved" | "failed" };
const failed = (what: string, error: unknown): Problem => {
  console.error(`strategy session page: ${what} failed`, errorCode(error));
  return { status: "failed" };
};
const moved = (): Problem => { refresh(); return { status: "moved" }; };

async function enter(code: string) {
  const db = createAdminClient();
  if (!(await underLimit(db, "session_page", clientIpFrom(await headers())))) return { refused: { status: "busy" } as Problem };
  const order = await orderByCode(db, code);
  return order ? { db, order } : { refused: { status: "invalid" } as Problem };
}

export async function savePrep(code: string, answers: unknown, confirmed: boolean): Promise<{ status: "saved" } | Problem> {
  const given = readAnswers(answers);
  if (!given || confirmed !== true) return { status: "invalid" };
  try {
    const on = await enter(code);
    if (on.refused) return on.refused;
    const prep = { version: PREP_VERSION, answers: given, confirmation: PREP_CONFIRM, at: new Date().toISOString() };
    if (!(await updateOrder(on.db, on.order.id, ["open"], { prep }))) return moved();
    refresh();
    return { status: "saved" };
  } catch (error) {
    return failed("preparation", error);
  }
}

// Puts the time on the calendar for this purchase. Null: that time just went.
async function bookTime(db: ReturnType<typeof createAdminClient>, order: SessionOrder, start: string): Promise<string | null> {
  const guest: NewReview = { start, name: order.name!, email: order.email!, timeZone: order.time_zone! };
  const done = await reviewCalendar().book(guest, async (b) => check(await db.rpc("session_order_book", {
    p_order: order.id, p_uid: b.uid, p_starts: b.starts, p_ends: b.ends, p_host_email: b.hostEmail, p_host_name: b.hostName,
  })) as string, KIND[order.place]);
  if (done.ok) return done.saved;
  if (done.reason === "unsure") throw new Error("calendar");
  return null;
}

export type PayInput = {
  place: string; address: string; name: string; email: string; timeZone: string;
  method: string; start: string | null; totalCents: number; agreed: boolean;
};
export async function paySession(code: string, input: PayInput): Promise<{ status: "pay"; url: string } | Problem> {
  const place: Place | null = input?.place === "onsite" || input?.place === "remote" ? input.place : null;
  const method = input?.method === "bank" ? "bank" : input?.method === "card" ? "card" : null;
  const address = place === "onsite" ? readLine(input.address, 5, 300) : null;
  const name = readPersonName(input?.name);
  const timeZone = readTimeZone(input?.timeZone);
  const start = method === "card" ? readStart(input.start) : null;
  if (!place || !method || !name || !timeZone || input.agreed !== true
    || (place === "onsite" && !address) || (method === "card" && !start)) return { status: "invalid" };
  try {
    const on = await enter(code);
    if (on.refused) return on.refused;
    const { db, order } = on;
    if (order.status !== "open") return moved();
    // In the portal it is always the address they signed in with.
    const email = order.channel === "portal" ? order.email : readEmail(input.email)?.toLowerCase() ?? null;
    if (!email) return { status: "invalid" };
    if (!order.prep && !(await hasCall(db, order))) return { status: "prep" };
    const lines = (await sessionLines(db))?.[place];
    if (!lines) return { status: "failed" };
    if (input.totalCents !== priceOf(lines, method)) { refresh(); return { status: "changed" }; }

    // Only one way to pay may be open at a time.
    const deps = billingDeps();
    if (!(await closeBankCheckout(deps, order))) return moved();
    if (order.booking_id && !(await letGoOfHold(deps, order.booking_id))) return moved();

    const details: Partial<SessionOrder> & { terms: NonNullable<SessionOrder["terms"]> } = {
      // Another address than last time: it may be another company's.
      ...(order.channel === "website" && order.email !== email && { org_id: null, made_lead: false }),
      place, address, name, email, time_zone: timeZone, lines, wanted_start: start,
      terms: { text: SESSION_TERMS, at: new Date().toISOString() },
    };
    if (!(await updateOrder(db, order.id, ["open"], details))) return moved();
    const ready: SessionOrder = { ...order, ...details };
    const origin = portalUrl();
    if (method === "bank") return { status: "pay", url: await startBankCheckout(deps, ready, origin) };

    const bookingId = await bookTime(db, ready, start!);
    if (!bookingId) { refresh(); return { status: "taken" }; }
    try {
      return { status: "pay", url: await startClarityCheckout(deps, bookingId, origin) };
    } catch (error) {
      await letGoOfHold(deps, bookingId).catch((e) => console.error("letting go of a session failed", errorCode(e)));
      throw error;
    }
  } catch (error) {
    return failed("payment", error);
  }
}

// Paid by bank, and the payment cleared: now they pick their time.
export async function bookPaidSession(code: string, startAt: string, zone: string): Promise<{ status: "booked" } | Problem> {
  const [start, timeZone] = [readStart(startAt), readTimeZone(zone)];
  if (!start || !timeZone) return { status: "invalid" };
  try {
    const on = await enter(code);
    if (on.refused) return on.refused;
    const { db, order } = on;
    if (order.status !== "paid" || await isRefunded(db, order.id)) return moved();
    await updateOrder(db, order.id, ["paid"], { time_zone: timeZone });
    const ready = { ...order, time_zone: timeZone };
    const bookingId = await bookTime(db, ready, start);
    if (!bookingId) { refresh(); return { status: "taken" }; }
    await finishBooking(billingDeps(), ready, bookingId);
    refresh();
    return { status: "booked" };
  } catch (error) {
    return failed("booking", error);
  }
}
