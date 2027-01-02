// Our own booking calendar with Google Calendar in step both ways. A small
// pretend Google (below) answers the same web calls the real one does, and a
// pretend database keeps the calls. The real database rules are tested in
// tests/db/booking-calendar.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { googleCalendar, EVENTS_SCOPE } from "@/lib/calendar/google";
import { bookingCalendar } from "@/lib/calendar/service";
import { canMove, readRules } from "@/lib/calendar/rules";
import type { CallKind } from "@/lib/calendar/rules";
import type { Call, CalendarStore, Connection } from "@/lib/calendar/store";
import type { Email } from "@/lib/email/resend";

const SETTINGS = { id: "client", secret: "secret" };
let now = 0;
let round = 0; // each test gets its own Google keys (access is remembered per key)
beforeEach(() => {
  now = Date.parse("2027-01-04T12:00:00Z"); // Monday, 7 AM in New York
  round++;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

type Item = Record<string, unknown> & { id: string; status: string };
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

// ---- a pretend Google: one calendar per refresh token ----
function pretendGoogle() {
  const calendars = new Map<string, Map<string, Item>>();
  const requests: { method: string; url: URL; body: Record<string, unknown> | null }[] = [];
  const state = { down: false, revoked: false, badAddress: false, noMeet: false };
  const of = (key: string) => calendars.get(key) ?? calendars.set(key, new Map()).get(key)!;
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (state.down) throw new Error("offline");
    if (url.host === "oauth2.googleapis.com") {
      if (state.revoked) return json({ error: "invalid_grant" }, 400);
      return json({ access_token: (init!.body as URLSearchParams).get("refresh_token"), expires_in: 3600 });
    }
    const events = of(new Headers(init?.headers).get("authorization")!.slice(7));
    const id = url.pathname.split("/events/")[1];
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ method, url, body });
    if (method === "GET" && !id) return json({ items: [...events.values()] });
    if (method === "POST") {
      if (state.badAddress) return json({}, 400);
      if (state.noMeet && body.conferenceData) return json({}, 400);
      if (events.has(body.id)) return json({}, 409);
      const item = { status: "confirmed", ...body, ...(body.conferenceData ? { hangoutLink: "https://meet.google.com/abc-defg-hij" } : {}) };
      events.set(body.id, item);
      return json(item);
    }
    const item = events.get(id);
    if (!item || (method === "DELETE" && item.status === "cancelled")) return json({}, method === "DELETE" && item ? 410 : 404);
    if (method === "PATCH") Object.assign(item, body);
    if (method === "DELETE") { item.status = "cancelled"; return json(null, 204); }
    return json(item);
  };
  return { fetchFn, of, requests, state, writes: () => requests.filter((r) => r.method !== "GET") };
}

// ---- a pretend database ----
const RULES = readRules({ hours: { 2: [[600, 660]], 3: [[600, 660]] }, minutes: 20, gap: 10, noticeHours: 24, daysAhead: 5, remoteMinutes: 30, onsiteMinutes: 60, onsiteNoticeHours: 72 }); // Tue + Wed 10-11
const T10 = "2027-01-05T15:00:00.000Z", T1030 = "2027-01-05T15:30:00.000Z", W10 = "2027-01-06T15:00:00.000Z", W1030 = "2027-01-06T15:30:00.000Z";
const plus = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

