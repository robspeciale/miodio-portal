"use server";
// What the team can do on Team > Calendar. Every action checks who is asking
// first; the page then reads the calendar again (router.refresh), so the
// screen always shows what is really saved.
import { createAdminClient } from "../supabase/admin";
import { can } from "../auth/permissions";
import { googleCalendar } from "./google";
import { auditCalendar, teamMember } from "./member";
import { realCalendar } from "./real";
import { readRules, type CalendarRules } from "./rules";
import { calendarStore, check } from "./store";
import { isUuid } from "../team/queries";
import { readStart } from "../intake/validate";

export type MoveResult = "moved" | "taken" | "unavailable" | "failed";

// The call, but only when this person may see it: the first read goes
// through their own sign-in, so the database decides.
async function callFor(id: unknown) {
  const me = await teamMember();
  if (!me || !isUuid(id)) return null;
  const { data } = await me.supabase.from("bookings").select("cal_booking_uid").eq("id", id).eq("cal_event_type_id", "portal").maybeSingle();
  const call = data && await calendarStore(createAdminClient()).call((data as { cal_booking_uid: string }).cal_booking_uid);
  return call ? { me, call } : null;
}

// from: the start time on the person's screen, so a call that moved in the
// meantime is not moved again by accident.
export async function moveCall(id: string, from: string, start: string): Promise<MoveResult> {
  try {
    const found = await callFor(id);
    const to = readStart(start);
    if (!found || !to || found.call.starts !== readStart(from)) return "failed";
    return await realCalendar().moveByTeam(found.call, to, found.me);
  } catch (error) {
    console.error("calendar move failed", (error as { code?: string })?.code ?? "unknown");
    return "failed";
  }
}

export async function cancelCall(id: string, from: string): Promise<boolean> {
  try {
    const found = await callFor(id);
    if (!found || found.call.starts !== readStart(from)) return false;
    return await realCalendar().cancel(found.call, found.me.name, found.me.id);
  } catch (error) {
    console.error("calendar cancel failed", (error as { code?: string })?.code ?? "unknown");
    return false;
  }
}

// Open hours, call length, break and notice. The database lets only people
// with settings.manage change them, and logs the change.
export async function saveRules(rules: CalendarRules): Promise<boolean> {
  const me = await teamMember();
  if (!me) return false;
  const { data, error } = await me.supabase.from("settings").update({ value: readRules(rules) }).eq("key", "booking_calendar").select("key");
  if (error) console.error("calendar rules save failed", error.code);
  return !error && data.length === 1;
}

export async function setTakesCalls(userId: string, on: boolean): Promise<boolean> {
  const me = await teamMember();
  if (!me || !isUuid(userId) || !(await can("settings.manage"))) return false;
  try {
    check(await createAdminClient().from("calendar_connections").update({ takes_calls: on === true }).eq("user_id", userId));
    await auditCalendar("calendar.takes_calls", userId, `${me.name} turned booking calls ${on === true ? "on" : "off"} for a team member`);
    return true;
  } catch {
    return false;
  }
}

// Ends the connection with the person's own Google Calendar: here first,
// then at Google (best effort). Calls already on it stay on it.
export async function disconnectCalendar(): Promise<boolean> {
  const me = await teamMember();
  if (!me) return false;
  try {
    const store = calendarStore(createAdminClient());
    const key = await store.refreshToken(me.id);
    await store.disconnect(me.id);
    await auditCalendar("calendar.disconnected", me.id, `${me.name} disconnected their Google Calendar`);
    if (key) await googleCalendar().revoke(key).catch(() => console.error("calendar revoke failed"));
    return true;
  } catch (error) {
    console.error("calendar disconnect failed", (error as { code?: string })?.code ?? "unknown");
    return false;
  }
}
