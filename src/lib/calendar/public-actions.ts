"use server";
// The visitor's side: the booking page (/book) and their own call
// (/book/<uid>). Nobody is signed in, so:
//   * booking needs Cloudflare's "are you a person?" check, has a limit per
//     internet address, and allows one coming call per email address;
//   * changing or cancelling needs the call's secret link (32 random
//     characters, only in the visitor's own invitation, emails and browser).
import { headers } from "next/headers";
import { createAdminClient } from "../supabase/admin";
import { clientIpFrom } from "../supabase/client-ip";
import { underLimit } from "../capture/rate-limit";
import { verifyTurnstile } from "../capture/turnstile";
import { recordBooking, sendAccountLink } from "../capture/writes";
import { readEmail } from "../capture/validate";
import { readPersonName, readStart, readTimeZone } from "../intake/validate";
import { portalUrl } from "../email/templates/layout";
import { realCalendar } from "./real";
import { calendarStore, check, isOn, type Call } from "./store";

// What the visitor's page needs to know about their call.
export type MyCall = { uid: string; starts: string; ends: string; name: string; email: string; meetUrl: string | null };
export type BookAnswer =
  | { status: "booked"; call: MyCall }
  | { status: "taken" | "already" | "robot" | "busy" | "invalid" | "failed"; times?: string[] };

const mine = (c: Call): MyCall => ({ uid: c.uid, starts: c.starts, ends: c.ends, name: c.name, email: c.email, meetUrl: c.meetUrl });
const log = (what: string, error: unknown) => console.error(`calendar page ${what} failed`, (error as { code?: string })?.code ?? "unknown");

export async function bookCall(input: { start: string; name: string; email: string; timeZone: string; token: string }): Promise<BookAnswer> {
  const start = readStart(input?.start);
  const name = readPersonName(input?.name);
  const email = readEmail(input?.email);
  const timeZone = readTimeZone(input?.timeZone);
  const token = typeof input?.token === "string" ? input.token : "";
  if (!start || !name || !email || !timeZone) return { status: "invalid" };
  try {
    const db = createAdminClient();
    const ip = clientIpFrom(await headers());
    if (!(await underLimit(db, "intake_book", ip))) return { status: "busy" };
    if (!(await verifyTurnstile(token, ip))) return { status: "robot" };
    const coming = check(await db.from("bookings").select("id").eq("booking_type", "plan_review").in("status", ["held", "confirmed"])
      .ilike("attendee_email", email.replace(/[\\%_]/g, "\\$&")).gt("starts_at", new Date().toISOString()).limit(1)) as unknown[];
    if (coming.length) return { status: "already" };

    const calendar = realCalendar(db);
    const done = await calendar.book(start, { name, email, timeZone }, (b) => recordBooking(db, {
      p_trigger: "BOOKING_CREATED", p_uid: b.uid, p_previous_uid: null, p_booking_type: "plan_review", p_event_type_id: b.eventTypeId,
      p_starts: b.starts, p_ends: b.ends, p_attendee_name: name, p_attendee_email: email, p_host_email: b.hostEmail, p_host_name: b.hostName,
    }));
    if (!done.ok) return { status: "taken", times: (await calendar.openTimes()) ?? [] };
    if (done.saved.needs_account) await sendAccountLink(db, email, new URL(portalUrl("/")).origin).catch((e) => log("account email", e));
    const { uid, starts, ends } = done.call;
    const saved = await calendarStore(db).call(uid).catch(() => null); // has the video link by now
    return { status: "booked", call: saved ? mine(saved) : { uid, starts, ends, name, email, meetUrl: null } };
  } catch (error) {
    log("booking", error);
    return { status: "failed" };
  }
}

// The call behind a link, when it is still to come.
async function comingCall(uid: unknown): Promise<Call | null> {
  const call = await calendarStore(createAdminClient()).call(uid as string);
  return call && isOn(call) && Date.parse(call.starts) > Date.now() ? call : null;
}

export async function timesToMove(uid: string): Promise<string[] | null> {
  try {
    const call = await comingCall(uid);
    return call && await realCalendar().timesFor(call);
  } catch (error) {
    log("times", error);
    return null;
  }
}

export async function moveMyCall(uid: string, start: string): Promise<BookAnswer> {
  const to = readStart(start);
  if (!to) return { status: "invalid" };
  try {
    const call = await comingCall(uid);
    if (!call) return { status: "failed" };
    const calendar = realCalendar();
    if ((await calendar.moveByVisitor(call, to)) === "taken") return { status: "taken", times: (await calendar.timesFor(call)) ?? [] };
    const length = Date.parse(call.ends) - Date.parse(call.starts);
    return { status: "booked", call: { ...mine(call), starts: to, ends: new Date(Date.parse(to) + length).toISOString() } };
  } catch (error) {
    log("move", error);
    return { status: "failed" };
  }
}

export async function cancelMyCall(uid: string): Promise<boolean> {
  try {
    const call = await comingCall(uid);
    return !!call && await realCalendar().cancel(call, "the visitor");
  } catch (error) {
    log("cancel", error);
    return false;
  }
}
