// What the booking calendar keeps in the database: the open hours (settings
// row "booking_calendar"), the connected Google Calendars and the calls.
// Uses the server's secret-key client, so every page or action that calls
// this must first check who is asking. See 20261224200000_booking_calendar.sql.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { open, seal, type SealedSecret } from "../crypto/seal";
import { readVaultKeyPair, readVaultPublicKey } from "../vault/keys";
import { readRules, type CalendarRules, type CallKind } from "./rules";

export type Connection = {
  userId: string;
  name: string;        // the team member
  staffEmail: string;  // their portal address
  googleEmail: string; // the connected Google account
  takesCalls: boolean;
  broken: boolean;     // Google stopped accepting the key
};
export type Call = {
  id: string; uid: string; orgId: string | null; hostId: string | null; hostName: string | null;
  status: "held" | "confirmed" | "released" | "cancelled";
  starts: string; ends: string; name: string; email: string; timeZone: string | null;
  meetUrl: string | null; syncedAt: string | null; createdAt: string;
  remindedDay: boolean; remindedHour: boolean;
  kind: CallKind;
  address: string | null; // where an onsite session happens
  moved: boolean;         // the visitor already moved this paid session (allowed once)
};
// p_starts empty = cancel. See calendar_change_booking.
export type Change = { from: string; starts: string | null; ends: string | null; by: string; author?: string | null; inGoogle?: boolean };

export type CalendarStore = {
  rules(): Promise<CalendarRules>;
  connections(): Promise<Connection[]>;
  refreshToken(userId: string): Promise<string | null>; // null: this server cannot open it
  connect(userId: string, googleEmail: string, refreshToken: string): Promise<void>;
  disconnect(userId: string): Promise<void>;
  markBroken(userId: string): Promise<boolean>; // true the first time
  liveCalls(from: number): Promise<Call[]>;  // held or confirmed, not over yet, soonest first
  unsynced(): Promise<Call[]>;               // Google still has to hear about these
  call(uid: string): Promise<Call | null>;
  change(id: string, change: Change): Promise<boolean>;
  // Google has heard about the call as it was: does nothing when it changed since.
  synced(call: Call, meetUrl: string | null): Promise<void>;
  timeZone(id: string, timeZone: string): Promise<void>; // the visitor's, for their emails and page
  reminded(id: string, which: "day" | "hour"): Promise<void>;
  confirm(uid: string): Promise<boolean>; // a held session was paid for; false: it is not held any more
  movedByVisitor(id: string): Promise<void>;
};

const COLUMNS = "id, cal_booking_uid, org_id, host_id, host_name, status, starts_at, ends_at, attendee_name, attendee_email, "
  + "attendee_time_zone, meet_url, google_synced_at, created_at, reminded_day_at, reminded_hour_at, "
  + "booking_type, place_address, visitor_moved_at";
type Row = {
  id: string; cal_booking_uid: string; org_id: string | null; host_id: string | null; host_name: string | null; status: Call["status"];
  starts_at: string; ends_at: string; attendee_name: string; attendee_email: string; attendee_time_zone: string | null;
  meet_url: string | null; google_synced_at: string | null; created_at: string; reminded_day_at: string | null; reminded_hour_at: string | null;
  booking_type: CallKind; place_address: string | null; visitor_moved_at: string | null;
};
const toCall = (r: Row): Call => ({
  id: r.id, uid: r.cal_booking_uid, orgId: r.org_id, hostId: r.host_id, hostName: r.host_name, status: r.status,
  starts: new Date(r.starts_at).toISOString(), ends: new Date(r.ends_at).toISOString(),
  name: r.attendee_name, email: r.attendee_email, timeZone: r.attendee_time_zone, meetUrl: r.meet_url,
  syncedAt: r.google_synced_at, createdAt: r.created_at, remindedDay: !!r.reminded_day_at, remindedHour: !!r.reminded_hour_at,
  kind: r.booking_type, address: r.place_address, moved: r.visitor_moved_at !== null,
});

// A database error carries only its code (its text could hold a visitor's details).
export function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("calendar store"), { code: result.error.code ?? "db_error" });
  return result.data;
}

// The booking's secret link part: 32 hex letters and digits, nothing else.
export const isCallUid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

// Bound into the sealed key, so it only opens for this team member.
const sealContext = (userId: string) => `miodio-calendar/user:${userId}`;

