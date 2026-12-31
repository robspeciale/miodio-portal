// Database tests for migration 20261213102000_ai_results.sql (AI results by
// model, split tests and practice runs):
//   * ai_experiments: the team reads after two-factor; only llm.manage
//     (superadmins) starts and ends a test; one running test per job; the
//     outcome must fit the job; ending with a winner makes it the job's
//     model, ending with none changes nothing; never while viewing as;
//   * ai_practice_sets: the team reads; only llm.manage writes; each message
//     is checked; the messages are hidden in the audit log;
//   * the new ai_conversations columns stay readable by llm.manage and
//     ops.view only;
//   * the outcome hooks: the site chat (finished, session booked, session
//     paid, never lowered), the assistant (answered unless handed off), the
//     new-work interview (sent), quote drafts (sent as written, sent after
//     edits, discarded); practice conversations are never touched;
//   * public.ai_results: the numbers, with practice marked, for llm.manage
//     and ops.view only.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_ai_results");
const as = h.as;

const id = (n: number) => `f2000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SESSION = id(1);      // a site chat of the lead company
const CHAT = id(2);         // its Intake Chat conversation
const PRACTICE = id(3);     // a practice Intake Chat conversation (no chat)
const THREAD = id(4);       // a client A thread the assistant answered
const ASSIST = id(5);       // the assistant's conversation on it
const REQUEST = id(6);      // client A's new-work request, still being answered
const INTERVIEW = id(7);    // its interview conversation
const SENT_REQ = id(8);     // client A's request already sent (for a quote draft)
const QCONV = id(9);        // the quote draft's conversation
const VIEW_AS = id(20);
let viewAs: Record<string, string> = {};

const model = (api: string) => `(select id from public.llm_models where api_model_id = '${api}')`;
const count = async (p: Promise<unknown[]>) => (await p).length;
const outcome = async (q: Query, conv: string) =>
  (await q(`select outcome from public.ai_conversations where id = '${conv}'`))[0].outcome;

const startTest = (job = "intake_chat", goal = "session_booked") => `
  insert into public.ai_experiments (job, model_a_id, model_b_id, share_b_percent, outcome)
  values ('${job}', ${model("gemini-4-neon")}, ${model("claude-opus-5-5")}, 50, '${goal}') returning id`;

describe.skipIf(!ADMIN_URL)("AI results, split tests and practice runs", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into public.intake_sessions (id, org_id, created_at) values ('${SESSION}', '${ORG.L}', now() - interval '1 day');
      insert into public.threads (id, org_id, subject) values ('${THREAD}', '${ORG.A}', 'Question');
      insert into public.new_work_requests (id, org_id, requested_by, status, scope) values
        ('${REQUEST}', '${ORG.A}', '${U.ownerA}', 'interviewing', '{}'),
        ('${SENT_REQ}', '${ORG.A}', '${U.ownerA}', 'submitted', '{"task": "Setup"}');
      insert into public.ai_conversations (id, job, model_id, org_id, intake_session_id, thread_id, new_work_request_id, is_practice) values
        ('${CHAT}', 'intake_chat', ${model("gemini-4-neon")}, '${ORG.L}', '${SESSION}', null, null, false),
        ('${PRACTICE}', 'intake_chat', ${model("claude-opus-5-5")}, null, null, null, null, true),
        ('${ASSIST}', 'assistant', ${model("gpt-6.2-sol")}, '${ORG.A}', null, '${THREAD}', null, false),
        ('${INTERVIEW}', 'new_work_interview', ${model("gpt-6.2-sol")}, '${ORG.A}', null, null, '${REQUEST}', false),
        ('${QCONV}', 'quote_draft', ${model("claude-opus-5-5")}, '${ORG.A}', null, null, null, false);
      update public.new_work_requests set ai_conversation_id = '${INTERVIEW}' where id = '${REQUEST}';
      insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason)
        values ('${VIEW_AS}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking the AI pages');
    `);
    viewAs = { "x-view-as": VIEW_AS };
  }, 120_000);
  afterAll(() => h.teardown());

  describe("split tests (ai_experiments)", () => {
    it("only a superadmin after two-factor starts one; never while viewing as a client", async () => {
      expect((await as("super1", "aal2", (q) => q(startTest()))).length).toBe(1);
      expect(await as("admin", "aal2", (q) => fails(q(startTest())))).toMatch(/row-level security/);
      expect(await as("manager1", "aal2", (q) => fails(q(startTest())))).toMatch(/row-level security/);
      expect(await as("super1", "aal1", (q) => fails(q(startTest())))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(q(startTest())))).toMatch(/row-level security/);
      expect(await as("super1", "aal2", (q) => fails(q(startTest())), undefined, viewAs)).toMatch(/row-level security/);
      expect(await as("anon", "aal1", (q) => fails(q(startTest())))).toMatch(/permission denied/);
    });

    it("the team reads them after two-factor; clients do not", async () => {
      const setup = `${startTest()};`;
      const read = "select id from public.ai_experiments";
      expect(await as("manager2", "aal2", (q) => count(q(read)), setup)).toBe(1);
      expect(await as("manager2", "aal1", (q) => count(q(read)), setup)).toBe(0);
      expect(await as("ownerA", "aal1", (q) => count(q(read)), setup)).toBe(0);
    });

    it("one running test per job; the two models differ; the outcome fits the job", async () => {
      expect(await as("super1", "aal2", async (q) => { await q(startTest()); return fails(q(startTest())); }))
        .toMatch(/ai_experiments_one_running/);
      expect(await as("super1", "aal2", (q) => fails(q(`insert into public.ai_experiments (job, model_a_id, model_b_id, outcome)
        values ('assistant', ${model("gpt-6.2-sol")}, ${model("gpt-6.2-sol")}, 'answered')`)))).toMatch(/check constraint/);
      expect(await as("super1", "aal2", (q) => fails(q(startTest("assistant", "session_booked"))))).toMatch(/check constraint/);
      expect(await as("super1", "aal2", (q) => fails(q(startTest("background", "sent"))))).toMatch(/check constraint/);
      // A person cannot start one already ended or pick a winner at the start.
      expect(await as("super1", "aal2", (q) => fails(q(`insert into public.ai_experiments (job, model_a_id, model_b_id, outcome, status)
        values ('assistant', ${model("gpt-6.2-sol")}, ${model("gpt-6-luna")}, 'answered', 'ended')`)))).toMatch(/permission denied/);
    });

    it("ending with a winner makes it the job's model, once; with no winner nothing changes", async () => {
      const out = await as("super1", "aal2", async (q) => {
        const [{ id: test }] = await q(startTest());
        await q(`select public.ai_experiment_end('${test}', ${model("claude-opus-5-5")})`);
        const [e] = await q(`select status, ended_by, winner_model_id = ${model("claude-opus-5-5")} as won from public.ai_experiments where id = '${test}'`);
        const [a] = await q(`select model_id = ${model("claude-opus-5-5")} as opus from public.llm_assignments where job = 'intake_chat'`);
        const audit = await q(`select action from public.audit_log where target_table in ('ai_experiments', 'llm_assignments') order by id`);
        // (Last: a refused statement ends the transaction.)
        const again = await fails(q(`select public.ai_experiment_end('${test}', null)`));
        return { e, a, again, audit: audit.map((r) => r.action) };
      });
      expect(out.e).toEqual({ status: "ended", ended_by: U.super1, won: true });
      expect(out.a).toEqual({ opus: true });
      expect(out.again).toMatch(/No running split test/);
      // (The first line is from the migration that gave the chat Gemini Helium.)
      expect(out.audit).toEqual(["llm_assignments.update", "ai_experiments.insert", "ai_experiments.update", "llm_assignments.update"]);

      const kept = await as("super1", "aal2", async (q) => {
        const [{ id: test }] = await q(startTest());
        await q(`select public.ai_experiment_end('${test}', null)`);
        return q(`select model_id = ${model("gemini-helium")} as helium from public.llm_assignments where job = 'intake_chat'`);
      });
      expect(kept).toEqual([{ helium: true }]);
    });

    it("a winner must be one of the two models; an admin or a viewing-as session cannot end a test", async () => {
      const setup = `${startTest()};`;
      const end = (winner: string) => `select public.ai_experiment_end((select id from public.ai_experiments), ${winner})`;
      expect(await as("super1", "aal2", (q) => fails(q(end(model("gpt-6-luna")))), setup)).toMatch(/check constraint/);
      expect(await as("admin", "aal2", (q) => fails(q(end("null"))), setup)).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(end("null"))), setup, viewAs)).toMatch(/Not allowed/);
      expect(await as("ownerA", "aal1", (q) => fails(q(end("null"))), setup)).toMatch(/Not allowed/);
    });
  });

  describe("practice sets (ai_practice_sets)", () => {
    const add = (messages = `'["Hi, I run a bakery", "What would you build?"]'`) =>
      `insert into public.ai_practice_sets (name, job, messages) values ('Bakery owner', 'intake_chat', ${messages}) returning id`;

    it("only a superadmin after two-factor writes them; the team reads them", async () => {
      expect(await as("super1", "aal2", (q) => count(q(add())))).toBe(1);
      expect(await as("admin", "aal2", (q) => fails(q(add())))).toMatch(/row-level security/);
      expect(await as("super1", "aal1", (q) => fails(q(add())))).toMatch(/row-level security/);
      expect(await as("super1", "aal2", (q) => fails(q(add())), undefined, viewAs)).toMatch(/row-level security/);
      const setup = `${add()};`;
      expect(await as("manager2", "aal2", (q) => count(q("select 1 from public.ai_practice_sets")), setup)).toBe(1);
      expect(await as("ownerA", "aal1", (q) => count(q("select 1 from public.ai_practice_sets")), setup)).toBe(0);
      expect(await as("admin", "aal2", (q) => count(q("delete from public.ai_practice_sets returning id")), setup)).toBe(0);
      expect(await as("super1", "aal2", (q) => count(q("delete from public.ai_practice_sets returning id")), setup)).toBe(1);
    });

    it("each message is 1 to 2,000 characters of text, and 1 to 10 of them", async () => {
      expect(await as("super1", "aal2", (q) => fails(q(add(`'["ok", 5]'`))))).toMatch(/1 to 2000 characters/);
      expect(await as("super1", "aal2", (q) => fails(q(add(`'["  "]'`))))).toMatch(/1 to 2000 characters/);
      expect(await as("super1", "aal2", (q) => fails(q(add(`'[]'`))))).toMatch(/check constraint/);
    });

    it("the messages are hidden in the audit log", async () => {
      const [e] = await as("super1", "aal2", async (q) => {
        await q(add());
        await q("reset role");
        return q("select details::text as d from public.audit_log where action = 'ai_practice_sets.insert'");
      });
      expect(e.d).not.toContain("bakery");
      expect(e.d).toContain("[redacted]");
    });
  });

  describe("conversations and results: who reads", () => {
    it("llm.manage and ops.view read conversations and results; managers and clients do not", async () => {
      const results = "select * from public.ai_results('-infinity', 'infinity')";
      expect(await as("super1", "aal2", (q) => count(q(results)))).toBeGreaterThan(0);
      expect(await as("admin", "aal2", (q) => count(q(results)))).toBeGreaterThan(0);    // ops.view
      expect(await as("manager1", "aal2", (q) => count(q(results)))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => count(q(results)))).toBe(0);
      expect(await as("manager1", "aal2", (q) => count(q("select experiment_id, arm from public.ai_conversations")))).toBe(0);
      expect(await as("anon", "aal1", (q) => fails(q(results)))).toMatch(/permission denied/);
    });

    it("the server writes the split test and side on a new conversation; nobody else does", async () => {
      // The test is arranged as the owner (setup); only a superadmin starts one.
      expect(await as("server", "aal1", (q) => fails(q(startTest())))).toMatch(/permission denied/);
      const ok = await as("server", "aal1", (q) => q(`insert into public.ai_conversations (job, model_id, experiment_id, arm)
          values ('intake_chat', ${model("claude-opus-5-5")}, (select id from public.ai_experiments), 'b') returning arm`),
        `${startTest()};`);
      expect(ok).toEqual([{ arm: "b" }]);
      expect(await as("super1", "aal2", (q) => fails(q(`update public.ai_conversations set arm = 'a'`)))).toMatch(/permission denied/);
    });

    it("results group by job, model, practice and outcome, with cost and average first reply", async () => {
      const rows = await as("super1", "aal2", (q) => q(`
        select job, is_practice, outcome, conversations::int n, cost_micro_usd::int cost, timed::int timed, first_reply_ms
          from public.ai_results('-infinity', 'infinity') where job = 'intake_chat' order by is_practice`), `
        insert into public.ai_usage (job, conversation_id, model_id, input_tokens, cached_input_tokens, output_tokens,
          first_reply_ms, is_backup, input_micro_usd, output_micro_usd, cached_micro_usd, cost_micro_usd)
        select 'intake_chat', c.id, c.model_id, 1000, 0, 0, ms, backup, 1000000, 0, 0, 1000
          from public.ai_conversations c,
               (values (400, false), (600, false), (9000, true)) as v(ms, backup)
         where c.id in ('${CHAT}', '${PRACTICE}');`);
      expect(rows).toEqual([
        // The backup's slow reply is left out of the speed average.
        { job: "intake_chat", is_practice: false, outcome: null, n: 1, cost: 3000, timed: 1, first_reply_ms: 500 },
        { job: "intake_chat", is_practice: true, outcome: null, n: 1, cost: 3000, timed: 1, first_reply_ms: 500 },
      ]);
    });
  });

  describe("outcome hooks", () => {
    it("the site chat: finished, then booked, then paid; never lowered; practice untouched", async () => {
      const out = await as("server", "aal1", async (q) => {
        await q("reset role");   // the capture functions run as the owner; so do these steps
        const steps: unknown[] = [];
        await q(`update public.intake_sessions set status = 'finished' where id = '${SESSION}'`);
        steps.push(await outcome(q, CHAT));
        await q(`insert into public.bookings (id, org_id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email)
                 values ('${id(30)}', '${ORG.L}', 'clarity_remote', 'cal-r1', now() + interval '2 days', now() + interval '3 days', 'Lee', 'lee@example.test')`);
        steps.push(await outcome(q, CHAT));
        await q(`update public.bookings set status = 'confirmed' where id = '${id(30)}'`);
        steps.push(await outcome(q, CHAT));
        // A later "left early" or a cancelled booking does not lower it.
        await q(`update public.intake_sessions set status = 'left_early' where id = '${SESSION}'`);
        await q(`update public.bookings set status = 'cancelled' where id = '${id(30)}'`);
        steps.push(await outcome(q, CHAT));
        steps.push(await outcome(q, PRACTICE));
        return steps;
      });
      expect(out).toEqual(["finished", "session_booked", "session_paid", "session_paid", null]);
    });

    it("a booking that learns its company later still credits the company's earlier chat", async () => {
      const out = await as("server", "aal1", async (q) => {
        await q("reset role");
        await q(`insert into public.bookings (id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email)
                 values ('${id(31)}', 'clarity_remote', 'cal-r2', now() + interval '2 days', now() + interval '3 days', 'Lee', 'lee@example.test')`);
        const before = await outcome(q, CHAT);
        await q(`update public.bookings set org_id = '${ORG.L}' where id = '${id(31)}'`);
        return [before, await outcome(q, CHAT)];
      });
      expect(out).toEqual([null, "session_booked"]);
    });

    it("the assistant: a closed thread is answered, unless it was handed off", async () => {
      const close = `update public.threads set status = 'closed' where id = '${THREAD}'`;
      expect(await as("manager1", "aal2", async (q) => { await q(close); await q("reset role"); return outcome(q, ASSIST); }))
        .toBe("answered");
      expect(await as("manager1", "aal2", async (q) => { await q(close); await q("reset role"); return outcome(q, ASSIST); },
        `update public.ai_conversations set outcome = 'handed_off' where id = '${ASSIST}';`)).toBe("handed_off");
    });

    it("the new-work interview is sent when the client sends the request", async () => {
      expect(await as("server", "aal1", async (q) => {
        await q(`select public.new_work_submit('${REQUEST}', '${U.ownerA}', '{"task": "Copy orders"}')`);
        await q("reset role");
        return outcome(q, INTERVIEW);
      })).toBe("sent");
    });

    describe("quote drafts", () => {
      // The AI's draft (one listed line, so it can be approved without pricing).
      const draft = `select public.new_work_quote_draft('${SENT_REQ}', '${U.super1}', '${JSON.stringify({
        source: "ai", title: "Command Center", scope: "Set up the agents.", items: [{ offer: "mcc_starter", description: "Setup" }],
      })}'::jsonb, '${QCONV}');`;
      const quote = "(select quote_id from public.ai_conversations where id = '" + QCONV + "')";
      const send = async (q: Query, edit?: string) => {
        if (edit) await q(edit);
        await q(`update public.quotes set status = 'approved' where id = ${quote}`);
        await q(`update public.quotes set status = 'sent' where id = ${quote}`);
        await q("reset role");
        return outcome(q, QCONV);
      };

      it("remembers the draft's fingerprint when it is saved", async () => {
        const [row] = await as("server", "aal1", (q) => q(`select draft_fingerprint ~ '^[0-9a-f]{32}$' as ok from public.ai_conversations where id = '${QCONV}'`), draft);
        expect(row).toEqual({ ok: true });
      });

      it("sent as written: sent", async () => {
        expect(await as("super1", "aal2", (q) => send(q), draft)).toBe("sent");
      });

      it("sent after a change to the title, scope or a line: sent after edits", async () => {
        expect(await as("super1", "aal2", (q) => send(q, `update public.quotes set scope = 'Set up three agents.' where id = ${quote}`), draft))
          .toBe("sent_after_edits");
        expect(await as("super1", "aal2", (q) => send(q, `update public.quote_items set quantity = 2 where quote_id = ${quote}`), draft))
          .toBe("sent_after_edits");
      });

      it("withdrawn before sending: discarded", async () => {
        expect(await as("super1", "aal2", async (q) => {
          await q(`update public.quotes set status = 'void' where id = ${quote}`);
          await q("reset role");
          return outcome(q, QCONV);
        }, draft)).toBe("discarded");
      });
    });
  });
});
