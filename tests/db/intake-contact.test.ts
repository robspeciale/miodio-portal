// Database tests for a website visitor leaving their details
// (20261224180000_intake_contact.sql): who may save them, what is saved, who
// is alerted, and who on the team can then read the chat.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_intake_contact");
const SESSION = "52000000-0000-4000-8000-000000000001";
const VISITOR = "52000000-0000-4000-8000-000000000002";
const chat = (org: string | null = null) => `
  insert into auth.users (id, email) values ('${VISITOR}', null);
  insert into public.intake_sessions (id, user_id, org_id) values ('${SESSION}', '${VISITOR}', ${org ? `'${org}'` : "null"});`;
const save = (q: Query, user = VISITOR, email = "ana@example.test") =>
  q("select public.intake_contact_save($1, $2, 'Ana Diaz', $3, '555 010 2030') as r", [SESSION, user, email]).then((r) => r[0].r);

beforeAll(async () => { if (ADMIN_URL) await h.setup(); });
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("a visitor leaves their details", () => {
  it("only the server may save them or ask who is alerted", async () => {
    for (const who of ["anon", "lead", "ownerA", "manager1", "admin", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(save(q)))).toMatch(/permission denied/);
      expect(await h.as(who, "aal2", (q) => fails(q("select * from public.intake_contact_team()")))).toMatch(/permission denied/);
    }
  });

  it("saves them on the visitor's own chat; a correction keeps the first moment", async () => {
    const out = await h.as("server", "aal2", async (q) => {
      const first = await save(q);
      const second = await save(q, VISITOR, "ana.new@example.test");
      return { first, second, row: (await q("select email, contact_name, contact_phone, status, contact_requested_at is not null as asked from public.intake_sessions where id = $1", [SESSION]))[0] };
    }, chat());
    expect(out.first).toEqual({ org_id: null, needs_account: true, first: true });
    expect(out.second).toMatchObject({ first: false });
    expect(out.row).toEqual({ email: "ana.new@example.test", contact_name: "Ana Diaz", contact_phone: "555 010 2030", status: "finished", asked: true });
  });

  it("refuses someone else's chat and a bad email", async () => {
    expect(await h.as("server", "aal2", (q) => fails(save(q, U.ownerB)), chat())).toMatch(/Not this visitor/);
    expect(await h.as("server", "aal2", (q) => fails(save(q, VISITOR, "nope")), chat())).toMatch(/Bad contact/);
  });

  it("a chat that belongs to a lead: a note on its deal", async () => {
    const out = await h.as("server", "aal2", async (q) => ({
      r: await save(q),
      row: (await q("select email, contact_email from public.intake_sessions where id = $1", [SESSION]))[0],
      notes: await q("select body from public.crm_activities where org_id = $1 and body like 'Asked in the website chat%'", [ORG.L]),
    }), `${chat(ORG.L)}
      update public.intake_sessions set email = 'old@example.test' where id = '${SESSION}';
      insert into public.deals (org_id, stage_id, kind, title, source)
      select '${ORG.L}', id, 'lead', 'Lead', 'site_chat' from public.pipeline_stages where key = 'new_lead';`);
    expect(out.r).toEqual({ org_id: ORG.L, needs_account: false, first: true });
    // The chat keeps its own (account) email; the address they typed is saved beside it.
    expect(out.row).toEqual({ email: "old@example.test", contact_email: "ana@example.test" });
    expect(out.notes).toEqual([{ body: "Asked in the website chat to be contacted: Ana Diaz, ana@example.test, 555 010 2030." }]);
  });

  it("admins are alerted and can read a chat with no company; managers and clients cannot", async () => {
    const team = await h.as("server", "aal2", (q) => q("select user_id from public.intake_contact_team()"));
    const ids = team.map((r) => r.user_id);
    expect(ids).toContain(U.admin);
    expect(ids).toContain(U.super1);
    expect(ids).not.toContain(U.manager1);
    const sees = (who: "admin" | "manager1" | "ownerA") => h.as(who, "aal2", (q) => q("select id from public.intake_sessions where id = $1", [SESSION]), chat());
    expect(await sees("admin")).toHaveLength(1);
    expect(await sees("manager1")).toHaveLength(0);
    expect(await sees("ownerA")).toHaveLength(0);
  });
});