function setup(hosts = ["h1"]) {
  const google = pretendGoogle();
  const people: Connection[] = hosts.map((id) => ({
    userId: id, name: `Host ${id}`, staffEmail: `${id}@example.test`, googleEmail: `${id}@gmail.test`, takesCalls: true, broken: false,
  }));
  const calls: Call[] = [];
  const mail: Email[] = [];
  const key = (id: string) => `key-${round}-${id}`;
  const live = (c: Call) => c.status === "confirmed" || c.status === "held";
  const noDouble = (c: { hostId: string | null; starts: string; ends: string }, except?: Call) => {
    if (calls.some((o) => o !== except && live(o) && o.hostId === c.hostId && o.starts < c.ends && c.starts < o.ends)) throw Object.assign(new Error("busy"), { code: "23P01" });
  };
  const store: CalendarStore = {
    rules: async () => RULES,
    connections: async () => people.map((p) => ({ ...p })),
    refreshToken: async (id) => key(id),
    connect: async () => {}, disconnect: async () => {},
    markBroken: async (id) => { const p = people.find((x) => x.userId === id)!; const first = !p.broken; p.broken = true; return first; },
    liveCalls: async (from) => calls.filter((c) => live(c) && Date.parse(c.ends) > from).map((c) => ({ ...c })),
    unsynced: async () => calls.filter((c) => !c.syncedAt && c.status !== "held").map((c) => ({ ...c })),
    call: async (uid) => { const c = calls.find((x) => x.uid === uid); return c ? { ...c } : null; },
    change: async (id, to) => {
      const c = calls.find((x) => x.id === id)!;
      if (!live(c) || c.starts !== to.from) return false;
      if (to.starts) {
        noDouble({ hostId: c.hostId, starts: to.starts, ends: to.ends! }, c);
        Object.assign(c, { starts: to.starts, ends: to.ends, remindedDay: false, remindedHour: false });
      } else c.status = "cancelled";
      c.syncedAt = to.inGoogle ? "now" : null;
      return true;
    },
    synced: async (call, meetUrl) => {
      const c = calls.find((x) => x.id === call.id)!;
      if (c.starts === call.starts && c.status === call.status) Object.assign(c, { syncedAt: "now", meetUrl: meetUrl ?? c.meetUrl });
    },
    timeZone: async (id, timeZone) => { calls.find((x) => x.id === id)!.timeZone = timeZone; },
    reminded: async (id, which) => { calls.find((x) => x.id === id)![which === "day" ? "remindedDay" : "remindedHour"] = true; },
    confirm: async (uid) => { const c = calls.find((x) => x.uid === uid && x.status === "held"); if (c) Object.assign(c, { status: "confirmed", syncedAt: null }); return !!c; },
    movedByVisitor: async (id) => { calls.find((x) => x.id === id)!.moved = true; },
  };
  const calendar = bookingCalendar({
    store, google: googleCalendar(google.fetchFn, SETTINGS), now: () => now,
    sendEmail: async (email) => { mail.push(email); return { status: "sent", id: "1" } as never; },
  });
  const guest = { name: "Ana Diaz", email: "ana@example.test", timeZone: "America/Chicago" };
  // Books the way the chat does: the save writes the row, or the database refuses.
  // A Strategy Session is only held until it is paid for.
  const book = (start: string, kind: CallKind = "plan_review", address: string | null = null) => calendar.book(start, guest, async (b) => {
    const c: Call = {
      id: `row-${calls.length}`, uid: b.uid, orgId: "org", hostId: b.hostEmail.split("@")[0], hostName: b.hostName, status: kind === "plan_review" ? "confirmed" : "held",
      kind, address, moved: false,
      starts: b.starts, ends: b.ends, name: guest.name, email: guest.email, timeZone: null, meetUrl: null, syncedAt: null,
      createdAt: new Date(now).toISOString(), remindedDay: false, remindedHour: false,
    };
    noDouble(c);
    calls.push(c);
    return "saved";
  }, kind);
  return { google, people, calls, mail, store, calendar, book, events: (id = "h1") => google.of(key(id)) };
}
const event = (id: string, start: string, end: string, extra: object = {}): Item => ({ id, status: "confirmed", summary: "Dentist", start: { dateTime: start }, end: { dateTime: end }, ...extra });

describe("open times", () => {
  it("are the open hours, minus what is busy in Google Calendar", async () => {
    const s = setup();
    expect(await s.calendar.openTimes()).toEqual([T10, T1030, W10, W1030]);
    s.events().set("x", event("x", "2027-01-05T10:10:00-05:00", "2027-01-05T10:20:00-05:00"));
    expect(await s.calendar.openTimes()).toEqual([T1030, W10, W1030]);
    s.events().set("y", { id: "y", status: "confirmed", start: { date: "2027-01-06" }, end: { date: "2027-01-07" } }); // a day off
    expect(await s.calendar.openTimes()).toEqual([T1030]);
  });

  it("an event marked Free, declined or deleted blocks nothing", async () => {
    const s = setup();
    s.events().set("a", event("a", T10, W1030, { transparency: "transparent" }));
    s.events().set("b", event("b", T10, W1030, { attendees: [{ self: true, responseStatus: "declined" }] }));
    s.events().set("c", event("c", T10, W1030, { status: "cancelled" }));
    expect(await s.calendar.openTimes()).toHaveLength(4);
  });

  it("no calendar we can read means no times at all, never a guess", async () => {
    const s = setup();
    s.google.state.down = true;
    expect(await s.calendar.openTimes()).toBeNull();
    s.google.state.down = false;
    s.people[0].takesCalls = false;
    expect(await s.calendar.openTimes()).toBeNull();
  });

  it("with two hosts a time is open while either is free", async () => {
    const s = setup(["h1", "h2"]);
    s.events("h1").set("x", event("x", T10, W1030));
    expect(await s.calendar.openTimes()).toEqual([T10, T1030, W10, W1030]);
  });
});

