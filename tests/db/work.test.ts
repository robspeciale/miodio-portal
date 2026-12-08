// Database security tests for client work: projects, approvals, messages and files
// (migration 20261208000400). They sign in as each sample account and check what
// the DATABASE itself lets them see and do. Harness and sample accounts:
// tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type User } from "./harness";

const h = createHarness("portal_test_work");
const as = h.as;

// Fixed ids for the sample rows, so tests can point at them.
const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P = { A: id(1), B: id(2) }; // projects
const F = { A_member: id(10), A_owner: id(11), B: id(12) }; // files
const I = { A: id(20), B: id(21), A_done: id(22), B_done: id(23) }; // approval items
const V = { A: id(30), B: id(31), A_done: id(32), B_done: id(33) }; // version 1 of each item
const C = { A: id(40), B: id(41) }; // comments (A's by Member A)
const T = { A: id(50), B: id(51), L: id(52) }; // threads
const NOTE = id(61); // the internal note in A's thread

const seed = `
  insert into public.projects (id, org_id, name, status, manager_id) values
    ('${P.A}', '${ORG.A}', 'Website A', 'in_progress', '${U.manager1}'),
    ('${P.B}', '${ORG.B}', 'Website B', 'planning', null);
  insert into public.project_milestones (org_id, project_id, position, title) values
    ('${ORG.A}', '${P.A}', 1, 'Design'), ('${ORG.B}', '${P.B}', 1, 'Design');
  insert into public.project_updates (org_id, project_id, author_id, body) values
    ('${ORG.A}', '${P.A}', '${U.manager1}', 'Started'), ('${ORG.B}', '${P.B}', '${U.admin}', 'Started');
  insert into public.files (id, org_id, project_id, name, size_bytes, mime_type, sha256, uploaded_by, storage_path) values
    ('${F.A_member}', '${ORG.A}', '${P.A}', 'logo.png', 10, 'image/png', repeat('a', 64), '${U.memberA}', '${ORG.A}/logo.png'),
    ('${F.A_owner}', '${ORG.A}', null, 'brief.pdf', 20, 'application/pdf', repeat('b', 64), '${U.ownerA}', '${ORG.A}/brief.pdf'),
    ('${F.B}', '${ORG.B}', null, 'b.pdf', 30, 'application/pdf', repeat('c', 64), '${U.ownerB}', '${ORG.B}/b.pdf');
  insert into public.approval_items (id, org_id, project_id, title, type, status, current_version, created_by) values
    ('${I.A}', '${ORG.A}', '${P.A}', 'Home page copy', 'copy', 'waiting', 1, '${U.manager1}'),
    ('${I.B}', '${ORG.B}', '${P.B}', 'Logo', 'design', 'waiting', 1, '${U.admin}'),
    ('${I.A_done}', '${ORG.A}', null, 'Old item A', 'other', 'approved', 1, '${U.manager1}'),
    ('${I.B_done}', '${ORG.B}', null, 'Old item B', 'other', 'approved', 1, '${U.admin}');
  insert into public.approval_versions (id, org_id, item_id, version, content, file_id) values
    ('${V.A}', '${ORG.A}', '${I.A}', 1, 'Welcome to A', null),
    ('${V.B}', '${ORG.B}', '${I.B}', 1, null, '${F.B}'),
    ('${V.A_done}', '${ORG.A}', '${I.A_done}', 1, 'Old A', null),
    ('${V.B_done}', '${ORG.B}', '${I.B_done}', 1, 'Old B', null);
  insert into public.approval_comments (id, org_id, item_id, version_id, author_id, body, anchor) values
    ('${C.A}', '${ORG.A}', '${I.A}', '${V.A}', '${U.memberA}', 'Change this word', '{"type":"text","start":0,"end":7}'),
    ('${C.B}', '${ORG.B}', '${I.B}', '${V.B}', '${U.ownerB}', 'Bigger please', null);
  insert into public.approval_decisions (org_id, item_id, version_id, decision, decided_by) values
    ('${ORG.A}', '${I.A_done}', '${V.A_done}', 'approved', '${U.ownerA}'),
    ('${ORG.B}', '${I.B_done}', '${V.B_done}', 'approved', '${U.ownerB}');
  insert into public.threads (id, org_id, subject, created_by) values
    ('${T.A}', '${ORG.A}', 'Launch', '${U.ownerA}'),
    ('${T.B}', '${ORG.B}', 'Launch', '${U.ownerB}'),
    ('${T.L}', '${ORG.L}', 'Questions', '${U.lead}');
  insert into public.messages (id, org_id, thread_id, author_id, kind, body, is_internal_note) values
    ('${id(60)}', '${ORG.A}', '${T.A}', '${U.ownerA}', 'client', 'When do we launch?', false),
    ('${NOTE}', '${ORG.A}', '${T.A}', '${U.manager1}', 'staff', 'Client is nervous about dates', true),
    ('${id(62)}', '${ORG.B}', '${T.B}', '${U.ownerB}', 'client', 'Hello', false),
    ('${id(63)}', '${ORG.L}', '${T.L}', '${U.lead}', 'client', 'Hi team', false);
  insert into public.thread_reads (thread_id, user_id, org_id) values
    ('${T.A}', '${U.ownerA}', '${ORG.A}'), ('${T.A}', '${U.manager1}', '${ORG.A}'), ('${T.B}', '${U.ownerB}', '${ORG.B}');
  insert into storage.objects (bucket_id, name, owner_id) values
    ('org-files', '${ORG.A}/logo.png', '${U.memberA}'),
    ('org-files', '${ORG.A}/brief.pdf', '${U.ownerA}'),
    ('org-files', '${ORG.B}/b.pdf', '${U.ownerB}');
`;

