// Database tests for what the client Approvals and Messages screens rely on
// (src/lib/approvals/*, src/lib/messages/*). The tables themselves are tested
// in work.test.ts; these tests run the SAME statements the screens' server
// actions send, as every sample role:
//   * deciding (public.decide_approval) on version 2 of an item, with a note,
//     the signed client IP and the browser's user agent, and a Member whose
//     approvals.decide right was taken away;
//   * the "is there anything new" read marks (thread_reads), written as an
//     update-then-insert because an upsert would need rights clients lack;
//   * internal notes never reaching a client, even when asked for by name.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type User } from "./harness";
import { CLIENT_IP_HEADER, signClientIp } from "../../src/lib/supabase/client-ip";

const h = createHarness("portal_test_approvals_messages");
const as = h.as;
type Aal = "aal1" | "aal2";

const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ITEM = id(1); // client A's item, waiting on version 2
const V1 = id(2);
const V2 = id(3);
const ITEM_B = id(4); // client B's item, waiting on version 1
const VB = id(5);
const T = id(10); // client A's thread
const TB = id(11); // client B's thread
const NOTE = id(12); // the internal note in A's thread
const KEY = "test-key-0123456789abcdef0123456789abcdef"; // test value only

const seed = `
  insert into public.approval_items (id, org_id, title, type, status, current_version, created_by) values
    ('${ITEM}', '${ORG.A}', 'Lead reply email', 'copy', 'waiting', 2, '${U.manager1}'),
    ('${ITEM_B}', '${ORG.B}', 'Logo', 'design', 'waiting', 1, '${U.admin}');
  insert into public.approval_versions (id, org_id, item_id, version, content, change_note) values
    ('${V1}', '${ORG.A}', '${ITEM}', 1, 'Hi there. Call the office line.', null),
    ('${V2}', '${ORG.A}', '${ITEM}', 2, 'Hi there. Reply with a time.', 'Shorter opening'),
    ('${VB}', '${ORG.B}', '${ITEM_B}', 1, 'Logo text', null);
  insert into public.threads (id, org_id, subject, created_by) values
    ('${T}', '${ORG.A}', 'Starter build', '${U.ownerA}'),
    ('${TB}', '${ORG.B}', 'Billing', '${U.ownerB}');
  insert into public.messages (org_id, thread_id, author_id, kind, body, is_internal_note, created_at) values
    ('${ORG.A}', '${T}', '${U.ownerA}', 'client', 'When does it go live?', false, now() - interval '3 hours'),
    ('${ORG.A}', '${T}', '${U.manager1}', 'staff', 'Next week.', false, now() - interval '2 hours'),
    ('${ORG.B}', '${TB}', '${U.ownerB}', 'client', 'Hello', false, now() - interval '2 hours');
  -- The note is the newest message: the client's preview must still skip it.
  insert into public.messages (id, org_id, thread_id, author_id, kind, body, is_internal_note, created_at) values
    ('${NOTE}', '${ORG.A}', '${T}', '${U.manager1}', 'staff', 'Staff only: client is worried', true, now() - interval '1 hour');
  insert into vault.decrypted_secrets (name, decrypted_secret) values ('portal_client_ip_key', '${KEY}');
`;

// What src/lib/approvals/actions.ts sends.
const decide = (decision = "approved", note: string | null = null, item = ITEM) =>
  `select public.decide_approval('${item}', '${decision}', ${note === null ? "null" : `'${note}'`}) as id`;
// A personal "deny" on approvals.decide for Member A in client A.
const denyDecide = `insert into public.permission_overrides (user_id, org_id, permission_key, effect)
                    values ('${U.memberA}', '${ORG.A}', 'approvals.decide', 'deny')`;

// The two statements src/lib/messages/actions.ts runs to mark a thread read.
const update = (thread: string, user: string) =>
  `update public.thread_reads set last_read_at = now() where thread_id = '${thread}' and user_id = '${user}' returning thread_id`;
const insert = (thread: string, org: string) =>
  `insert into public.thread_reads (thread_id, org_id, last_read_at) values ('${thread}', '${org}', now()) returning user_id`;

