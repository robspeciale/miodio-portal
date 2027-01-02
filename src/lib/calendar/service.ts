// MioDio's own booking calendar: open times, booking, moving, cancelling,
// and keeping Google Calendar in step both ways.
//
// How the two stay the same:
//   * Portal -> Google: a change is saved in our database first (which also
//     refuses double bookings), then sent to Google. When Google can't be
//     reached, the call stays marked "not synced" and sync() tries again.
//   * Google -> portal: every time we read a calendar, our calls on it are
//     compared (reconcile). Moved in Google: moved here. Deleted there:
//     cancelled here. That happens on every look at the open times, on the
//     team's Calendar page, and in the job that runs every 15 minutes.
//
// A host is a team member who connected their calendar. Without a readable
// calendar nobody is offered: a time we can't check is never shown as open.
// The outside world comes in through `deps`: tests/booking-calendar.test.ts.
import "server-only";
import { randomBytes } from "node:crypto";
import type { Email, SendResult } from "../email/resend";
import { portalUrl } from "../email/templates/layout";
import { reconnectEmail, reminderEmail } from "./emails";
import { GoogleError, type Google, type GoogleEvent, type HostCalendar } from "./google";
import { DAY_MS, isFree, openSlots, isSession, rulesFor, SESSION_MOVE_HOURS, type Busy, type CalendarRules, type CallKind, type Span } from "./rules";
import type { Call, CalendarStore, Connection } from "./store";

export type CalendarDeps = {
  store: CalendarStore;
  google: Google;
  sendEmail: (email: Email) => Promise<SendResult>;
  now?: () => number;
};

// The call as the caller must save it (the database finds the host by email).
export type NewCall = { uid: string; eventTypeId: "portal"; starts: string; ends: string; hostEmail: string; hostName: string };
export type Guest = { name: string; email: string; timeZone: string };

// One host's calendar, just read.
export type Host = { person: Connection; api: HostCalendar; events: GoogleEvent[] };
export type Snapshot = { rules: CalendarRules; people: Connection[]; hosts: Host[]; calls: Call[] };

const HOUR = 3_600_000;
const code = (error: unknown) => (error instanceof GoogleError ? `google_${error.status}` : (error as { code?: string })?.code ?? "unknown");
// The database's "this host already has a call then" (bookings_no_double_booking).
const isDoubleBooking = (error: unknown) => (error as { code?: string })?.code === "23P01";

// What is in the way on a host's calendar. Our own calls come from the
// database (they need a break around them), so their Google copies are left
// out, unless a copy sits at another time (moved in Google onto another call,
// which the database refuses): then both times are in the way.
// `except`: a call that is being moved is not in its own way.
export function busyOf(host: Host, calls: Call[], except?: Call): Busy {
  const mine = calls.filter((c) => c.hostId === host.person.userId);
  const spanOf = (c: Call): Span => [Date.parse(c.starts), Date.parse(c.ends)];
  const ours = new Map(mine.map((c) => [c.uid, spanOf(c)]));
  return {
    events: host.events.filter((e) => {
      const span = ours.get(e.id);
      return e.blocks && e.id !== except?.uid && !(span && span[0] === e.span[0] && span[1] === e.span[1]);
    }).map((e) => e.span),
    calls: mine.filter((c) => c.id !== except?.id).map(spanOf),
  };
}

