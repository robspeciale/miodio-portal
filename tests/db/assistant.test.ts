// Database tests for the AI Assistant (migration 20261212104000_ai_assistant.sql):
//   * public.ai_handoffs: who reads them (team members who may use messages
//     for that company, after two-factor; never clients), only the server
//     adds them, a team member claims one for themselves, once;
//   * a team reply the client can see switches the assistant off in that
//     thread (an internal note or a client's message does not), and the
//     team can switch it back on;
//   * messages.ai_sources: only the server writes it, only on assistant rows;
//   * the audit log hides the handoff summary;
//   * the assistant's instructions are seeded in ai_prompts.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_assistant_rules");
const as = h.as;

const id = (n: number) => `ad000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T_A = id(1);   // a thread of client A
const T_B = id(2);   // a thread of client B
const H_A = id(3);   // a handoff in client A's thread
const H_B = id(4);   // a handoff in client B's thread

const seed = `
  insert into public.threads (id, org_id, subject, created_by) values
    ('${T_A}', '${ORG.A}', 'Launch', '${U.ownerA}'),
    ('${T_B}', '${ORG.B}', 'Logo', '${U.ownerB}');
  insert into public.ai_handoffs (id, org_id, thread_id, reason, summary) values
    ('${H_A}', '${ORG.A}', '${T_A}', 'price', 'Client A asks about a price'),
    ('${H_B}', '${ORG.B}', '${T_B}', 'asked_for_person', 'Client B wants a call');