describe("booking", () => {
  it("lands in Google Calendar with a video link and an invitation to the visitor", async () => {
    const s = setup();
    expect(await s.book(T10)).toMatchObject({ ok: true, saved: "saved", call: { starts: T10, ends: plus(T10, 20), hostEmail: "h1@example.test" } });
    const [{ url, body }] = s.google.writes();
    expect(url.searchParams.get("sendUpdates")).toBe("all");
    expect(url.searchParams.get("conferenceDataVersion")).toBe("1");
    expect(body).toMatchObject({ id: s.calls[0].uid, summary: "MioDio Clarity Call: Ana Diaz", attendees: [{ email: "ana@example.test" }] });
    expect(body!.description).toContain(`/book/${s.calls[0].uid}`);
    expect(s.calls[0]).toMatchObject({ syncedAt: "now", meetUrl: "https://meet.google.com/abc-defg-hij", timeZone: "America/Chicago" });
    // Gone from the open times, together with the break after it: 10:20 + 10 = 10:30 is fine.
    expect(await s.calendar.openTimes()).toEqual([T1030, W10, W1030]);
  });

  it("two visitors, one time: one gets it, the other is told it is taken", async () => {
    const s = setup();
    const results = await Promise.all([s.book(T10), s.book(T10)]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(s.calls).toHaveLength(1);
    expect(await s.book("2027-01-05T15:10:00.000Z")).toEqual({ ok: false }); // not a time we offer
  });

  it("the second host takes the call when the first is busy or was just booked", async () => {
    const s = setup(["h1", "h2"]);
    await Promise.all([s.book(T10), s.book(T10)]);
    expect(s.calls.map((c) => c.hostId).sort()).toEqual(["h1", "h2"]);
  });

  it("Google down right after booking: the call stays, and the job sends it later", async () => {
    const s = setup();
    const put = s.google.fetchFn;
    const fail = vi.fn<typeof fetch>(async (u, i) => (i?.method === "POST" && String(u).includes("/events") ? json({}, 503) : put(u, i)));
    const calendar = bookingCalendar({ store: s.store, google: googleCalendar(fail, SETTINGS), now: () => now, sendEmail: async () => ({ status: "sent" }) as never });
    s.calendar.book = calendar.book;
    expect((await s.book(T10)).ok).toBe(true);
    expect(s.calls[0]).toMatchObject({ status: "confirmed", syncedAt: null });
    // A look at the calendar must not read "not in Google yet" as "deleted in Google".
    await s.calendar.openTimes();
    expect(s.calls[0].status).toBe("confirmed");
    expect(await s.calendar.sync()).toMatchObject({ sent: 1 });
    expect(s.events().get(s.calls[0].uid)).toMatchObject({ status: "confirmed" });
  });

  it("an address Google refuses is not called booked", async () => {
    const s = setup();
    s.google.state.badAddress = true;
    expect(await s.book(T10)).toEqual({ ok: false });
    expect(s.calls[0].status).toBe("cancelled");
  });

  it("a calendar that can't make video links still gets the call", async () => {
    const s = setup();
    s.google.state.noMeet = true;
    expect((await s.book(T10)).ok).toBe(true);
    expect(s.calls[0]).toMatchObject({ syncedAt: "now", meetUrl: null });
  });
});

describe("a paid Strategy Session", () => {
  it("has its own length and notice, and is only held until it is paid for", async () => {
    const s = setup();
    // Half an hour by video fits twice; an hour onsite fits once, and needs three days: neither day has that.
    expect(await s.calendar.openFor(["clarity_remote", "clarity_onsite"])).toEqual({ clarity_remote: [T10, T1030, W10, W1030], clarity_onsite: [] });
    expect(await s.book(T10, "clarity_remote")).toMatchObject({ ok: true, call: { ends: plus(T10, 30) } });
    expect(s.google.writes()).toHaveLength(0); // no invitation yet
    await s.calendar.sync();
    expect(s.google.writes()).toHaveLength(0);
    expect(await s.calendar.openTimes()).not.toContain(T10); // but nobody else gets the time

    expect(await s.calendar.confirm(s.calls[0].uid)).toBe(true);
    expect(s.google.writes()[0].body).toMatchObject({ summary: "MioDio Strategy Session: Ana Diaz", attendees: [{ email: "ana@example.test" }] });
    expect(s.calls[0]).toMatchObject({ status: "confirmed", syncedAt: "now", meetUrl: "https://meet.google.com/abc-defg-hij" });
    expect(await s.calendar.confirm(s.calls[0].uid)).toBe(false); // nothing is held any more
  });

  it("onsite: the address is in the invitation, and there is no video link", async () => {
    now = Date.parse("2027-01-02T12:00:00Z"); // three days ahead
    const s = setup();
    expect((await s.book(T10, "clarity_onsite", "1 Main St, Tampa")).ok).toBe(true);
    await s.calendar.confirm(s.calls[0].uid);
    const { body } = s.google.writes()[0];
    expect(body).toMatchObject({ location: "1 Main St, Tampa", end: { dateTime: plus(T10, 60) } });
    expect(body).not.toHaveProperty("conferenceData");
  });

  it("can be moved once by the visitor, with two days' notice", async () => {
    const session = { kind: "clarity_remote" as const, moved: false, starts: W10 };
    expect(canMove(session, now)).toBe(true); // 51 hours ahead
    expect(canMove({ ...session, starts: T10 }, now)).toBe(false); // 27 hours ahead
    expect(canMove({ ...session, moved: true }, now)).toBe(false);
    expect(canMove({ kind: "plan_review", moved: true, starts: T10 }, now)).toBe(true);
    const s = setup();
    await s.book(W10, "clarity_remote");
    await s.calendar.confirm(s.calls[0].uid);
    expect(await s.calendar.moveByVisitor({ ...s.calls[0] }, W1030)).toBe("moved");
    expect(s.calls[0].moved).toBe(true);
  });
});

describe("in step both ways", () => {
  it("moved in the portal: moved in Google, same event", async () => {
    const s = setup();
    await s.book(T10);
    expect(await s.calendar.timesFor(s.calls[0])).toEqual([T1030, W10, W1030]);
    expect(await s.calendar.moveByVisitor({ ...s.calls[0] }, W10)).toBe("moved");
    expect(s.events().size).toBe(1);
    expect(s.events().get(s.calls[0].uid)).toMatchObject({ start: { dateTime: W10 }, end: { dateTime: plus(W10, 20) }, status: "confirmed" });
    expect(await s.calendar.moveByVisitor({ ...s.calls[0] }, "2027-01-06T15:10:00.000Z")).toBe("taken");
  });

  it("cancelled in the portal: gone in Google, and the time is open again", async () => {
    const s = setup();
    await s.book(T10);
    expect(await s.calendar.cancel({ ...s.calls[0] }, "the visitor")).toBe(true);
    expect(s.events().get(s.calls[0].uid)!.status).toBe("cancelled");
    expect(s.calls[0].syncedAt).toBe("now");
    expect(await s.calendar.openTimes()).toContain(T10);
  });

  it("moved or deleted in Google: the same happens here", async () => {
    const s = setup();
    await s.book(T10);
    Object.assign(s.events().get(s.calls[0].uid)!, { start: { dateTime: "2027-01-06T10:30:00-05:00" }, end: { dateTime: "2027-01-06T11:00:00-05:00" } });
    expect(await s.calendar.openTimes()).toEqual([T10, T1030, W10]); // Wed 10:00 ends 10:20: just enough break before 10:30
    expect(s.calls[0]).toMatchObject({ starts: W1030, ends: plus(W1030, 30), syncedAt: "now" });
    s.events().get(s.calls[0].uid)!.status = "cancelled";
    await s.calendar.openTimes();
    expect(s.calls[0].status).toBe("cancelled");
  });

  it("moved in Google onto another call: both times stay closed", async () => {
    const s = setup();
    await s.book(T10);
    await s.book(W10);
    // The database refuses the overlap, so the portal keeps Tuesday 10:00.
    Object.assign(s.events().get(s.calls[0].uid)!, { start: { dateTime: W10 }, end: { dateTime: plus(W10, 60) } });
    expect(await s.calendar.openTimes()).toEqual([T1030]);
    expect(s.calls[0].starts).toBe(T10);
  });

  it("a visitor's longer call only fits where all of it is free", async () => {
    const s = setup();
    await s.book(T10);
    s.calls[0].ends = plus(T10, 60);
    Object.assign(s.events().get(s.calls[0].uid)!, { end: { dateTime: plus(T10, 60) } });
    expect(await s.calendar.timesFor(s.calls[0])).toEqual([W10]);
    s.events().set("x", event("x", W1030, plus(W1030, 30)));
    expect(await s.calendar.timesFor(s.calls[0])).toEqual([]);
  });

  it("moved in Google to a day far outside what we read is still found", async () => {
    const s = setup();
    await s.book(T10);
    const far = event(s.calls[0].uid, "2027-03-02T15:00:00Z", "2027-03-02T15:20:00Z");
    // The list leaves it out; asking for it by its id finds it.
    const all = s.google.fetchFn;
    const calendar = bookingCalendar({
      store: s.store, now: () => now, sendEmail: async () => ({ status: "sent" }) as never,
      google: googleCalendar(async (u, i) => (new URL(String(u)).pathname.endsWith("/events") && (i?.method ?? "GET") === "GET" ? json({ items: [] }) : all(u, i)), SETTINGS),
    });
    s.events().set(far.id, far);
    await calendar.openTimes();
    expect(s.calls[0]).toMatchObject({ status: "confirmed", starts: "2027-03-02T15:00:00.000Z" });
  });

  it("the team may drag a call outside open hours, but never onto something else", async () => {
    const s = setup();
    await s.book(T10);
    s.events().set("x", event("x", "2027-01-05T19:00:00Z", "2027-01-05T20:00:00Z"));
    const by = { id: "h1", name: "Host" };
    expect(await s.calendar.moveByTeam({ ...s.calls[0] }, "2027-01-05T19:30:00.000Z", by)).toBe("taken");
    expect(await s.calendar.moveByTeam({ ...s.calls[0] }, "2027-01-05T21:00:00.000Z", by)).toBe("moved");
    expect(s.events().get(s.calls[0].uid)).toMatchObject({ start: { dateTime: "2027-01-05T21:00:00.000Z" } });
    expect(await s.calendar.moveByTeam({ ...s.calls[0] }, "2027-01-04T11:00:00.000Z", by)).toBe("taken"); // in the past
  });
});

describe("the 15-minute job", () => {
  it("reminds the day before and an hour before, once each", async () => {
    const s = setup();
    await s.book(W10);
    now = Date.parse(W10) - 25 * 3_600_000;
    await s.calendar.sync();
    expect(s.mail).toHaveLength(0);
    now = Date.parse(W10) - 23.8 * 3_600_000;
    await s.calendar.sync(); await s.calendar.sync();
    expect(s.mail).toHaveLength(1);
    expect(s.mail[0]).toMatchObject({ to: "ana@example.test", subject: "Reminder: your MioDio call is Wednesday, January 6 at 9:00 AM CST" });
    expect(s.mail[0].html).toContain("https://meet.google.com/abc-defg-hij");
    now = Date.parse(W10) - 3_600_000;
    await s.calendar.sync(); await s.calendar.sync();
    expect(s.mail).toHaveLength(2);
    expect(s.mail[1].idempotencyKey).not.toBe(s.mail[0].idempotencyKey);
  });

  it("no reminder for a call that was cancelled in Google a minute ago", async () => {
    const s = setup();
    await s.book(W10);
    s.events().get(s.calls[0].uid)!.status = "cancelled";
    now = Date.parse(W10) - 3_600_000;
    await s.calendar.sync();
    expect(s.mail).toHaveLength(0);
  });

  it("when Google ends our access, the host is told once and nobody can book", async () => {
    const s = setup();
    s.google.state.revoked = true;
    await s.calendar.sync(); await s.calendar.sync();
    expect(s.mail.map((m) => [m.to, m.subject])).toEqual([["h1@example.test", "Connect your Google Calendar again"]]);
    expect(await s.calendar.openTimes()).toBeNull();
  });
});

describe("connecting Google", () => {
  const google = (answer: object, status = 200) => googleCalendar(async () => json(answer, status), SETTINGS);
  const idToken = `x.${Buffer.from(JSON.stringify({ email: "h1@gmail.test" })).toString("base64url")}.y`;
  const input = { code: "c", redirectUri: "https://portal.test/x", verifier: "v" };

  it("asks for the events only, with a key that lasts", () => {
    const url = new URL(google({}).connectUrl({ redirectUri: "https://portal.test/x", state: "s", challenge: "c" }));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      scope: `openid email ${EVENTS_SCOPE}`, access_type: "offline", prompt: "consent", state: "s", code_challenge: "c", code_challenge_method: "S256", client_id: "client",
    });
  });
  it("needs the key, the address and the calendar box ticked", async () => {
    const good = { refresh_token: "r", id_token: idToken, scope: `openid ${EVENTS_SCOPE}` };
    expect(await google(good).exchange(input)).toEqual({ refreshToken: "r", email: "h1@gmail.test" });
    for (const bad of [{ ...good, scope: "openid" }, { ...good, refresh_token: undefined }, { ...good, id_token: "junk" }]) {
      await expect(google(bad).exchange(input)).rejects.toMatchObject({ status: 403 });
    }
    await expect(google({ error: "invalid_grant" }, 400).exchange(input)).rejects.toMatchObject({ revoked: true });
  });
});