export function bookingCalendar({ store, google, sendEmail, now = Date.now }: CalendarDeps) {
  // Opens a team member's calendar. Null when it is not connected or broken.
  async function apiOf(person: Connection | undefined): Promise<HostCalendar | null> {
    if (!person || person.broken) return null;
    const key = await store.refreshToken(person.userId);
    return key ? google.forHost(key) : null;
  }
  // Google said no. When the access itself ended, remember that and tell the person once.
  async function failed(person: Connection, what: string, error: unknown) {
    console.error(`calendar ${what} failed`, code(error));
    if (error instanceof GoogleError && error.revoked && (await store.markBroken(person.userId))) await sendEmail(reconnectEmail(person));
  }

  // Google -> portal, for one host. Answers the calls as they are now.
  async function reconcile(api: HostCalendar, events: GoogleEvent[], calls: Call[], from: number, to: number): Promise<Call[]> {
    const byId = new Map(events.map((e) => [e.id, e]));
    const checked = await Promise.all(calls.map(async (call): Promise<Call | null> => {
      const starts = Date.parse(call.starts);
      // Not sent to Google yet, or outside what we just read: leave it.
      if (!call.syncedAt || (!byId.has(call.uid) && (starts < from || starts >= to))) return call;
      try {
        const event = byId.get(call.uid) ?? await api.get(call.uid);
        if (!event || event.gone) {
          const done = await store.change(call.id, { from: call.starts, starts: null, ends: null, by: "Google Calendar", inGoogle: true });
          return done ? null : call;
        }
        const [start, end] = event.span;
        if (!event.allDay && end > start && (start !== starts || end !== Date.parse(call.ends))) {
          const moved = { starts: new Date(start).toISOString(), ends: new Date(end).toISOString() };
          return (await store.change(call.id, { from: call.starts, ...moved, by: "Google Calendar", inGoogle: true })) ? { ...call, ...moved } : call;
        }
        if (!call.meetUrl && event.meetUrl) {
          await store.synced(call, event.meetUrl);
          return { ...call, meetUrl: event.meetUrl };
        }
      } catch (error) {
        console.error("calendar compare failed", code(error)); // tried again at the next look
      }
      return call;
    }));
    return checked.filter((c): c is Call => c !== null);
  }

  // Reads everything between two moments: the rules, every connected
  // calendar, and our calls after comparing them with Google.
  async function look(from: number, to: number): Promise<Snapshot> {
    const [rules, people, live] = await Promise.all([store.rules(), store.connections(), store.liveCalls(now())]);
    let calls = live;
    const read = await Promise.all(people.map(async (person): Promise<Host | null> => {
      try {
        const api = await apiOf(person);
        if (!api) return null;
        const events = await api.list(from, to);
        const before = live.filter((c) => c.hostId === person.userId);
        const after = await reconcile(api, events, before, from, to);
        calls = [...calls.filter((c) => c.hostId !== person.userId), ...after];
        return { person, api, events };
      } catch (error) {
        await failed(person, "read", error);
        return null;
      }
    }));
    calls.sort((a, b) => a.starts.localeCompare(b.starts));
    return { rules, people, calls, hosts: read.filter((h): h is Host => h !== null) };
  }
  // The stretch visitors can book in.
  async function lookAhead(): Promise<Snapshot> {
    const { daysAhead } = await store.rules();
    return look(now(), now() + (daysAhead + 1) * DAY_MS);
  }

  // Portal -> Google, for one call. Throws when Google did not take it.
  async function push(api: HostCalendar, call: Call) {
    // Not paid yet: the time is blocked here, but nobody gets an invitation.
    if (call.status === "held") return;
    if (call.status === "confirmed") {
      const link = portalUrl(`/book/${call.uid}`);
      const words = isSession(call.kind)
        ? { title: `MioDio Strategy Session: ${call.name}`, description: "Your working session with the MioDio team, to fine-tune your plan to exactly what you need.\n\n"
            + `You can move it once, up to ${SESSION_MOVE_HOURS} hours before: ${link}` }
        : { title: `MioDio Clarity Call: ${call.name}`, description: "A free call to go over your plan with someone on the MioDio team.\n\n"
            + `Need another time, or can't make it? ${link}` };
      const event = await api.put({
        uid: call.uid, starts: call.starts, ends: call.ends, email: call.email, name: call.name, ...words,
        ...(call.address ? { location: call.address } : {}),
      });
      await store.synced(call, event.meetUrl);
    } else {
      await api.remove(call.uid);
      await store.synced(call, null);
    }
  }
  // Sends the newest version of a call. A failure is not the visitor's
  // problem: the call is saved, and sync() sends it again.
  async function pushSoon(uid: string, person?: Connection): Promise<unknown> {
    try {
      const call = await store.call(uid);
      const host = person ?? (await store.connections()).find((p) => p.userId === call?.hostId);
      const api = await apiOf(host);
      if (call && api) await push(api, call);
      return null;
    } catch (error) {
      console.error("calendar send failed", code(error));
      return error;
    }
  }

  // Changes a call here and then in Google.
  async function change(call: Call, to: { starts: string; ends: string } | null, by: string, author?: string): Promise<boolean> {
    const done = await store.change(call.id, { from: call.starts, starts: to?.starts ?? null, ends: to?.ends ?? null, by, author });
    if (done) await pushSoon(call.uid);
    return done;
  }

  // The times a visitor can book, for each kind of call asked for: ISO,
  // soonest first. One look at the calendars serves them all.
  async function openFor<K extends CallKind>(kinds: K[]): Promise<Record<K, string[]> | null> {
    const s = await lookAhead();
    const hosts = s.hosts.filter((h) => h.person.takesCalls);
    if (!hosts.length) return null;
    return Object.fromEntries(kinds.map((kind) => {
      const times = new Set(hosts.flatMap((h) => openSlots(rulesFor(s.rules, kind), busyOf(h, s.calls), now())));
      return [kind, [...times].sort((a, b) => a - b).map((t) => new Date(t).toISOString())];
    })) as Record<K, string[]>;
  }

  return {
    look,

    // The open times. Null when no calendar can be read right now.
    openFor,
    openTimes: async (): Promise<string[] | null> => (await openFor(["plan_review"]))?.plan_review ?? null,

    // The times an existing call can move to (same host, so it stays on the same calendar).
    async timesFor(call: Call): Promise<string[] | null> {
      const s = await lookAhead();
      const host = s.hosts.find((h) => h.person.userId === call.hostId);
      if (!host) return null;
      // The call keeps its own length, which may differ from new calls'.
      const minutes = (Date.parse(call.ends) - Date.parse(call.starts)) / 60_000;
      return openSlots({ ...rulesFor(s.rules, call.kind), minutes }, busyOf(host, s.calls, call), now()).map((t) => new Date(t).toISOString()).filter((t) => t !== call.starts);
    },

    // Books a time. `save` writes the booking (the chat and the booking page
    // each have their own way); the database refuses a double booking there.
    async book<T>(start: string, guest: Guest, save: (call: NewCall) => Promise<T>, kind: CallKind = "plan_review"): Promise<{ ok: true; call: NewCall; saved: T } | { ok: false }> {
      const s = await lookAhead();
      const rules = rulesFor(s.rules, kind);
      const at = Date.parse(start);
      const load = (h: Host) => s.calls.filter((c) => c.hostId === h.person.userId).length;
      const hosts = s.hosts.filter((h) => h.person.takesCalls && openSlots(rules, busyOf(h, s.calls), now()).includes(at))
        .sort((a, b) => load(a) - load(b)); // whoever has the fewest calls coming up
      for (const { person } of hosts) {
        const call: NewCall = {
          uid: randomBytes(16).toString("hex"), eventTypeId: "portal",
          starts: new Date(at).toISOString(), ends: new Date(at + rules.minutes * 60_000).toISOString(),
          hostEmail: person.staffEmail, hostName: person.name,
        };
        let saved: T;
        try {
          saved = await save(call);
        } catch (error) {
          if (isDoubleBooking(error)) continue; // someone was a second faster: the next host, if any
          throw error;
        }
        const row = await store.call(call.uid);
        if (row) await store.timeZone(row.id, guest.timeZone);
        const error = await pushSoon(call.uid, person);
        if (row && error instanceof GoogleError && error.status === 400) {
          // Google will never take it as it is (most often an address that
          // can't get mail): take the booking back and say so.
          await store.change(row.id, { from: row.starts, starts: null, ends: null, by: "the portal (Google refused the invitation)", inGoogle: true });
          return { ok: false };
        }
        return { ok: true, call, saved };
      }
      return { ok: false };
    },

    // The visitor picks another open time.
    async moveByVisitor(call: Call, start: string): Promise<"moved" | "taken"> {
      const times = await this.timesFor(call);
      if (!times?.includes(start)) return "taken";
      const ends = new Date(Date.parse(start) + Date.parse(call.ends) - Date.parse(call.starts)).toISOString();
      try {
        if (!(await change(call, { starts: start, ends }, "the visitor"))) return "taken";
        await store.movedByVisitor(call.id);
        return "moved";
      } catch (error) {
        if (isDoubleBooking(error)) return "taken";
        throw error;
      }
    },

    // The team drags a call: any free time in the future, also outside open hours.
    async moveByTeam(call: Call, start: string, by: { id: string; name: string }): Promise<"moved" | "taken" | "unavailable"> {
      const at = Date.parse(start);
      if (!(at > now())) return "taken";
      const s = await look(at - DAY_MS, at + DAY_MS);
      const host = s.hosts.find((h) => h.person.userId === call.hostId);
      if (!host) return "unavailable";
      const length = Date.parse(call.ends) - Date.parse(call.starts);
      if (!isFree(at, { ...s.rules, minutes: length / 60_000 }, busyOf(host, s.calls, call))) return "taken";
      try {
        const to = { starts: new Date(at).toISOString(), ends: new Date(at + length).toISOString() };
        return (await change(call, to, by.name, by.id)) ? "moved" : "taken";
      } catch (error) {
        if (isDoubleBooking(error)) return "taken";
        throw error;
      }
    },

    // A held session was paid for: it is on. Google hears about it now, which
    // emails the invitation. False: the hold had already ended.
    async confirm(uid: string): Promise<boolean> {
      const done = await store.confirm(uid);
      if (done) await pushSoon(uid);
      return done;
    },

    cancel: (call: Call, by: string, author?: string) => change(call, null, by, author),

    // The job, every 15 minutes: send what Google missed, bring in what
    // changed there, then email the reminders that are due.
    async sync(): Promise<{ sent: number; reminders: number }> {
      const people = await store.connections();
      let sent = 0;
      for (const call of await store.unsynced()) {
        const person = people.find((p) => p.userId === call.hostId);
        try {
          const api = await apiOf(person);
          if (!api) continue;
          await push(api, call);
          sent++;
        } catch (error) {
          await failed(person!, "send", error);
        }
      }
      const { calls } = await lookAhead();
      let reminders = 0;
      for (const call of calls) {
        if (call.status !== "confirmed") continue;
        const left = Date.parse(call.starts) - now();
        // The day before, unless they only just booked; then about an hour before.
        const which = left > 0 && left <= 1.25 * HOUR && !call.remindedHour ? "hour"
          : left > 3 * HOUR && left <= 24 * HOUR && !call.remindedDay && Date.parse(call.starts) - Date.parse(call.createdAt) > 26 * HOUR ? "day" : null;
        if (which && (await sendEmail(reminderEmail(call, which))).status === "sent") {
          await store.reminded(call.id, which);
          reminders++;
        }
      }
      return { sent, reminders };
    },
  };
}
export type BookingCalendar = ReturnType<typeof bookingCalendar>;