export function calendarStore(db: SupabaseClient): CalendarStore {
  const calls = () => db.from("bookings").select(COLUMNS).eq("cal_event_type_id", "portal");
  const patch = async (id: string, values: Record<string, unknown>) => { check(await db.from("bookings").update(values).eq("id", id)); };
  return {
    async rules() {
      const row = check(await db.from("settings").select("value").eq("key", "booking_calendar").maybeSingle()) as { value: unknown } | null;
      return readRules(row?.value);
    },
    async connections() {
      const rows = check(await db.from("calendar_connections")
        .select("user_id, google_email, takes_calls, broken_at, staff_members!inner(full_name, email, active)")
        .eq("staff_members.active", true).order("connected_at")) as unknown as {
          user_id: string; google_email: string; takes_calls: boolean; broken_at: string | null; staff_members: { full_name: string; email: string };
        }[];
      return rows.map((r) => ({
        userId: r.user_id, name: r.staff_members.full_name, staffEmail: r.staff_members.email,
        googleEmail: r.google_email, takesCalls: r.takes_calls, broken: r.broken_at !== null,
      }));
    },
    async refreshToken(userId) {
      const row = check(await db.from("calendar_connections").select("sealed, sealed_key").eq("user_id", userId).maybeSingle()) as
        { sealed: SealedSecret; sealed_key: string } | null;
      if (!row) return null;
      try {
        const pair = readVaultKeyPair();
        return row.sealed_key === pair.fingerprint ? open(row.sealed, pair.secretKey, sealContext(userId)) : null;
      } catch {
        console.error("calendar key could not be opened (vault keys missing or changed)");
        return null;
      }
    },
    async connect(userId, googleEmail, refreshToken) {
      const key = readVaultPublicKey();
      const values = {
        google_email: googleEmail, sealed: seal(refreshToken, key.publicKey, sealContext(userId)), sealed_key: key.fingerprint,
        broken_at: null, connected_at: new Date().toISOString(),
      };
      const before = check(await db.from("calendar_connections").select("google_email").eq("user_id", userId).maybeSingle()) as { google_email: string } | null;
      if (before?.google_email !== googleEmail) {
        // A calendar we have not used for this person: their coming calls are
        // not on it yet. Without this, "not found" there would read as
        // "deleted in Google" and cancel them all.
        check(await db.from("bookings").update({ google_synced_at: null }).eq("cal_event_type_id", "portal").eq("host_id", userId)
          .in("status", ["held", "confirmed"]).gt("ends_at", new Date().toISOString()));
      }
      if (before) { // connected again: "takes calls" stays as it was
        check(await db.from("calendar_connections").update(values).eq("user_id", userId));
        return;
      }
      // The first calendar takes the calls; for later ones an admin decides.
      const others = check(await db.from("calendar_connections").select("user_id").limit(1)) as unknown[];
      check(await db.from("calendar_connections").insert({ user_id: userId, ...values, takes_calls: others.length === 0 }));
    },
    async disconnect(userId) { check(await db.from("calendar_connections").delete().eq("user_id", userId)); },
    async markBroken(userId) {
      const rows = check(await db.from("calendar_connections").update({ broken_at: new Date().toISOString() })
        .eq("user_id", userId).is("broken_at", null).select("user_id")) as unknown[];
      return rows.length > 0;
    },
    async liveCalls(from) {
      return (check(await calls().in("status", ["held", "confirmed"]).gt("ends_at", new Date(from).toISOString()).order("starts_at")) as unknown as Row[]).map(toCall);
    },
    async unsynced() {
      // A held session waits for its payment, so Google does not hear about it yet.
      return (check(await calls().is("google_synced_at", null).neq("status", "held").gt("ends_at", new Date().toISOString()).order("created_at").limit(50)) as unknown as Row[]).map(toCall);
    },
    async call(uid) {
      if (!isCallUid(uid)) return null;
      const row = check(await calls().eq("cal_booking_uid", uid).maybeSingle()) as unknown as Row | null;
      return row && toCall(row);
    },
    async change(id, c) {
      return check(await db.rpc("calendar_change_booking", {
        p_booking: id, p_from: c.from, p_starts: c.starts, p_ends: c.ends, p_by: c.by, p_author: c.author ?? null, p_in_google: c.inGoogle ?? false,
      })) === true;
    },
    async synced(call, meetUrl) {
      check(await db.from("bookings").update({ google_synced_at: new Date().toISOString(), ...(meetUrl ? { meet_url: meetUrl } : {}) })
        .eq("id", call.id).eq("starts_at", call.starts).eq("status", call.status));
    },
    timeZone: (id, timeZone) => patch(id, { attendee_time_zone: timeZone.slice(0, 64) }),
    reminded: (id, which) => patch(id, { [which === "day" ? "reminded_day_at" : "reminded_hour_at"]: new Date().toISOString() }),
    async confirm(uid) {
      if (!isCallUid(uid)) return false;
      const rows = check(await db.from("bookings").update({ status: "confirmed", google_synced_at: null })
        .eq("cal_event_type_id", "portal").eq("cal_booking_uid", uid).eq("status", "held").select("id")) as unknown[];
      return rows.length > 0;
    },
    movedByVisitor: (id) => patch(id, { visitor_moved_at: new Date().toISOString() }),
  };
}

// Is this call still on (booked, and not over yet)?
// A held session is not: nobody has paid for it yet.
export const isOn = (call: Call): boolean => call.status === "confirmed" && Date.parse(call.ends) > Date.now();
