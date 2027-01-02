"use server";
// What the Strategy Session page does (/strategy-session/<code>): keep the
// preparation, go and pay, and pick a time once a bank payment cleared.
// Nobody is signed in: the 32 random characters in the address are the key to
// this one purchase, and each internet address has a limit. Prices always come
// from the catalog; the page only says which total the customer saw.
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getLocale } from "next-intl/server";
import { letGoOfHold, startClarityCheckout } from "../billing/checkout";
import { billingDeps, errorCode } from "../billing/deps";
import { underLimit } from "../capture/rate-limit";
import { KIND, reviewCalendar, type NewReview } from "../intake/calendar";
import { readLine, readStart, readTimeZone } from "../intake/validate";
import { createAdminClient } from "../supabase/admin";
import { clientIpFrom } from "../supabase/client-ip";
import { portalUrl } from "../email/templates/layout";
import { usd } from "@/lib/agreements/proposal-docs";
import { saveBankConsent } from "@/lib/billing/bank-consent";
import { bankOnceBox, LEGAL_WORDS_VERSION } from "../legal/words";
import { sessionAgreement } from "./agreement";
import { boxesFor, readDetails, type DetailsInput } from "./details";
import { baseCents, orderNumber, type SessionOrder, type SessionSigned } from "./order";
import { closeBankCheckout, finishBooking, startBankCheckout } from "./pay";
import { PREP_CONFIRM, PREP_VERSION, readAnswers } from "./prep";
import { check, isRefunded, orderByCode, sessionLines, sessionMinutes, updateOrder } from "./store";

// moved: paid or closed meanwhile (the page shows what is true now).
export type Problem = { status: "invalid" | "busy" | "prep" | "changed" | "taken" | "moved" | "failed" | "unsigned" };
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

// The same name, typed again: that is their signature.
const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

// boxes: the words of every box they ticked, each with its time.
export type PayInput = DetailsInput & {
  timeZone: string; start: string | null; totalCents: number; boxes: { text: string; at: string }[]; signature: string;
};
export async function paySession(code: string, input: PayInput): Promise<{ status: "pay"; url: string } | Problem> {
  const timeZone = readTimeZone(input?.timeZone);
  const signature = readLine(input?.signature, 1, 100);
  if (!timeZone || !Array.isArray(input?.boxes)) return { status: "invalid" };
  try {
    const on = await enter(code);
    if (on.refused) return on.refused;
    const { db, order } = on;
    if (order.status !== "open") return moved();
    const given = readDetails(order, input);
    const start = given?.method === "card" ? readStart(input.start) : null;
    if (!given || (given.method === "card" && !start)) return { status: "invalid" };
    const { method, ...who } = given;
    // Everyone reads the preparation page, also after a Clarity Call (the legal expert's answer A15).
    if (!order.prep) return { status: "prep" };
    const lines = (await sessionLines(db))?.[who.place];
    if (!lines) return { status: "failed" };
    if (input.totalCents !== baseCents(lines)) { refresh(); return { status: "changed" }; }

    // What they sign is made here, from our own words. The page only says
    // which boxes were ticked, and when.
    const [language, minutes, h] = [await getLocale(), await sessionMinutes(db), await headers()];
    const now = new Date().toISOString();
    const words = boxesFor(order, lines, method, language);
    const times = words.map((text) => input.boxes.find((b) => b?.text === text)?.at);
    if (!signature || !sameName(signature, who.name) || times.some((at) => typeof at !== "string" || Number.isNaN(Date.parse(at)))) return { status: "unsigned" };
    const { body, ...papers } = sessionAgreement({ ...who, number: orderNumber(order), minutes: minutes[who.place], lines, boxes: words, at: now });
    const terms: SessionSigned = {
      at: now, ip: clientIpFrom(h), device: h.get("user-agent")?.slice(0, 400) ?? null, language, words: LEGAL_WORDS_VERSION,
      // Never later than the signature itself, whatever their clock says.
      signature, boxes: words.map((text, i) => ({ text, at: new Date(Math.min(Date.parse(times[i]!), Date.parse(now))).toISOString() })),
      ...papers, totalCents: baseCents(lines),
    };

    // Only one way to pay may be open at a time.
    const deps = billingDeps();
    if (!(await closeBankCheckout(deps, order))) return moved();
    if (order.booking_id && !(await letGoOfHold(deps, order.booking_id))) return moved();

    const details: Partial<SessionOrder> = {
      // Another address than last time: it may be another company's.
      ...(order.channel === "website" && order.email !== who.email && { org_id: null, made_lead: false }),
      ...who, time_zone: timeZone, lines, wanted_start: start, terms, agreement: body,
    };
    if (!(await updateOrder(db, order.id, ["open"], details))) return moved();
    const ready: SessionOrder = { ...order, ...details };
    const origin = portalUrl();
    if (method === "bank") {
      // Also kept with every other bank permission, where Stripe's own ids go.
      const box = terms.boxes.find((b) => b.text === bankOnceBox(usd(baseCents(lines)), orderNumber(order)));
      if (box) await saveBankConsent(db, { subject: "session_order", subjectId: order.id, orgId: ready.org_id, email: who.email, words: box.text, tickedAt: box.at, ip: terms.ip, userAgent: terms.device });
    }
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
