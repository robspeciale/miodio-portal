// Proves the staging sample data (scripts/seed-staging.ts) loads cleanly on a
// database built from every migration, and gives each sample person the
// right role.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedSql } from "../../scripts/seed-staging";
import { ADMIN_URL, createHarness } from "./harness";

const h = createHarness("portal_test_seed_staging");
// Five new accounts, as the Auth admin API would create them.
const id = { alex: randomUUID(), maya: randomUUID(), dana: randomUUID(), jordan: randomUUID(), sam: randomUUID() };

describe.skipIf(!ADMIN_URL)("staging sample data", () => {
  beforeAll(async () => {
    await h.setup();
    for (const [tag, uid] of Object.entries(id)) {
      await h.db.query("insert into auth.users (id, email) values ($1, $2)", [uid, `demo+${tag}@example.test`]);
    }
    await h.db.query(seedSql(id, "demo@example.test"));
  });
  afterAll(() => h.teardown());

  it("makes Alex a superadmin and Maya a manager, with plus-address emails", async () => {
    const { rows } = await h.db.query(
      "select full_name, role::text, email from public.staff_members where user_id = any($1::uuid[]) order by full_name",
      [[id.alex, id.maya]]);
    expect(rows).toEqual([
      { full_name: "Alex Morgan", role: "superadmin", email: "demo+alex@example.test" },
      { full_name: "Maya Chen", role: "manager", email: "demo+maya@example.test" },
    ]);
  });

  it("puts Dana (Owner) and Jordan (Member) in Brightside, and Sam in the lead company", async () => {
    const { rows } = await h.db.query(
      `select o.name, o.status::text, m.role::text, m.user_id from public.org_members m
         join public.organizations o on o.id = m.org_id where m.user_id = any($1::uuid[]) order by o.name, m.role`,
      [[id.dana, id.jordan, id.sam]]);
    expect(rows).toEqual([
      { name: "Brightside Cleaning Co.", status: "client", role: "owner", user_id: id.dana },
      { name: "Brightside Cleaning Co.", status: "client", role: "member", user_id: id.jordan },
      { name: "Summit Property Care", status: "lead", role: "owner", user_id: id.sam },
    ]);
  });

  it("adds the project, a waiting approval, a conversation and the lead's deal", async () => {
    const { rows } = await h.db.query(`select
      (select count(*)::int from public.project_milestones) as milestones,
      (select count(*)::int from public.approval_items where status = 'waiting') as waiting,
      (select count(*)::int from public.messages) as messages,
      (select count(*)::int from public.deals) as deals`);
    expect(rows[0]).toEqual({ milestones: 4, waiting: 1, messages: 2, deals: 1 });
  });
});