type Aal = "aal1" | "aal2";

// The organizations whose rows this user can read in one table.
const orgsSeen = (user: User, aal: Aal, table: string, column = "org_id") =>
  as(user, aal, async (q) =>
    (await q(`select distinct ${column}::text as o from ${table} order by 1`)).map((r) => r.o as string));

// Turns a promise of rows into a row count.
const count = async (p: Promise<Record<string, unknown>[]>) => (await p).length;

describe.skipIf(!ADMIN_URL)("client work: projects, approvals, messages, files", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });

  afterAll(() => h.teardown());

  // ------------------------------------------------------------------
  // The spec's role table, for every table in this migration.
  // ------------------------------------------------------------------
  describe("who sees which rows (the spec's role table)", () => {
    const tables: Record<string, string[]> = {
      "public.projects": [ORG.A, ORG.B],
      "public.project_milestones": [ORG.A, ORG.B],
      "public.project_updates": [ORG.A, ORG.B],
      "public.files": [ORG.A, ORG.B],
      "public.approval_items": [ORG.A, ORG.B],
      "public.approval_versions": [ORG.A, ORG.B],
      "public.approval_comments": [ORG.A, ORG.B],
      "public.approval_decisions": [ORG.A, ORG.B],
      "public.threads": [ORG.A, ORG.B, ORG.L],
      "public.messages": [ORG.A, ORG.B, ORG.L],
    };
    const only = (seeded: string[], ...orgs: string[]) => seeded.filter((o) => orgs.includes(o)).sort();

    for (const [table, seeded] of Object.entries(tables)) {
      it(`${table}: each role sees exactly its own clients`, async () => {
        const all = [...seeded].sort();
        expect(await orgsSeen("ownerA", "aal1", table)).toEqual(only(seeded, ORG.A));
        expect(await orgsSeen("memberA", "aal1", table)).toEqual(only(seeded, ORG.A));
        expect(await orgsSeen("ownerB", "aal1", table)).toEqual(only(seeded, ORG.B));
        expect(await orgsSeen("lead", "aal1", table)).toEqual(only(seeded, ORG.L));
        expect(await orgsSeen("manager1", "aal2", table)).toEqual(only(seeded, ORG.A));
        expect(await orgsSeen("manager1", "aal1", table)).toEqual([]);
        expect(await orgsSeen("manager2", "aal2", table)).toEqual([]);
        expect(await orgsSeen("admin", "aal1", table)).toEqual([]);
        expect(await orgsSeen("super1", "aal1", table)).toEqual([]);
        expect(await orgsSeen("admin", "aal2", table)).toEqual(all);
        expect(await orgsSeen("super1", "aal2", table)).toEqual(all);
        expect(await as("anon", "aal1", (q) => fails(q(`select * from ${table}`)))).toMatch(/permission denied/);
      });
    }

    it("public.thread_reads: everyone sees only their own read marks", async () => {
      const users = (user: User, aal: Aal) => orgsSeen(user, aal, "public.thread_reads", "user_id");
      expect(await users("ownerA", "aal1")).toEqual([U.ownerA]);
      expect(await users("memberA", "aal1")).toEqual([]);
      expect(await users("ownerB", "aal1")).toEqual([U.ownerB]);
      expect(await users("manager1", "aal2")).toEqual([U.manager1]);
      expect(await users("manager1", "aal1")).toEqual([]);
      expect(await users("manager2", "aal2")).toEqual([]);
      expect(await users("super1", "aal2")).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.thread_reads")))).toMatch(/permission denied/);
    });

    it("thread_reads: you can mark only your own reads, in your own clients", async () => {
      const mark = (user: string, thread: string, org: string) =>
        `insert into public.thread_reads (thread_id, org_id) values ('${thread}', '${org}')${user}`;
      expect(await as("memberA", "aal1", (q) => fails(q(mark("", T.A, ORG.A))))).toBe(false);
      expect(await as("memberA", "aal1", (q) => fails(q(mark("", T.B, ORG.B))))).toMatch(/row-level security/);
      // Someone else's read mark cannot be touched.
      expect(await as("memberA", "aal1", (q) =>
        count(q(`update public.thread_reads set last_read_at = now() where user_id = '${U.ownerA}' returning 1`)))).toBe(0);
    });
  });

  // ------------------------------------------------------------------
  // Projects: projects.manage writes (managers, admins, superadmins).
  // ------------------------------------------------------------------
  describe("projects", () => {
    const add = (org: string) => `insert into public.projects (org_id, name) values ('${org}', 'New')`;

    it("an assigned manager adds projects to their client only, after two-factor", async () => {
      expect(await as("manager1", "aal2", (q) => fails(q(add(ORG.A))))).toBe(false);
      expect(await as("manager1", "aal2", (q) => fails(q(add(ORG.B))))).toMatch(/row-level security/);
      expect(await as("manager1", "aal1", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
      expect(await as("manager2", "aal2", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
      expect(await as("admin", "aal2", (q) => fails(q(add(ORG.B))))).toBe(false);
    });

    it("clients read projects but cannot manage them", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) =>
        count(q(`update public.projects set name = 'x' where id = '${P.A}' returning 1`)))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => count(q(`delete from public.projects where id = '${P.A}' returning 1`)))).toBe(0);
    });

    it("a milestone cannot be filed under another client's project", async () => {
      const wrong = `insert into public.project_milestones (org_id, project_id, title) values ('${ORG.A}', '${P.B}', 'x')`;
      expect(await as("manager1", "aal2", (q) => fails(q(wrong)))).toMatch(/foreign key/);
    });

    it("a project cannot be moved to another client", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(`update public.projects set org_id = '${ORG.B}' where id = '${P.A}'`))))
        .toMatch(/permission denied/);
    });

    it("every change is in the audit log", async () => {
      const entry = await as("manager1", "aal2", async (q) => {
        await q(add(ORG.A));
        await q("reset role");
        return (await q("select action, actor_id, org_id from public.audit_log order by id desc limit 1"))[0];
      });
      expect(entry).toEqual({ action: "projects.insert", actor_id: U.manager1, org_id: ORG.A });
    });
  });

  // ------------------------------------------------------------------
  // Approvals
  // ------------------------------------------------------------------
  describe("approvals", () => {
    const decide = (item: string, decision = "approved") =>
      `select public.decide_approval('${item}', '${decision}', 'Looks good') as id`;

    it("staff with approvals.request create items; clients cannot", async () => {
      const add = (org: string) => `insert into public.approval_items (org_id, title) values ('${org}', 'Menu')`;
      expect(await as("manager1", "aal2", (q) => fails(q(add(ORG.A))))).toBe(false);
      expect(await as("manager1", "aal2", (q) => fails(q(add(ORG.B))))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => fails(q(add(ORG.A))))).toMatch(/row-level security/);
    });

    it("staff cannot mark an item approved themselves; they can only withdraw it", async () => {
      const set = (item: string, status: string) =>
        `update public.approval_items set status = '${status}' where id = '${item}'`;
      expect(await as("manager1", "aal2", (q) => fails(q(set(I.A, "approved"))))).toMatch(/Only the client/);
      expect(await as("super1", "aal2", (q) => fails(q(set(I.A, "changes_requested"))))).toMatch(/Only the client/);
      expect(await as("manager1", "aal2", (q) => fails(q(set(I.A, "withdrawn"))))).toBe(false);
      // An approved item stays approved.
      expect(await as("manager1", "aal2", (q) => fails(q(set(I.A_done, "withdrawn"))))).toMatch(/Only the client/);
      // And the version counter is out of reach of direct edits.
      expect(await as("manager1", "aal2", (q) =>
        fails(q(`update public.approval_items set current_version = 5 where id = '${I.A}'`)))).toMatch(/permission denied/);
    });

    it("staff post a new version: numbered, current, and waiting again", async () => {
      const after = await as("manager1", "aal2", async (q) => {
        await q(`select public.post_approval_version('${I.A}', 'Welcome to A, v2', null, 'Shorter headline')`);
        return {
          item: (await q(`select current_version, status from public.approval_items where id = '${I.A}'`))[0],
          versions: (await q(`select version from public.approval_versions where item_id = '${I.A}' order by version`)).map((r) => r.version),
        };
      }, `update public.approval_items set status = 'changes_requested' where id = '${I.A}'`);
      expect(after).toEqual({ item: { current_version: 2, status: "waiting" }, versions: [1, 2] });
    });

    it("only staff who reach the client post versions", async () => {
      const post = `select public.post_approval_version('${I.A}', 'v2')`;
      expect(await as("memberA", "aal1", (q) => fails(q(post)))).toMatch(/Not allowed/);
      expect(await as("ownerA", "aal1", (q) => fails(q(post)))).toMatch(/Not allowed/);
      expect(await as("manager2", "aal2", (q) => fails(q(post)))).toMatch(/Not allowed/);
      expect(await as("manager1", "aal1", (q) => fails(q(post)))).toMatch(/Not allowed/);
      // Direct inserts are not possible at all: only the function adds versions.
      expect(await as("manager1", "aal2", (q) => fails(q(
        `insert into public.approval_versions (org_id, item_id, version, content) values ('${ORG.A}', '${I.A}', 2, 'x')`))))
        .toMatch(/permission denied/);
    });

    it("a version's file must belong to the same client", async () => {
      expect(await as("manager1", "aal2", (q) => fails(q(`select public.post_approval_version('${I.A}', null, '${F.B}')`))))
        .toMatch(/foreign key/);
    });

    it("Member A can decide, and the decision records person, time, IP and device", async () => {
      const headers = { "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "TestBrowser/1.0" };
      const result = await as("memberA", "aal1", async (q) => {
        const decisionId = (await q(decide(I.A, "changes_requested")))[0].id;
        const row = (await q(`select decision, decided_by, host(ip) as ip, user_agent, version_id, note,
                                     decided_at is not null as timed
                                from public.approval_decisions where id = $1`, [decisionId]))[0];
        const item = (await q(`select status from public.approval_items where id = '${I.A}'`))[0];
        // A second decision on the same version is refused. (The savepoint lets
        // the transaction carry on after that expected error.)
        await q("savepoint second");
        const again = await fails(q(decide(I.A)));
        await q("rollback to savepoint second");
        await q("reset role");
        const audit = (await q(`select actor_id, org_id, host(ip) as ip, user_agent from public.audit_log
                                 where action = 'approvals.decide' order by id desc limit 1`))[0];
        return { row, item, again, audit };
      }, undefined, headers);
      expect(result.row).toEqual({
        decision: "changes_requested", decided_by: U.memberA, ip: "203.0.113.7", user_agent: "TestBrowser/1.0",
        version_id: V.A, note: "Looks good", timed: true,
      });
      expect(result.item).toEqual({ status: "changes_requested" });
      expect(result.again).toMatch(/not waiting/);
      expect(result.audit).toEqual({ actor_id: U.memberA, org_id: ORG.A, ip: "203.0.113.7", user_agent: "TestBrowser/1.0" });
    });

    it("staff can never decide for a client, superadmins included", async () => {
      expect(await as("super1", "aal2", (q) => fails(q(decide(I.A))))).toMatch(/Not allowed/);
      expect(await as("admin", "aal2", (q) => fails(q(decide(I.A))))).toMatch(/Not allowed/);
      expect(await as("manager1", "aal2", (q) => fails(q(decide(I.A))))).toMatch(/Not allowed/);
      // Nor can anyone write a decision row directly.
      expect(await as("memberA", "aal1", (q) => fails(q(
        `insert into public.approval_decisions (org_id, item_id, version_id, decision) values ('${ORG.A}', '${I.A}', '${V.A}', 'approved')`))))
        .toMatch(/permission denied/);
    });

    it("nobody decides on another client's item", async () => {
      expect(await as("ownerB", "aal1", (q) => fails(q(decide(I.A))))).toMatch(/Not allowed/);
      expect(await as("lead", "aal1", (q) => fails(q(decide(I.A))))).toMatch(/Not allowed/);
      expect(await as("ownerA", "aal1", (q) => fails(q(decide(I.A))))).toBe(false);
    });

    it("a decision or a version can never be changed or deleted, by anyone", async () => {
      for (const table of ["approval_decisions", "approval_versions"]) {
        expect(await as("super1", "aal2", (q) => fails(q(`update public.${table} set org_id = org_id`)))).toMatch(/permission denied/);
        expect(await as("ownerA", "aal1", (q) => fails(q(`delete from public.${table}`)))).toMatch(/permission denied/);
        expect(await as("server", "aal1", (q) => fails(q(`delete from public.${table}`)))).toMatch(/permission denied/);
        // Even the database owner is stopped by the trigger.
        expect(await fails(h.db.query(`delete from public.${table}`))).toMatch(/never be changed or deleted/);
        expect(await fails(h.db.query(`truncate public.${table} cascade`))).toMatch(/never be changed or deleted/);
      }
      expect(await fails(h.db.query(`update public.approval_decisions set decision = 'changes_requested'`)))
        .toMatch(/never be changed or deleted/);
    });

    it("comments: approvals.comment adds them, as yourself, pinned to a spot", async () => {
      const add = (item: string, version: string, extra = "", extraVal = "") =>
        `insert into public.approval_comments (org_id, item_id, version_id, body, anchor${extra})
         values ('${ORG.A}', '${item}', '${version}', 'Fix', '{"type":"point","x":0.4,"y":0.2}'${extraVal})`;
      expect(await as("memberA", "aal1", (q) => fails(q(add(I.A, V.A))))).toBe(false);
      expect(await as("manager1", "aal2", (q) => fails(q(add(I.A, V.A))))).toBe(false);
      // A reply to Member A's comment.
      expect(await as("ownerA", "aal1", (q) => fails(q(add(I.A, V.A, ", parent_id", `, '${C.A}'`))))).toBe(false);
      // Posting as someone else is impossible.
      expect(await as("memberA", "aal1", (q) => fails(q(add(I.A, V.A, ", author_id", `, '${U.ownerA}'`)))))
        .toMatch(/permission denied/);
      // Not in another client's company, not when unassigned, not on a version of another item.
      expect(await as("ownerB", "aal1", (q) => fails(q(add(I.A, V.A))))).toMatch(/row-level security/);
      expect(await as("manager2", "aal2", (q) => fails(q(add(I.A, V.A))))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => fails(q(add(I.A, V.A_done))))).toMatch(/foreign key/);
    });

    it("comments: only the author edits, and only the text and resolved flag", async () => {
      const edit = `update public.approval_comments set body = 'Edited', resolved = true where id = '${C.A}' returning 1`;
      expect(await as("memberA", "aal1", (q) => count(q(edit)))).toBe(1);
      expect(await as("ownerA", "aal1", (q) => count(q(edit)))).toBe(0);
      expect(await as("super1", "aal2", (q) => count(q(edit)))).toBe(0);
      expect(await as("memberA", "aal1", (q) => fails(q(`update public.approval_comments set item_id = '${I.A_done}' where id = '${C.A}'`))))
        .toMatch(/permission denied/);
      expect(await as("memberA", "aal1", (q) => fails(q(`delete from public.approval_comments where id = '${C.A}'`))))
        .toMatch(/permission denied/);
    });
  });

  // ------------------------------------------------------------------
  // Messages
  // ------------------------------------------------------------------
  describe("messages", () => {
    const send = (thread: string, org: string, extraCols = "", extraVals = "") =>
      `insert into public.messages (org_id, thread_id, body${extraCols}) values ('${org}', '${thread}', 'Hi'${extraVals}) returning kind`;
    const notes = (user: User, aal: Aal) =>
      as(user, aal, (q) => count(q("select 1 from public.messages where is_internal_note")));

    it("internal notes reach only staff who reach the client", async () => {
      expect(await notes("ownerA", "aal1")).toBe(0);
      expect(await notes("memberA", "aal1")).toBe(0);
      expect(await notes("ownerB", "aal1")).toBe(0);
      expect(await notes("manager1", "aal2")).toBe(1);
      expect(await notes("manager2", "aal2")).toBe(0);
      expect(await notes("admin", "aal2")).toBe(1);
      expect(await notes("super1", "aal1")).toBe(0);
      expect(await as("ownerA", "aal1", (q) => count(q(`select 1 from public.messages where id = '${NOTE}'`)))).toBe(0);
      // Owner A still gets the rest of the thread.
      expect(await as("ownerA", "aal1", (q) => count(q(`select 1 from public.messages where thread_id = '${T.A}'`)))).toBe(1);
    });

    it("a client sends as themselves, as a client message", async () => {
      expect(await as("ownerA", "aal1", (q) => q(send(T.A, ORG.A)))).toEqual([{ kind: "client" }]);
      expect(await as("manager1", "aal2", (q) => q(send(T.A, ORG.A)))).toEqual([{ kind: "staff" }]);
      expect(await as("lead", "aal1", (q) => q(send(T.L, ORG.L)))).toEqual([{ kind: "client" }]);
    });

    it("a client cannot post as someone else, or as staff, the assistant or the system", async () => {
      expect(await as("memberA", "aal1", (q) => fails(q(send(T.A, ORG.A, ", author_id", `, '${U.ownerA}'`)))))
        .toMatch(/permission denied/);
      for (const kind of ["staff", "assistant", "system"]) {
        expect(await as("memberA", "aal1", (q) => fails(q(send(T.A, ORG.A, ", kind", `, '${kind}'`)))))
          .toMatch(/row-level security/);
      }
    });

    it("a client cannot write an internal note; an assigned manager can", async () => {
      const note = (user: User, aal: Aal) =>
        as(user, aal, (q) => fails(q(send(T.A, ORG.A, ", is_internal_note", ", true"))));
      expect(await note("ownerA", "aal1")).toMatch(/row-level security|check constraint/);
      expect(await note("memberA", "aal1")).toMatch(/row-level security|check constraint/);
      expect(await note("manager1", "aal2")).toBe(false);
      expect(await note("manager2", "aal2")).toMatch(/row-level security/);
    });

    it("nobody sends into another client's thread", async () => {
      expect(await as("ownerB", "aal1", (q) => fails(q(send(T.A, ORG.A))))).toMatch(/row-level security/);
      // Pointing at A's thread while claiming B's org breaks the (thread, org) link.
      expect(await as("ownerB", "aal1", (q) => fails(q(send(T.A, ORG.B))))).toMatch(/foreign key/);
    });

    it("messages are never edited or deleted from the portal", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q("update public.messages set body = 'x'")))).toMatch(/permission denied/);
      expect(await as("super1", "aal2", (q) => fails(q("delete from public.messages")))).toMatch(/permission denied/);
    });

    it("threads: clients open them; only staff assign and close", async () => {
      const open = `insert into public.threads (org_id, subject) values ('${ORG.A}', 'New question')`;
      const close = `update public.threads set status = 'closed' where id = '${T.A}' returning 1`;
      expect(await as("memberA", "aal1", (q) => fails(q(open)))).toBe(false);
      expect(await as("ownerB", "aal1", (q) => fails(q(open)))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => count(q(close)))).toBe(0);
      expect(await as("manager2", "aal2", (q) => count(q(close)))).toBe(0);
      expect(await as("manager1", "aal2", (q) => count(q(close)))).toBe(1);
    });
  });

  // ------------------------------------------------------------------
  // Files and storage
  // ------------------------------------------------------------------
  describe("files", () => {
    const record = (org: string, path: string) =>
      `insert into public.files (org_id, name, size_bytes, mime_type, sha256, storage_path)
       values ('${org}', 'x.pdf', 1, 'application/pdf', repeat('d', 64), '${path}')`;
    const remove = (file: string) => `delete from public.files where id = '${file}' returning 1`;

    it("files.use adds records, as yourself, inside the client's own folder", async () => {
      expect(await as("memberA", "aal1", (q) => fails(q(record(ORG.A, `${ORG.A}/x.pdf`))))).toBe(false);
      expect(await as("memberA", "aal1", (q) => fails(q(record(ORG.B, `${ORG.B}/x.pdf`))))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => fails(q(record(ORG.A, `${ORG.B}/x.pdf`))))).toMatch(/check constraint/);
      expect(await as("lead", "aal1", (q) => fails(q(record(ORG.L, `${ORG.L}/x.pdf`))))).toMatch(/row-level security/);
    });

    it("Members delete their own files; files.delete holders delete any in their client", async () => {
      expect(await as("memberA", "aal1", (q) => count(q(remove(F.A_member))))).toBe(1);
      expect(await as("memberA", "aal1", (q) => count(q(remove(F.A_owner))))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => count(q(remove(F.A_member))))).toBe(1);
      expect(await as("ownerB", "aal1", (q) => count(q(remove(F.A_member))))).toBe(0);
      expect(await as("manager1", "aal2", (q) => count(q(remove(F.A_member))))).toBe(1);
      expect(await as("manager2", "aal2", (q) => count(q(remove(F.A_member))))).toBe(0);
    });

    it("a file used by an approval version cannot be deleted", async () => {
      expect(await as("ownerB", "aal1", (q) => fails(q(remove(F.B))))).toMatch(/foreign key/);
    });

    describe("storage bucket org-files", () => {
      const seen = (user: User, aal: Aal) =>
        as(user, aal, async (q) =>
          (await q("select name from storage.objects where bucket_id = 'org-files' order by name")).map((r) => (r.name as string).split("/")[0]));
      const upload = (path: string) =>
        `insert into storage.objects (bucket_id, name, owner_id) values ('org-files', '${path}', auth.uid()::text)`;
      const del = (path: string) => `delete from storage.objects where name = '${path}' returning 1`;

      it("Owner A reads objects under A's folder, never B's", async () => {
        expect(new Set(await seen("ownerA", "aal1"))).toEqual(new Set([ORG.A]));
        expect(await as("ownerA", "aal1", (q) => count(q(`select 1 from storage.objects where name like '${ORG.B}/%'`)))).toBe(0);
        expect(new Set(await seen("ownerB", "aal1"))).toEqual(new Set([ORG.B]));
        expect(new Set(await seen("manager1", "aal2"))).toEqual(new Set([ORG.A]));
        expect(await seen("manager1", "aal1")).toEqual([]);
        expect(await seen("manager2", "aal2")).toEqual([]);
        expect(await seen("admin", "aal1")).toEqual([]);
        expect(new Set(await seen("admin", "aal2"))).toEqual(new Set([ORG.A, ORG.B]));
      });

      it("uploads need files.use in the folder's client", async () => {
        expect(await as("memberA", "aal1", (q) => fails(q(upload(`${ORG.A}/new.pdf`))))).toBe(false);
        expect(await as("memberA", "aal1", (q) => fails(q(upload(`${ORG.B}/new.pdf`))))).toMatch(/row-level security/);
        expect(await as("memberA", "aal1", (q) => fails(q(upload("new.pdf"))))).toMatch(/row-level security/);
        expect(await as("memberA", "aal1", (q) => fails(q(upload("not-an-org/new.pdf"))))).toMatch(/row-level security/);
        expect(await as("lead", "aal1", (q) => fails(q(upload(`${ORG.L}/new.pdf`))))).toMatch(/row-level security/);
        expect(await as("manager1", "aal1", (q) => fails(q(upload(`${ORG.A}/new.pdf`))))).toMatch(/row-level security/);
      });

      it("deleting: your own upload, or any with files.delete", async () => {
        expect(await as("memberA", "aal1", (q) => count(q(del(`${ORG.A}/logo.png`))))).toBe(1);
        expect(await as("memberA", "aal1", (q) => count(q(del(`${ORG.A}/brief.pdf`))))).toBe(0);
        expect(await as("ownerA", "aal1", (q) => count(q(del(`${ORG.A}/logo.png`))))).toBe(1);
        expect(await as("ownerA", "aal1", (q) => count(q(del(`${ORG.B}/b.pdf`))))).toBe(0);
        // Someone removed from the company loses their own uploads too.
        const removed = `update public.org_members set status = 'removed' where user_id = '${U.memberA}'`;
        expect(await as("memberA", "aal1", (q) => count(q(del(`${ORG.A}/logo.png`))), removed)).toBe(0);
      });
    });
  });

  // ------------------------------------------------------------------
  // View as client: a superadmin sees A as its Owner does, read-only.
  // ------------------------------------------------------------------
  describe("view as client", () => {
    let headers: Record<string, string>;
    beforeAll(async () => {
      // Start a session as super1 and keep it (commit), so later requests can use it.
      const session = await as("super1", "aal2", async (q) => {
        const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking an approval for the client"]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return sid;
      });
      headers = { "x-view-as": session };
    });
    const viewing = <T>(fn: Parameters<typeof as<T>>[2]) => as("super1", "aal2", fn, undefined, headers);

    it("sees A's items only, and no internal notes", async () => {
      expect(await viewing(async (q) => (await q("select distinct org_id::text as o from public.approval_items")).map((r) => r.o)))
        .toEqual([ORG.A]);
      expect(await viewing((q) => count(q("select 1 from public.messages where is_internal_note")))).toBe(0);
      expect(await viewing((q) => count(q(`select 1 from public.messages where thread_id = '${T.A}'`)))).toBe(1);
      expect(await viewing(async (q) => (await q("select name from storage.objects")).every((r) => (r.name as string).startsWith(ORG.A))))
        .toBe(true);
    });

    it("cannot decide, comment, post a message, post a version or upload", async () => {
      expect(await viewing((q) => fails(q(`select public.decide_approval('${I.A}', 'approved')`)))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(
        `insert into public.approval_comments (org_id, item_id, version_id, body) values ('${ORG.A}', '${I.A}', '${V.A}', 'x')`))))
        .toMatch(/row-level security/);
      expect(await viewing((q) => fails(q(
        `insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T.A}', 'x')`))))
        .toMatch(/row-level security/);
      expect(await viewing((q) => fails(q(`select public.post_approval_version('${I.A}', 'v2')`)))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q(
        `insert into storage.objects (bucket_id, name) values ('org-files', '${ORG.A}/x.pdf')`))))
        .toMatch(/row-level security/);
      expect(await viewing((q) => count(q(`delete from public.files where id = '${F.A_owner}' returning 1`)))).toBe(0);
      expect(await viewing((q) => count(q(`delete from storage.objects where name = '${ORG.A}/brief.pdf' returning 1`)))).toBe(0);
    });
  });
});
