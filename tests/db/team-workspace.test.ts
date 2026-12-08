// Database tests for the team screens (src/lib/team/actions.ts and
// queries.ts). The team screens add no tables; they write through the rules
// earlier migrations set up. These tests run the SAME steps the server
// actions run, as each sample person, and check the database allows exactly
// the right people:
//   * creating a client company with its manager and first Owner invitation
//     (clients.manage: admins and superadmins after two-factor);
//   * a project, a milestone, an update, then an approval item with its
//     version 1, which the client's own people can then see (projects.manage
//     and approvals.request: the assigned manager, admins, superadmins);
//   * renaming, assigning a manager and archiving a company;
//   * a note on a lead's deal;
//   * what the dashboard reads (a manager sees only their own clients).
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_team_workspace");

// A superadmin's view-as session on client A (read-only), made in beforeAll.
let viewAs = "";
type Who = { who: User; aal: "aal1" | "aal2"; viewAs?: boolean };
const run = <T,>(w: Who, fn: (q: Query) => Promise<T>, setup?: string) =>
  h.as(w.who, w.aal, fn, setup, w.viewAs ? { "x-view-as": viewAs } : undefined);

const ADMIN: Who = { who: "admin", aal: "aal2" };
const SUPER: Who = { who: "super1", aal: "aal2" };
const M1: Who = { who: "manager1", aal: "aal2" }; // assigned to client A
const M2: Who = { who: "manager2", aal: "aal2" }; // assigned to nobody
const OWNER_A: Who = { who: "ownerA", aal: "aal1" };
const LEAD: Who = { who: "lead", aal: "aal1" };
const VIEW_AS: Who = { who: "super1", aal: "aal2", viewAs: true };
const ADMIN_NO_2FA: Who = { who: "admin", aal: "aal1" };

// Switches the signed-in person inside the same (rolled back) transaction,
// to look at what someone else would now see.
// A refusal must come from the access rules (row-level security, a
// permission check or missing rights), never from a typo in the test.
const REFUSED = /row-level security|not allowed|permission denied/i;

const actAs = (q: Query, user: string) =>
  q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated", aal: "aal1" })]);

