// Database tests for ordering inside the portal (20270102130000_portal_orders.sql):
// whose chats a person sees, and a message to the team without the AI.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_portal_orders");
const ANON = "54000000-0000-4000-8000-000000000001";
const id = (n: number) => `54000000-0000-4000-8000-0000000000${n}`;
const MINE = id(11), BEFORE = id(12), THEIRS = id(13), TYPED = id(14), EMPTY = id(15);
const words = `'[{"role": "user", "text": "Hi", "at": "2027-01-01T00:00:00Z"}]'::jsonb`;
// ownerA's address, confirmed, and five chats: their own, one from before they
// had a login, one of ownerB, one where ownerB typed ownerA's address, and an empty one.
const chats = `
  insert into auth.users (id, email) values ('${ANON}', null);
  update auth.users set email = 'owner.a@example.test', email_confirmed_at = now() where id = '${U.ownerA}';
  update auth.users set email = 'owner.b@example.test', email_confirmed_at = now() where id = '${U.ownerB}';
  insert into public.intake_sessions (id, user_id, org_id, contact_email, transcript) values
    ('${MINE}', '${U.ownerA}', '${ORG.A}', null, ${words}),
    ('${BEFORE}', '${ANON}', null, 'Owner.A@example.test', ${words}),
    ('${THEIRS}', '${U.ownerB}', '${ORG.B}', null, ${words}),
    ('${TYPED}', '${U.ownerB}', '${ORG.B}', 'owner.a@example.test', ${words}),
    ('${EMPTY}', '${U.ownerA}', '${ORG.A}', null, '[]');`;

beforeAll(async () => { if (ADMIN_URL) await h.setup(); }, 120_000);
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("my_chats()", () => {
  const see = (who: "ownerA" | "ownerB" | "memberA", extra = "") => h.as(who, "aal1", async (q) =>
    Object.fromEntries((await q("select id, own from public.my_chats()")).map((r) => [r.id, r.own])), chats + extra);

  it("shows their own chats, and those from before they had a login", async () => {
    expect(await see("ownerA")).toEqual({ [MINE]: true, [BEFORE]: false });
    expect(await see("ownerB")).toEqual({ [THEIRS]: true, [TYPED]: true });
    expect(await see("memberA")).toEqual({});
  });

  it("only once the address is confirmed, and a confirmed address in the chat decides", async () => {
    expect(await see("ownerA", `update auth.users set email_confirmed_at = null where id = '${U.ownerA}';`)).toEqual({ [MINE]: true });
    expect(await see("ownerA", `update public.intake_sessions set email = 'someone@example.test', email_confirmed_at = now() where id = '${BEFORE}';`)).toEqual({ [MINE]: true });
  });

  it("is for signed-in people only", async () => {
    expect(await h.as("anon", "aal1", (q) => fails(q("select * from public.my_chats()")))).toMatch(/permission denied/);
  });
});

describe.skipIf(!ADMIN_URL)("ask_person()", () => {
  const ask = `select public.ask_person('${ORG.A}', ' A new order ', 'Can you call me?') as id`;
  it("opens a conversation where the AI stays out, with their message", async () => {
    const out = await h.as("memberA", "aal1", async (q) => {
      const thread = (await q(ask))[0].id;
      return [...await q("select subject, assistant_on, created_by from public.threads where id = $1", [thread]),
        ...await q("select kind, author_id, body from public.messages where thread_id = $1", [thread])];
    });
    expect(out).toEqual([{ subject: "A new order", assistant_on: false, created_by: U.memberA }, { kind: "client", author_id: U.memberA, body: "Can you call me?" }]);
  });

  it("not for another company, not for the team, not without signing in", async () => {
    expect(await h.as("ownerB", "aal1", (q) => fails(q(ask)))).toMatch(/Not allowed/);
    expect(await h.as("admin", "aal2", (q) => fails(q(ask)))).toMatch(/Not allowed/);
    expect(await h.as("anon", "aal1", (q) => fails(q(ask)))).toMatch(/permission denied/);
  });
});