describe.skipIf(!ADMIN_URL)("client approvals and messages screens", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("deciding", () => {
    it("Owner A approves version 2 with a note: the decision is stored with IP, device and note", async () => {
      const headers = {
        "cf-connecting-ip": "76.76.21.21", // our server's address, as Supabase sees it
        [CLIENT_IP_HEADER]: signClientIp("192.0.2.44", U.ownerA, KEY),
        "user-agent": "Mozilla/5.0 (iPhone) Test",
      };
      const result = await as("ownerA", "aal1", async (q) => {
        const decisionId = (await q(decide("approved", "Ship it")))[0].id;
        const row = (await q(
          `select decision, note, decided_by, version_id, host(ip) as ip, ip_source, user_agent
             from public.approval_decisions where id = $1`, [decisionId]))[0];
        const item = (await q(`select status, current_version from public.approval_items where id = '${ITEM}'`))[0];
        return { row, item };
      }, undefined, headers);
      expect(result.row).toEqual({
        decision: "approved", note: "Ship it", decided_by: U.ownerA, version_id: V2,
        ip: "192.0.2.44", ip_source: "portal_signed", user_agent: "Mozilla/5.0 (iPhone) Test",
      });
      expect(result.item).toEqual({ status: "approved", current_version: 2 });
    });

    it("who may decide on client A's item, for every sample role", async () => {
      const tries: [User, Aal, string | undefined, boolean][] = [
        ["ownerA", "aal1", undefined, true],
        ["memberA", "aal1", undefined, true],
        ["memberA", "aal1", denyDecide, false], // a Member without the decide right
        ["ownerB", "aal1", undefined, false],
        ["lead", "aal1", undefined, false],
        ["manager1", "aal2", undefined, false], // staff never decide for a client
        ["manager2", "aal2", undefined, false],
        ["admin", "aal1", undefined, false],
        ["admin", "aal2", undefined, false],
        ["super1", "aal1", undefined, false],
        ["super1", "aal2", undefined, false],
      ];
      for (const [user, aal, setup, allowed] of tries) {
        const error = await as(user, aal, (q) => fails(q(decide())), setup);
        expect(error === false, `${user} ${aal}${setup ? " (denied)" : ""}`).toBe(allowed);
        if (!allowed) expect(error).toMatch(/Not allowed/);
      }
      // A signed-out visitor cannot even call the function.
      expect(await as("anon", "aal1", (q) => fails(q(decide())))).toMatch(/permission denied/);
    });

    it("the page's permission check agrees: a Member without the right reads and comments, but cannot decide", async () => {
      const rights = (setup?: string) => as("memberA", "aal1", async (q) => (await q(
        `select public.can('approvals.decide', '${ORG.A}') as decide, public.can('approvals.comment', '${ORG.A}') as comment,
                (select count(*)::int from public.approval_versions where item_id = '${ITEM}') as versions`))[0], setup);
      expect(await rights()).toEqual({ decide: true, comment: true, versions: 2 });
      expect(await rights(denyDecide)).toEqual({ decide: false, comment: true, versions: 2 });
      // And no decision row appears when they try anyway.
      expect(await as("memberA", "aal1", async (q) => {
        await q("savepoint try");
        await fails(q(decide()));
        await q("rollback to savepoint try");
        return (await q(`select count(*)::int as n from public.approval_decisions where item_id = '${ITEM}'`))[0].n;
      }, denyDecide)).toBe(0);
    });

    it("requesting changes needs no note, and the item then waits for the team", async () => {
      const item = await as("memberA", "aal1", async (q) => {
        await q(decide("changes_requested"));
        return (await q(`select status from public.approval_items where id = '${ITEM}'`))[0];
      });
      expect(item).toEqual({ status: "changes_requested" });
    });

    it("comments the screen posts: pinned to words, and replies on the same item only", async () => {
      const pinned = `insert into public.approval_comments (org_id, item_id, version_id, body, anchor)
                      values ('${ORG.A}', '${ITEM}', '${V2}', 'Which time?', '{"type":"text","start":10,"end":27}') returning id`;
      const result = await as("memberA", "aal1", async (q) => {
        const parent = (await q(pinned))[0].id as string;
        await q(`insert into public.approval_comments (org_id, item_id, version_id, parent_id, body)
                 values ('${ORG.A}', '${ITEM}', '${V2}', '${parent}', 'Either works')`);
        // A reply pointing at a comment of another item is refused.
        await q("savepoint wrong");
        const wrong = await fails(q(`insert into public.approval_comments (org_id, item_id, version_id, parent_id, body)
                 values ('${ORG.A}', '${ITEM}', '${V1}', '${id(999)}', 'x')`));
        await q("rollback to savepoint wrong");
        return { wrong, count: (await q(`select count(*)::int as n from public.approval_comments where item_id = '${ITEM}'`))[0].n };
      });
      expect(result).toEqual({ wrong: expect.stringMatching(/foreign key/), count: 2 });
      expect(await as("ownerB", "aal1", (q) => fails(q(pinned)))).toMatch(/row-level security/);
    });
  });

  describe("messages", () => {
    it("marking read: update your own mark, or add it the first time", async () => {
      const result = await as("ownerA", "aal1", async (q) => {
        const first = await q(update(T, U.ownerA)); // nothing yet
        const added = await q(insert(T, ORG.A));
        const second = await q(update(T, U.ownerA));
        return { first: first.length, added: added[0].user_id, second: second.length };
      });
      expect(result).toEqual({ first: 0, added: U.ownerA, second: 1 });
    });

    it("an upsert (which also rewrites thread and org) is refused, which is why the screen does not use one", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(
        `insert into public.thread_reads (thread_id, org_id, last_read_at) values ('${T}', '${ORG.A}', now())
         on conflict (thread_id, user_id) do update set thread_id = excluded.thread_id, org_id = excluded.org_id,
           last_read_at = excluded.last_read_at`)))).toMatch(/permission denied/);
    });

    it("nobody marks another client's thread, or someone else's mark", async () => {
      expect(await as("ownerB", "aal1", (q) => fails(q(insert(T, ORG.A))))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", async (q) => (await q(update(T, U.ownerA))).length,
        `insert into public.thread_reads (thread_id, user_id, org_id) values ('${T}', '${U.ownerA}', '${ORG.A}')`)).toBe(0);
    });

    it("a client never receives the internal note, even asked for by id", async () => {
      const notes = (user: User, aal: Aal) => as(user, aal, async (q) =>
        (await q(`select count(*)::int as n from public.messages where id = '${NOTE}' or is_internal_note`))[0].n);
      expect(await notes("ownerA", "aal1")).toBe(0);
      expect(await notes("memberA", "aal1")).toBe(0);
      expect(await notes("ownerB", "aal1")).toBe(0);
      expect(await notes("manager2", "aal2")).toBe(0);
      expect(await notes("admin", "aal1")).toBe(0);
      expect(await notes("manager1", "aal2")).toBe(1);
      // Owner A still gets the two client-visible messages, which feed the
      // thread list's preview and unread dot.
      expect(await as("ownerA", "aal1", async (q) => (await q(
        `select body from public.messages where thread_id = '${T}' and not is_internal_note order by created_at desc limit 1`))[0]))
        .toEqual({ body: "Next week." });
    });

    it("a reply from the screen is a client message, posted as yourself", async () => {
      const row = await as("memberA", "aal1", async (q) => (await q(
        `insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T}', 'Thanks') returning kind, author_id, is_internal_note`))[0]);
      expect(row).toEqual({ kind: "client", author_id: U.memberA, is_internal_note: false });
      expect(await as("anon", "aal1", (q) => fails(q(
        `insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T}', 'x')`)))).toMatch(/permission denied/);
    });
  });

  describe("view as client (read-only)", () => {
    let headers: Record<string, string>;
    beforeAll(async () => {
      const session = await as("super1", "aal2", async (q) => {
        const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking the approvals screen"]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return sid;
      });
      headers = { "x-view-as": session };
    });

    it("sees client A's item, but cannot decide, mark read or reply", async () => {
      const result = await as("super1", "aal2", async (q) => {
        const items = (await q("select id from public.approval_items")).map((r) => r.id);
        const notes = (await q("select count(*)::int as n from public.messages where is_internal_note"))[0].n;
        return { items, notes };
      }, undefined, headers);
      expect(result).toEqual({ items: [ITEM], notes: 0 });
      expect(await as("super1", "aal2", (q) => fails(q(decide())), undefined, headers)).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(insert(T, ORG.A))), undefined, headers)).toMatch(/row-level security/);
      expect(await as("super1", "aal2", (q) => fails(q(
        `insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T}', 'x')`)), undefined, headers))
        .toMatch(/row-level security/);
    });
  });
});
