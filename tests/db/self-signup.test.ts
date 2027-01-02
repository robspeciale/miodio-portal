// Database tests for open sign-up (migration 20261208002200): a visitor who
// creates their own account gets a free lead account, named from what they
// typed, with a deal in the first CRM column. Only the server may run it.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_self_signup");
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];
const NEW_USER = "40000000-0000-4000-8000-000000000101";
const create = (q: Query, user = NEW_USER) =>
  one(q, "select public.signup_create_lead($1) as org", [user]).then((r) => r.org as string | null);
// A confirmed new person, with what they typed on the sign-up page.
const person = (meta: Record<string, string>, confirmed = true) => `
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values ('${NEW_USER}', 'New.Person@example.test', ${confirmed ? "now()" : "null"}, '${JSON.stringify(meta)}'::jsonb);`;

describe.skipIf(!ADMIN_URL)("open sign-up", () => {
  beforeAll(async () => {
    await h.setup();
  });
  afterAll(async () => {
    await h.teardown();
  });

  it("creates a lead company named as typed, with the person as Owner and a 'Signed up' deal", () =>
    server(async (q) => {
      const org = await create(q);
      expect(await one(q, "select name, status from public.organizations where id = $1", [org]))
        .toEqual({ name: "Bright Paws Grooming", status: "lead" });
      expect(await q("select user_id, role from public.org_members where org_id = $1", [org]))
        .toEqual([{ user_id: NEW_USER, role: "owner" }]);
      expect(await one(q, "select display_name from public.profiles where user_id = $1", [NEW_USER]))
        .toEqual({ display_name: "Pat Rivera" });
      expect(await one(q,
        `select s.key, d.source, d.title from public.deals d join public.pipeline_stages s on s.id = d.stage_id
          where d.org_id = $1`, [org])).toEqual({ key: "new_lead", source: "signup", title: "Bright Paws Grooming" });
      expect(await q("select 1 from public.crm_activities where org_id = $1", [org])).toHaveLength(1);
      expect(await q("select 1 from public.audit_log where action = 'signup.lead_account' and org_id = $1", [org])).toHaveLength(1);
    }, person({ full_name: " Pat Rivera ", company: "Bright Paws Grooming" })));

  it("no company typed: uses the person's name (Google's 'name' too), else the email", async () => {
    await server(async (q) => {
      const org = await create(q);
      expect((await one(q, "select name from public.organizations where id = $1", [org])).name).toBe("Pat Rivera");
    }, person({ name: "Pat Rivera" }));
    await server(async (q) => {
      const org = await create(q);
      expect((await one(q, "select name from public.organizations where id = $1", [org])).name).toBe("new.person@example.test");
    }, person({}));
  });

  it("runs once: a second call does nothing", () =>
    server(async (q) => {
      expect(await create(q)).toBeTruthy();
      expect(await create(q)).toBeNull();
      expect(await q("select 1 from public.deals where source = 'signup'")).toHaveLength(1);
    }, person({ company: "Once Co" })));

  it("something waiting from the website wins: the chat's lead account is used", () =>
    server(async (q) => {
      const org = await create(q);
      expect(await one(q, "select source from public.deals where org_id = $1", [org])).toEqual({ source: "site_chat" });
    }, `${person({ company: "Typed Co" })}
        insert into public.intake_sessions (email, status) values ('new.person@example.test', 'finished');`));

  // What the portal greets them with ("Welcome, Pat").
  const savedName = (q: Query) => q("select display_name from public.profiles where user_id = $1", [NEW_USER]);
  const book = (name: string) => `
    insert into public.bookings (cal_booking_uid, booking_type, starts_at, ends_at, attendee_name, attendee_email)
    values ('signup-name', 'clarity_remote', now() + interval '2 days', now() + interval '2 days 1 hour', '${name}', 'new.person@example.test');`;

  it("with a call already booked, still saves the name Google gave", () =>
    server(async (q) => {
      await create(q);
      expect(await savedName(q)).toEqual([{ display_name: "Pat Rivera" }]);
    }, person({ full_name: " Pat Rivera " }) + book("P. Rivera")));

  it("with a call already booked and no name on the account, saves the name they booked with", () =>
    server(async (q) => {
      await create(q);
      expect(await savedName(q)).toEqual([{ display_name: "Lena Lead" }]);
    }, person({}) + book("Lena Lead")));

  it("never replaces a name the person already chose", () =>
    server(async (q) => {
      await create(q);
      expect(await savedName(q)).toEqual([{ display_name: "Patty" }]);
    }, `${person({ full_name: "Pat Rivera" })} ${book("P. Rivera")}
        insert into public.profiles (user_id, display_name) values ('${NEW_USER}', 'Patty');`));

  it("does nothing for unconfirmed addresses, team members, or people already in a company", () =>
    server(async (q) => {
      expect(await create(q)).toBeNull();
      expect(await create(q, U.manager1)).toBeNull();
      expect(await create(q, U.ownerA)).toBeNull();
      expect(await q("select 1 from public.deals")).toEqual([]);
    }, person({ company: "Not Yet Co" }, false)));

  it("only the server may run it", async () => {
    for (const user of ["anon", "lead", "ownerA", "super1"] as const) {
      expect(await h.as(user, "aal2", (q) => fails(q(`select public.signup_create_lead('${NEW_USER}')`))), user)
        .toMatch(/permission denied/);
    }
  });
});
