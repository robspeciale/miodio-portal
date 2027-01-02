// Database tests for "everyone who books is a lead right away"
// (20261228010000_booking_leads.sql): the lead a booking makes, who may join
// it, and the plan a client sees on their home page.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_booking_leads");
const SESSION = "52000000-0000-4000-8000-000000000001";
const VISITOR = "52000000-0000-4000-8000-000000000002";
const SESSION_2 = "52000000-0000-4000-8000-000000000003";
const VISITOR_2 = "52000000-0000-4000-8000-000000000004";
const PERSON = "52000000-0000-4000-8000-000000000005";
const EMAIL = "new.person@example.test";
const HASH = "a".repeat(64);
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];

const transcript = JSON.stringify([
  { role: "assistant", text: "Your plan is below.", at: "2026-12-27T10:00:00Z", plan: { items: [{ offer: "ai_fibers", name: "AI Fibers", does: ["Sends invoices"] }], verify: ["Your tools"] } },
  { role: "user", text: "a private line", at: "2026-12-27T10:01:00Z" },
]);
// A signed-out visitor's chat with a plan card and a Live plan.
const chat = (id = SESSION, visitor = VISITOR) => `
  insert into auth.users (id, email) values ('${visitor}', null);
  insert into public.intake_sessions (id, user_id, transcript) values ('${id}', '${visitor}', '${transcript}');
  insert into public.live_plans (intake_session_id, user_id) values ('${id}', '${visitor}');`;
const person = `insert into auth.users (id, email, email_confirmed_at) values ('${PERSON}', '${EMAIL}', now());`;

// "c1", "p2": the number is the day, and chat and page calls have their own hour (one host, no overlaps).
const at = (uid: string, minutes: number) => new Date(Date.UTC(2027, 0, 4 + Number(uid.slice(1)), uid[0] === "c" ? 15 : 17, minutes)).toISOString();
type Saved = { booking_id: string; org_id: string | null };
const fromChat = (q: Query, uid: string, { session = SESSION, visitor = VISITOR, email = EMAIL } = {}) =>
  one(q, `select public.intake_plan_review_save($1, $2, $3, 'portal', $5, $6,
            'New Person', $4, 'm1@example.test', 'Host') as r`, [session, visitor, uid, email, at(uid, 0), at(uid, 30)]).then((x) => x.r as Saved);
const fromPage = (q: Query, uid: string, email = EMAIL) =>
  one(q, `select public.calendar_record_call($1, 'portal', $3, $4,
            'New Person', $2, 'm1@example.test', 'Host') as r`, [uid, email, at(uid, 0), at(uid, 30)]).then((x) => x.r as Saved);
const join = (q: Query) => one(q, "select public.signup_create_lead($1) as org", [PERSON]).then((r) => r.org as string | null);
const orgOfChat = (q: Query, id = SESSION) => one(q, "select org_id from public.intake_sessions where id = $1", [id]).then((r) => r.org_id);
// The next queries run as this signed-in person, inside the same transaction.
const become = async (q: Query, id: string) => {
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated", aal: "aal2" })]);
  await q("set local role authenticated");
};
const beServer = (q: Query) => q("set local role service_role");

beforeAll(async () => { if (ADMIN_URL) await h.setup(); });
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("a booked Clarity Call makes a lead", () => {
  it("booked in the chat: a lead with a deal, the chat, the plan and the call, and nobody in it", () =>
    server(async (q) => {
      const { org_id: org } = await fromChat(q, "c1");
      expect(await one(q, "select name, status from public.organizations where id = $1", [org])).toEqual({ name: "New Person", status: "lead" });
      expect(await q("select 1 from public.org_members where org_id = $1", [org])).toEqual([]);
      expect(await q("select d.source, d.owner_id, d.intake_session_id, s.key from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1", [org]))
        .toEqual([{ source: "site_chat", owner_id: U.manager1, intake_session_id: SESSION, key: "session_booked" }]);
      expect(await orgOfChat(q)).toBe(org);
      expect(await one(q, "select org_id from public.live_plans where intake_session_id = $1", [SESSION])).toEqual({ org_id: org });
    }, chat()));

  it("booked on the booking page: a lead too, and a repeat of the same booking changes nothing", () =>
    server(async (q) => {
      const { org_id: org } = await fromPage(q, "p1");
      expect(org).toBeTruthy();
      expect((await fromPage(q, "p1")).org_id).toBe(org);
      expect(await q("select 1 from public.crm_activities where org_id = $1", [org])).toHaveLength(1);
    }));

  it("a second booking with the same address goes to the same lead", () =>
    server(async (q) => {
      const { org_id: org } = await fromPage(q, "p1");
      expect((await fromPage(q, "p2", "New.Person@Example.test")).org_id).toBe(org);
      expect(await q("select 1 from public.deals where org_id = $1", [org])).toHaveLength(1);
    }));

  it("people already in a company, and the team's own tests, make no lead", () =>
    server(async (q) => {
      expect((await fromPage(q, "p1", "ownerA@example.test")).org_id).toBe(ORG.A);
      expect((await fromPage(q, "p2", "m1@example.test")).org_id).toBeNull();
    }));

  it("typing someone else's address does not let a chat into their lead", () =>
    server(async (q) => {
      const { org_id: org } = await fromPage(q, "p1");
      // Another visitor's chat books under the same address: the call is theirs, the chat is not.
      expect((await fromChat(q, "c1")).org_id).toBe(org);
      expect(await orgOfChat(q)).toBeNull();
      // The same chat under its own address gets a lead of its own.
      const own = await fromChat(q, "c2", { email: "someone.else@example.test" });
      expect(own.org_id).not.toBe(org);
      expect(await orgOfChat(q)).toBe(own.org_id);
    }, chat()));

  it("a lead opens only to the address that made it", () =>
    server(async (q) => {
      const { org_id: org } = await fromChat(q, "c1", { email: "first@example.test" });
      expect((await fromChat(q, "c2")).org_id).toBe(org); // the same chat, another address
      expect(await join(q)).not.toBe(org);
      expect(await q("select 1 from public.org_members where org_id = $1", [org])).toEqual([]);
    }, chat() + person));

  it("only the server may save a call", async () => {
    for (const who of ["anon", "lead", "manager1", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(fromPage(q, "p1")))).toMatch(/permission denied/);
    }
  });
});

