// Database tests for the team inbox (/team/messages, migration
// 20261208001900_team_inbox.sql):
//   * public.team_inbox(): which conversations each sample role gets, the
//     "needs reply" flag (the client wrote last; an internal note does not
//     count as an answer), and "unread" (someone else wrote after my last visit);
//   * public.start_thread(): who may open a conversation with a company, the
//     first message is posted as that person, and a refusal keeps nothing;
//   * the team's reply and internal note (the same insert the thread page's
//     server action sends), and that the client never gets the note.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_team_inbox");
const as = h.as;
type Aal = "aal1" | "aal2";

const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T_A = id(1);  // client A: the client wrote, then a team note (newest)
const T_A2 = id(2); // client A: the team answered last
const T_B = id(3);  // client B: the client wrote
const T_L = id(4);  // the lead company: the lead wrote

const seed = `
  insert into public.threads (id, org_id, subject, created_by, created_at) values
    ('${T_A}', '${ORG.A}', 'Starter build', '${U.ownerA}', now() - interval '1 day'),
    ('${T_A2}', '${ORG.A}', 'Billing', '${U.ownerA}', now() - interval '1 day'),
    ('${T_B}', '${ORG.B}', 'Logo', '${U.ownerB}', now() - interval '1 day'),
    ('${T_L}', '${ORG.L}', 'Strategy Session', '${U.lead}', now() - interval '1 day');
  insert into public.messages (org_id, thread_id, author_id, kind, body, is_internal_note, created_at) values
    ('${ORG.A}', '${T_A}', '${U.ownerA}', 'client', 'When does it go live?', false, now() - interval '3 hours'),
    ('${ORG.A}', '${T_A}', '${U.manager1}', 'staff', 'Team only: check the calendar', true, now() - interval '1 hour'),
    ('${ORG.A}', '${T_A2}', '${U.memberA}', 'client', 'Is the invoice ready?', false, now() - interval '5 hours'),
    ('${ORG.A}', '${T_A2}', '${U.manager1}', 'staff', 'Yes, sent this morning.', false, now() - interval '4 hours'),
    ('${ORG.B}', '${T_B}', '${U.ownerB}', 'client', 'Hello', false, now() - interval '2 hours'),
    ('${ORG.L}', '${T_L}', '${U.lead}', 'client', 'Can we book?', false, now() - interval '2 hours');
`;

// What src/lib/team-inbox/queries.ts reads, ordered for easy comparison.
const inbox = (q: Query) =>
  q(`select thread_id, org_name, last_body, needs_reply, unread
       from public.team_inbox() order by subject`);
const threadIds = async (q: Query) => (await inbox(q)).map((r) => r.thread_id).sort();

// What the "new conversation" form's server action sends.
const start = (org: string, subject = "Kickoff call", body = "Does Tuesday at 10 work?") =>
  `select public.start_thread('${org}', '${subject}', '${body}') as id`;

// A superadmin's live view-as session for client A (committed, so it is
// still there in the next transaction), as in files-screens.test.ts.
async function viewAsA(): Promise<Record<string, string>> {
  const session = await as("super1", "aal2", async (q) => {
    const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking the team inbox"]))[0].id as string;
    await q("reset role");
    await q("commit");
    await q("begin");
    return sid;
  });
  return { "x-view-as": session };
}