`;

const handoffIds = async (q: Query) => (await q("select id from public.ai_handoffs order by id")).map((r) => r.id);
const switchOf = async (q: Query, thread = T_A) =>
  (await q(`select assistant_on, assistant_paused_at is not null as paused from public.threads where id = '${thread}'`))[0];

describe.skipIf(!ADMIN_URL)("AI assistant", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("ai_handoffs: who reads", () => {
    it("the team members who reach the company read its handoffs, after two-factor only", async () => {
      expect(await as("manager1", "aal2", handoffIds)).toEqual([H_A]);
      expect(await as("manager2", "aal2", handoffIds)).toEqual([]);
      expect(await as("admin", "aal2", handoffIds)).toEqual([H_A, H_B]);
      expect(await as("super1", "aal2", handoffIds)).toEqual([H_A, H_B]);
      expect(await as("manager1", "aal1", handoffIds)).toEqual([]);
      expect(await as("admin", "aal1", handoffIds)).toEqual([]);
    });

    it("clients and leads never see handoffs, not even their own company's", async () => {
      for (const u of ["ownerA", "memberA", "ownerB", "lead"] as const) {
        expect(await as(u, "aal1", handoffIds)).toEqual([]);
      }
      expect(await fails(as("anon", "aal1", handoffIds))).toMatch(/permission denied/);
    });
  });

  describe("ai_handoffs: who writes", () => {
    const add = (org = ORG.A, thread = T_A) =>
      `insert into public.ai_handoffs (org_id, thread_id, reason, summary) values ('${org}', '${thread}', 'unsure', 'x')`;

    it("only the server adds a handoff", async () => {
      expect(await fails(as("super1", "aal2", (q) => q(add())))).toMatch(/permission denied/);
      expect(await fails(as("manager1", "aal2", (q) => q(add())))).toMatch(/permission denied/);
      expect(await fails(as("ownerA", "aal1", (q) => q(add())))).toMatch(/permission denied/);
      expect(await as("server", "aal1", async (q) => (await q(`${add()} returning id`)).length)).toBe(1);
    });

    it("a handoff must name a known reason and belong to its thread's company", async () => {
      expect(await fails(as("server", "aal1", (q) => q(add().replace("'unsure'", "'gossip'"))))).toMatch(/check/);
      expect(await fails(as("server", "aal1", (q) => q(add(ORG.B, T_A))))).toMatch(/foreign key/);
    });

    it("a team member claims an open handoff for themselves; the time is filled in", async () => {
      const row = await as("manager1", "aal2", async (q) => {
        await q(`update public.ai_handoffs set claimed_by = '${U.manager1}' where id = '${H_A}'`);
        return (await q(`select claimed_by, claimed_at is not null as stamped from public.ai_handoffs where id = '${H_A}'`))[0];
      });
      expect(row).toEqual({ claimed_by: U.manager1, stamped: true });
    });

    it("nobody claims for someone else, claims twice, or edits the summary", async () => {
      expect(await fails(as("manager1", "aal2", (q) =>
        q(`update public.ai_handoffs set claimed_by = '${U.admin}' where id = '${H_A}'`)))).toMatch(/row-level security/);
      expect(await fails(as("admin", "aal2", (q) =>
        q(`update public.ai_handoffs set summary = 'changed' where id = '${H_A}'`)))).toMatch(/permission denied/);
      // Already claimed by manager 1: the admin's claim changes nothing.
      const changed = await as("admin", "aal2", async (q) =>
        (await q(`update public.ai_handoffs set claimed_by = '${U.admin}' where id = '${H_A}' returning id`)).length,
      `update public.ai_handoffs set claimed_by = '${U.manager1}' where id = '${H_A}'`);
      expect(changed).toBe(0);
    });

    it("clients, other managers and staff without two-factor cannot claim", async () => {
      const claim = (who: string) => `update public.ai_handoffs set claimed_by = '${who}' where id = '${H_A}' returning id`;
      expect(await as("ownerA", "aal1", async (q) => (await q(claim(U.ownerA))).length)).toBe(0);
      expect(await as("manager2", "aal2", async (q) => (await q(claim(U.manager2))).length)).toBe(0);
      expect(await as("manager1", "aal1", async (q) => (await q(claim(U.manager1))).length)).toBe(0);
    });

    it("the audit log records a handoff without its summary", async () => {
      const text = await as("server", "aal1", async (q) => {
        await q(`insert into public.ai_handoffs (org_id, thread_id, reason, summary)
                 values ('${ORG.A}', '${T_A}', 'complaint', 'My private phone is 555-0100')`);
        await q("reset role");
        return (await q(`select details::text as t from public.audit_log where action = 'ai_handoffs.insert' and at = now()`))[0].t as string;
      });
      expect(text).not.toContain("555-0100");
      expect(text).toContain("complaint");
    });
  });

  describe("a team reply pauses the assistant", () => {
    const post = (body: string, note = false) =>
      `insert into public.messages (org_id, thread_id, body, is_internal_note) values ('${ORG.A}', '${T_A}', '${body}', ${note})`;

    it("a reply the client sees switches it off and records when", async () => {
      expect(await as("manager1", "aal2", async (q) => {
        await q(post("We are on it"));
        return switchOf(q);
      })).toEqual({ assistant_on: false, paused: true });
    });

    it("an internal note leaves it on", async () => {
      expect(await as("manager1", "aal2", async (q) => {
        await q(post("Team only", true));
        return switchOf(q);
      })).toEqual({ assistant_on: true, paused: false });
    });

    it("the Owner's and a Member's messages leave it on", async () => {
      for (const u of ["ownerA", "memberA"] as const) {
        expect(await as(u, "aal1", async (q) => {
          await q(post("When is launch?"));
          const kind = (await q(`select kind from public.messages where thread_id = '${T_A}' order by created_at desc limit 1`))[0].kind;
          return { kind, ...(await switchOf(q)) };
        })).toEqual({ kind: "client", assistant_on: true, paused: false });
      }
    });

    it("only the team switches it back on, which clears the pause time", async () => {
      const off = `update public.threads set assistant_on = false where id = '${T_A}'`;
      expect(await as("manager1", "aal2", async (q) => {
        await q(`update public.threads set assistant_on = true where id = '${T_A}'`);
        return switchOf(q);
      }, off)).toEqual({ assistant_on: true, paused: false });
      // A client's update matches no row (only staff manage threads).
      expect(await as("ownerA", "aal1", async (q) => {
        await q(`update public.threads set assistant_on = true where id = '${T_A}'`);
        return switchOf(q);
      }, off)).toEqual({ assistant_on: false, paused: true });
    });

    it("nobody sets the pause time by hand", async () => {
      expect(await fails(as("manager1", "aal2", (q) =>
        q(`update public.threads set assistant_paused_at = now() where id = '${T_A}'`)))).toMatch(/permission denied/);
    });

    it("the server switches it off after a handoff", async () => {
      expect(await as("server", "aal1", async (q) => {
        await q(`update public.threads set assistant_on = false where id = '${T_A}'`);
        return switchOf(q);
      })).toEqual({ assistant_on: false, paused: true });
    });
  });

  describe("messages.ai_sources ('What I used')", () => {
    const sources = `'[{"kind": "projects", "count": 2}]'::jsonb`;

    it("the server posts an assistant reply with its list; clients read it", async () => {
      const read = await as("ownerA", "aal1", (q) =>
        q(`select kind, ai_sources from public.messages where thread_id = '${T_A}' and kind = 'assistant'`),
      `insert into public.messages (org_id, thread_id, kind, body, ai_sources)
         values ('${ORG.A}', '${T_A}', 'assistant', 'Due Friday.', ${sources})`);
      expect(read).toEqual([{ kind: "assistant", ai_sources: [{ kind: "projects", count: 2 }] }]);
      expect(await as("server", "aal1", async (q) =>
        (await q(`insert into public.messages (org_id, thread_id, kind, body, ai_sources)
                  values ('${ORG.A}', '${T_A}', 'assistant', 'Hi', ${sources}) returning id`)).length)).toBe(1);
    });

    it("people cannot write it, and only assistant rows carry it", async () => {
      expect(await fails(as("ownerA", "aal1", (q) =>
        q(`insert into public.messages (org_id, thread_id, body, ai_sources) values ('${ORG.A}', '${T_A}', 'x', ${sources})`))))
        .toMatch(/permission denied/);
      expect(await fails(as("server", "aal1", (q) =>
        q(`insert into public.messages (org_id, thread_id, kind, body, ai_sources) values ('${ORG.A}', '${T_A}', 'system', 'x', ${sources})`))))
        .toMatch(/check/);
      // Clients still cannot post as the assistant.
      expect(await fails(as("ownerA", "aal1", (q) =>
        q(`insert into public.messages (org_id, thread_id, kind, body) values ('${ORG.A}', '${T_A}', 'assistant', 'x')`))))
        .toMatch(/row-level security/);
    });
  });

  it("the assistant's instructions, version 1, are in ai_prompts", async () => {
    // Version 2 (the help center, migration 20261212108000) is tested in tests/db/help.test.ts.
    const rows = await as("super1", "aal2", (q) =>
      q("select version, body from public.ai_prompts where key = 'assistant.instructions' and version = 1"));
    expect(rows).toHaveLength(1);
    expect(rows[0].version).toBe(1);
    expect(rows[0].body).toContain("[[HANDOFF:");
    expect(rows[0].body).toContain("AI Fibers");
    expect(rows[0].body).not.toMatch(/GrokBot/i);
  });
});