describe.skipIf(!ADMIN_URL)("the person joins their lead", () => {
  it("signing up on their own: no second company, and their other chat is linked", () =>
    server(async (q) => {
      const { org_id: org } = await fromPage(q, "p1");
      await fromChat(q, "c1");
      expect(await join(q)).toBe(org);
      expect(await q("select user_id, role from public.org_members where org_id = $1", [org])).toEqual([{ user_id: PERSON, role: "owner" }]);
      expect(await orgOfChat(q)).toBe(org);
      expect(await q("select 1 from public.deals where org_id = $1", [org])).toHaveLength(1);
      expect(await join(q)).toBeNull();
    }, chat() + person));

  it("accepting the team's invitation: joins, links the rest, and the plan is there", () =>
    server(async (q) => {
      const { org_id: org } = await fromPage(q, "p1");
      await fromChat(q, "c1");
      await become(q, U.super1);
      await q("select public.create_invitation($1, $2, 'owner', null, 'New Person', $3)", [org, EMAIL, HASH]);
      await become(q, PERSON);
      await q("select public.accept_invitation($1)", [HASH]);
      expect((await one(q, "select public.my_plan($1) as p", [org])).p)
        .toEqual({ items: [{ offer: "ai_fibers", name: "AI Fibers", does: ["Sends invoices"] }], at: "2026-12-27T10:00:00Z" });
      await beServer(q);
      expect(await orgOfChat(q)).toBe(org);
      expect(await q("select role from public.org_members where org_id = $1", [org])).toEqual([{ role: "owner" }]);
    }, chat() + person));

  it("an invitation as Member makes them a Member, not an Owner", () =>
    server(async (q) => {
      const { org_id: org } = await fromPage(q, "p1");
      await become(q, U.super1);
      await q("select public.create_invitation($1, $2, 'member', null, 'New Person', $3)", [org, EMAIL, HASH]);
      await become(q, PERSON);
      await q("select public.accept_invitation($1)", [HASH]);
      await beServer(q);
      expect(await q("select user_id, role from public.org_members where org_id = $1", [org])).toEqual([{ user_id: PERSON, role: "member" }]);
    }, person));

  it("signing up and booking in the same second: one company", async () => {
    // Two real connections, because the point is what one sees of the other. This data is kept
    // (nothing is rolled back), so it has its own address and day; the database is dropped at the end.
    const url = new URL(ADMIN_URL!);
    url.pathname = "/portal_test_booking_leads";
    const [signup, booking] = [new Client({ connectionString: url.href }), new Client({ connectionString: url.href })];
    const [id, email] = ["52000000-0000-4000-8000-000000000009", "same.second@example.test"];
    try {
      await Promise.all([signup.connect(), booking.connect()]);
      await signup.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())", [id, email]);
      await signup.query("begin");
      const org = (await signup.query("select public.signup_create_lead($1) as org", [id])).rows[0].org;
      expect(org).toBeTruthy();
      const booked = fromPage(async (sql, params) => (await booking.query(sql, params)).rows, "p20", email);
      // The booking is waiting for the sign-up now: let it get there, then finish the sign-up.
      await new Promise((done) => setTimeout(done, 300));
      await signup.query("commit");
      expect((await booked).org_id).toBe(org);
    } finally {
      await Promise.allSettled([signup.end(), booking.end()]);
    }
  });
});

describe.skipIf(!ADMIN_URL)("the plan on the home page", () => {
  const setup = chat() + chat(SESSION_2, VISITOR_2) + `update public.intake_sessions set org_id = '${ORG.L}' where id = '${SESSION}';
    insert into public.bookings (org_id, intake_session_id, booking_type, cal_booking_uid, starts_at, ends_at, status, attendee_name, attendee_email)
    values ('${ORG.A}', '${SESSION_2}', 'plan_review', 'x1', now(), now() + interval '1 hour', 'confirmed', 'A', 'a@example.test');`;
  const plan = (q: Query, org: string) => one(q, "select public.my_plan($1) as p", [org]).then((r) => r.p);

  it("is for the company's own people, also when only their call came from the chat", async () => {
    expect(await h.as("lead", "aal2", (q) => plan(q, ORG.L), setup)).toBeTruthy();
    expect(await h.as("ownerA", "aal2", (q) => plan(q, ORG.A), setup)).toBeTruthy();
    expect(await h.as("ownerB", "aal2", (q) => plan(q, ORG.L), setup)).toBeNull();
    expect(await h.as("ownerB", "aal2", (q) => plan(q, ORG.B), setup)).toBeNull();
    expect(await h.as("anon", "aal2", (q) => fails(plan(q, ORG.L)), setup)).toMatch(/permission denied/);
  });
});