describe.skipIf(!ADMIN_URL)("team screens: who may do what", () => {
  beforeAll(async () => {
    await h.setup();
    viewAs = (await h.db.query(
      `insert into public.impersonation_sessions (superadmin_id, superadmin_name, org_id, reason)
       values ($1, 'Super One', $2, 'Checking the team screens') returning id`, [U.super1, ORG.A])).rows[0].id;
  }, 60_000);
  afterAll(() => h.teardown());

  // -------------------------------------------------------------------------
  // New client company (createClientCompany)
  // -------------------------------------------------------------------------
  const createCompany = (q: Query) => (async () => {
    const org = (await q("insert into public.organizations (name, status) values ('New Co', 'client') returning id"))[0].id;
    await q("insert into public.org_assignments (org_id, staff_user_id) values ($1, $2)", [org, U.manager1]);
    await q(`select public.create_invitation($1, 'owner@newco.test', 'owner', null, 'Nina Owner', repeat('a', 64))`, [org]);
    return org as string;
  })();

  it("admins and superadmins (after two-factor) create a client with its manager and Owner invite", async () => {
    for (const w of [ADMIN, SUPER]) {
      const result = await run(w, async (q) => {
        const org = await createCompany(q);
        return (await q(
          `select o.status, i.email, i.client_role, (select count(*)::int from public.org_assignments a where a.org_id = o.id) as managers
             from public.organizations o join public.invitations i on i.org_id = o.id where o.id = $1`, [org]))[0];
      });
      expect(result, w.who).toEqual({ status: "client", email: "owner@newco.test", client_role: "owner", managers: 1 });
    }
  });

  it("nobody else can create a client company", async () => {
    for (const w of [M1, M2, OWNER_A, LEAD, VIEW_AS, ADMIN_NO_2FA]) {
      expect(await fails(run(w, createCompany)), `${w.who}${w.viewAs ? " (view as)" : ""}`).toMatch(REFUSED);
    }
  });

  // -------------------------------------------------------------------------
  // Project, milestone, update, approval item with version 1
  // -------------------------------------------------------------------------
  const workSteps = (q: Query, org: string) => (async () => {
    const project = (await q("insert into public.projects (org_id, name, status) values ($1, 'Lead bots', 'in_progress') returning id", [org]))[0].id;
    await q("insert into public.project_milestones (org_id, project_id, title, position) values ($1, $2, 'Kickoff', 1)", [org, project]);
    await q("update public.project_milestones set status = 'done', completed_at = now() where project_id = $1", [project]);
    await q("insert into public.project_updates (org_id, project_id, body) values ($1, $2, 'Kickoff done.')", [org, project]);
    const item = (await q(
      "insert into public.approval_items (org_id, title, type, project_id) values ($1, 'Lead reply email', 'copy', $2) returning id",
      [org, project]))[0].id;
    await q("select public.post_approval_version($1, 'Hello, thanks for writing.', null, null)", [item]);
    return item as string;
  })();

  it("the assigned manager, admins and superadmins post work the client then sees", async () => {
    for (const w of [M1, ADMIN, SUPER]) {
      const seen = await run(w, async (q) => {
        const item = await workSteps(q, ORG.A);
        await actAs(q, U.memberA); // now look as a Member of client A
        return {
          item: (await q("select status, current_version from public.approval_items where id = $1", [item]))[0],
          version: (await q("select content from public.approval_versions where item_id = $1", [item]))[0],
          updates: (await q("select body from public.project_updates where org_id = $1", [ORG.A])).map((r) => r.body),
        };
      });
      expect(seen, w.who).toEqual({
        item: { status: "waiting", current_version: 1 },
        version: { content: "Hello, thanks for writing." },
        updates: ["Kickoff done."],
      });
    }
  });

  it("an unassigned manager, the client and a read-only view-as session cannot", async () => {
    for (const w of [M2, OWNER_A, VIEW_AS, { who: "manager1", aal: "aal1" } as Who]) {
      expect(await fails(run(w, (q) => workSteps(q, ORG.A))), w.who).toMatch(REFUSED);
    }
    // The assigned manager of A cannot post work for client B either.
    expect(await fails(run(M1, (q) => workSteps(q, ORG.B)))).toMatch(REFUSED);
  });

  it("a client of another company never sees the new approval item", async () => {
    const seen = await run(M1, async (q) => {
      const item = await workSteps(q, ORG.A);
      await actAs(q, U.ownerB);
      return q("select id from public.approval_items where id = $1", [item]);
    });
    expect(seen).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Company details, managers, archive
  // -------------------------------------------------------------------------
  const rename = (q: Query) => q("update public.organizations set name = 'Client A Renamed' where id = $1 returning id", [ORG.A]);

  it("admins rename a company; a manager's rename changes nothing", async () => {
    expect(await run(ADMIN, rename)).toHaveLength(1);
    expect(await run(M1, rename)).toHaveLength(0); // no org.settings: the row is not updatable
  });

  it("only clients.manage assigns or removes a manager", async () => {
    const assign = (q: Query) => q("insert into public.org_assignments (org_id, staff_user_id) values ($1, $2)", [ORG.B, U.manager2]);
    expect(await fails(run(ADMIN, assign))).toBe(false);
    for (const w of [M1, M2, OWNER_A, VIEW_AS]) expect(await fails(run(w, assign)), w.who).toMatch(REFUSED);
    const remove = (q: Query) => q("delete from public.org_assignments where org_id = $1 returning org_id", [ORG.A]);
    expect(await run(ADMIN, remove)).toHaveLength(1);
    expect(await run(M1, remove)).toHaveLength(0);
  });

  it("only clients.manage archives a client", async () => {
    const archive = (q: Query) => q("select public.archive_organization($1)", [ORG.A]);
    const after = await run(ADMIN, async (q) => {
      await archive(q);
      return (await q("select status, work_ended_at is not null as ended from public.organizations where id = $1", [ORG.A]))[0];
    });
    expect(after).toEqual({ status: "past", ended: true });
    for (const w of [M1, OWNER_A, VIEW_AS, ADMIN_NO_2FA]) expect(await fails(run(w, archive)), w.who).toMatch(REFUSED);
  });

  // -------------------------------------------------------------------------
  // A note on a lead's deal (addLeadNote)
  // -------------------------------------------------------------------------
  const DEAL = "40000000-0000-4000-8000-000000000001";
  const leadDeal = `insert into public.deals (id, org_id, stage_id, title, source, owner_id)
    select '${DEAL}', '${ORG.L}', id, 'Lead Co', 'site_chat', '${U.manager2}' from public.pipeline_stages where key = 'new_lead'`;
  const note = (author: string) => (q: Query) =>
    q("insert into public.crm_activities (deal_id, org_id, kind, body, author_id) values ($1, $2, 'note', 'Called them.', $3)",
      [DEAL, ORG.L, author]);

  it("the deal's owner and admins add notes under their own name; the lead and other managers cannot", async () => {
    expect(await fails(run(M2, note(U.manager2), leadDeal))).toBe(false);
    expect(await fails(run(ADMIN, note(U.admin), leadDeal))).toBe(false);
    expect(await fails(run(M2, note(U.admin), leadDeal))).toMatch(REFUSED); // not under someone else's name
    expect(await fails(run(M1, note(U.manager1), leadDeal))).toMatch(REFUSED);
    expect(await fails(run(LEAD, note(U.lead), leadDeal))).toMatch(REFUSED);
  });

  // -------------------------------------------------------------------------
  // What the dashboard reads
  // -------------------------------------------------------------------------
  const waiting = `
    insert into public.approval_items (org_id, title, status, current_version) values
      ('${ORG.A}', 'A item', 'waiting', 1), ('${ORG.B}', 'B item', 'waiting', 1);`;
  const titles = (q: Query) =>
    q("select title from public.approval_items where status = 'waiting' and current_version >= 1 order by title")
      .then((rows) => rows.map((r) => r.title));

  it("a manager's dashboard counts only their own clients; admins see all", async () => {
    expect(await run(M1, titles, waiting)).toEqual(["A item"]);
    expect(await run(M2, titles, waiting)).toEqual([]);
    expect(await run(ADMIN, titles, waiting)).toEqual(["A item", "B item"]);
    expect(await run(ADMIN_NO_2FA, titles, waiting)).toEqual([]);
  });
});