describe.skipIf(!ADMIN_URL)("team inbox", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("the list (public.team_inbox)", () => {
    it("each sample role gets exactly the conversations of the companies they work on", async () => {
      const cases: [User, Aal, string[]][] = [
        ["manager1", "aal2", [T_A, T_A2]],            // assigned to A only
        ["manager1", "aal1", []],                     // no two-factor yet: nothing
        ["manager2", "aal2", []],                     // assigned to nobody
        ["admin", "aal2", [T_A, T_A2, T_B, T_L]],
        ["admin", "aal1", []],
        ["super1", "aal2", [T_A, T_A2, T_B, T_L]],
        ["super1", "aal1", []],
        // Clients and leads have their own screens: the team list is empty for them.
        ["ownerA", "aal1", []],
        ["memberA", "aal1", []],
        ["ownerB", "aal1", []],
        ["lead", "aal1", []],
      ];
      for (const [user, aal, expected] of cases) {
        expect(await as(user, aal, threadIds), `${user} ${aal}`).toEqual([...expected].sort());
      }
      // A signed-out visitor cannot even call it.
      expect(await as("anon", "aal1", (q) => fails(inbox(q)))).toMatch(/permission denied/);
    });

    it("view as client A: the superadmin is seen as the client, so the team list is empty", async () => {
      // (Team pages do not open while viewing as a client anyway.)
      const headers = await viewAsA();
      expect(await as("super1", "aal2", threadIds, undefined, headers)).toEqual([]);
    });

    it("needs reply: the client wrote last; an internal note is skipped for the preview and the flag", async () => {
      const rows = await as("manager1", "aal2", inbox);
      expect(rows).toEqual([
        // Manager One answered here last, so nothing is new for them.
        { thread_id: T_A2, org_name: "Client A", last_body: "Yes, sent this morning.", needs_reply: false, unread: false },
        // Manager One's note came after the client's message: read, but still needs a reply.
        { thread_id: T_A, org_name: "Client A", last_body: "When does it go live?", needs_reply: true, unread: false },
      ]);
      // The admin has opened neither: both are new for them.
      expect((await as("admin", "aal2", inbox)).filter((r) => r.org_name === "Client A").map((r) => r.unread))
        .toEqual([true, true]);
    });

    it("unread: cleared by opening the thread, back when someone else writes, never by my own message", async () => {
      const unreadOf = async (q: Query, thread: string) =>
        (await q(`select unread from public.team_inbox() where thread_id = '${thread}'`))[0].unread;
      const result = await as("manager1", "aal2", async (q) => {
        // The client writes again: new for Manager One.
        await q("reset role");
        await q(`insert into public.messages (org_id, thread_id, author_id, kind, body, created_at)
                 values ('${ORG.A}', '${T_A}', '${U.ownerA}', 'client', 'Any news?', now() - interval '1 minute')`);
        await q("set local role authenticated");
        const afterClient = await unreadOf(q, T_A);
        // Opening the thread (what the thread page's mark-read sends).
        await q(`insert into public.thread_reads (thread_id, org_id, last_read_at) values ('${T_A}', '${ORG.A}', now())`);
        const afterOpen = await unreadOf(q, T_A);
        // My own reply does not make it unread for me.
        await q(`insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${T_A}', 'Next Tuesday.')`);
        const afterMine = await unreadOf(q, T_A);
        // A colleague's internal note does (the colleague is written by the setup role below).
        await q("reset role");
        await q(`insert into public.messages (org_id, thread_id, author_id, kind, body, is_internal_note, created_at)
                 values ('${ORG.A}', '${T_A}', '${U.admin}', 'staff', 'Note from admin', true, now() + interval '2 minutes')`);
        await q("set local role authenticated");
        const afterColleague = await unreadOf(q, T_A);
        return { afterClient, afterOpen, afterMine, afterColleague };
      });
      expect(result).toEqual({ afterClient: true, afterOpen: false, afterMine: false, afterColleague: true });
      // Each person has their own marks: the admin still sees it as unread.
      expect(await as("admin", "aal2", (q) => q(`select unread from public.team_inbox() where thread_id = '${T_A}'`)))
        .toEqual([{ unread: true }]);
    });
  });

  describe("starting a conversation (public.start_thread)", () => {
    it("who may start one with client A, for every sample role", async () => {
      const cases: [User, Aal, boolean][] = [
        ["manager1", "aal2", true],
        ["manager1", "aal1", false], // two-factor first
        ["manager2", "aal2", false], // not assigned to A
        ["admin", "aal2", true],
        ["admin", "aal1", false],
        ["super1", "aal2", true],
        ["super1", "aal1", false],
        ["ownerA", "aal1", true],    // clients may open a conversation too (messages.use)
        ["memberA", "aal1", true],
        ["ownerB", "aal1", false],
        ["lead", "aal1", false],
      ];
      for (const [user, aal, allowed] of cases) {
        const error = await as(user, aal, (q) => fails(q(start(ORG.A))));
        expect(error === false, `${user} ${aal}`).toBe(allowed);
        if (!allowed) expect(error).toMatch(/row-level security/);
      }
      expect(await as("anon", "aal1", (q) => fails(q(start(ORG.A))))).toMatch(/permission denied/);
    });

    it("the thread and its first message are the person's own, as the team, and the client reads them", async () => {
      const result = await as("manager1", "aal2", async (q) => {
        const threadId = (await q(start(ORG.A)))[0].id as string;
        await q("reset role");
        const thread = (await q("select org_id, subject, status, created_by from public.threads where id = $1", [threadId]))[0];
        const messages = await q(
          "select author_id, kind, body, is_internal_note from public.messages where thread_id = $1", [threadId]);
        // The client's Owner sees the new conversation and the team's message.
        await q("set local role authenticated");
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.ownerA, aal: "aal1", role: "authenticated" })]);
        const seenByClient = await q("select kind, body from public.messages where thread_id = $1", [threadId]);
        return { thread, messages, seenByClient };
      });
      expect(result.thread).toEqual({ org_id: ORG.A, subject: "Kickoff call", status: "open", created_by: U.manager1 });
      expect(result.messages).toEqual([
        { author_id: U.manager1, kind: "staff", body: "Does Tuesday at 10 work?", is_internal_note: false },
      ]);
      expect(result.seenByClient).toEqual([{ kind: "staff", body: "Does Tuesday at 10 work?" }]);
    });

    it("a refusal keeps nothing: no thread is left without its first message", async () => {
      const result = await as("manager1", "aal2", async (q) => {
        const tryStart = async (sql: string, params?: unknown[]) => {
          await q("savepoint try");
          const error = await fails(q(sql, params));
          await q("rollback to savepoint try");
          return error;
        };
        // The thread is accepted, then its empty message is refused: Postgres
        // undoes the whole call, thread included.
        const emptyBody = await tryStart(start(ORG.A, "Will fail", "   "));
        const emptySubject = await tryStart("select public.start_thread($1, '', 'Hello')", [ORG.A]);
        const left = (await q("select count(*)::int as n from public.threads where subject = 'Will fail'"))[0].n;
        return { emptyBody, emptySubject, left };
      });
      expect(result.emptyBody).toMatch(/check constraint/);
      expect(result.emptySubject).toMatch(/check constraint/);
      expect(result.left).toBe(0);
    });

    it("view as client: read-only, so starting a conversation is refused", async () => {
      const headers = await viewAsA();
      expect(await as("super1", "aal2", (q) => fails(q(start(ORG.A))), undefined, headers)).toMatch(/row-level security/);
    });
  });

  describe("replying and internal notes (the thread page's insert)", () => {
    const send = (note: boolean, org = ORG.A, thread = T_A) =>
      `insert into public.messages (org_id, thread_id, body, is_internal_note)
       values ('${org}', '${thread}', '${note ? "Internal: call them" : "Reply to the client"}', ${note}) returning kind`;

    it("who may reply and who may add a note in client A's thread", async () => {
      const cases: [User, Aal, boolean, boolean][] = [
        // user, aal, may reply, may add a note
        ["manager1", "aal2", true, true],
        ["manager1", "aal1", false, false],
        ["manager2", "aal2", false, false],
        ["admin", "aal2", true, true],
        ["admin", "aal1", false, false],
        ["super1", "aal2", true, true],
        ["super1", "aal1", false, false],
        ["ownerA", "aal1", true, false], // clients reply, never write notes
        ["memberA", "aal1", true, false],
        ["ownerB", "aal1", false, false],
        ["lead", "aal1", false, false],
      ];
      for (const [user, aal, reply, note] of cases) {
        expect(await as(user, aal, (q) => fails(q(send(false)))) === false, `${user} ${aal} reply`).toBe(reply);
        expect(await as(user, aal, (q) => fails(q(send(true)))) === false, `${user} ${aal} note`).toBe(note);
      }
    });

    it("the team's reply is shown to the client; the note never is, not even asked for by id", async () => {
      const seen = await as("manager1", "aal2", async (q) => {
        await q(send(false));
        const noteId = (await q(`insert into public.messages (org_id, thread_id, body, is_internal_note)
                                 values ('${ORG.A}', '${T_A}', 'Secret plan', true) returning id`))[0].id;
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.ownerA, aal: "aal1", role: "authenticated" })]);
        const bodies = (await q(`select body from public.messages where thread_id = '${T_A}' order by created_at`)).map((r) => r.body);
        const byId = await q("select id from public.messages where id = $1", [noteId]);
        return { bodies, byId };
      });
      expect(seen.bodies).toContain("Reply to the client");
      expect(seen.bodies).not.toContain("Secret plan");
      expect(seen.bodies).not.toContain("Team only: check the calendar");
      expect(seen.byId).toEqual([]);
    });

    it("view as client: replies and notes are refused", async () => {
      const headers = await viewAsA();
      expect(await as("super1", "aal2", (q) => fails(q(send(false))), undefined, headers)).toMatch(/row-level security/);
      expect(await as("super1", "aal2", (q) => fails(q(send(true))), undefined, headers)).toMatch(/row-level security/);
    });
  });
});
