// Database tests for migration 20261212106000_new_work.sql (new-work
// requests and AI quote drafts):
//   * the two instructions are seeded in ai_prompts;
//   * who reads requests: the company's own people (never another company),
//     its assigned managers and admins after two-factor; nobody writes
//     directly;
//   * the server functions: start (newwork.request only), interview turns
//     and sending (the requester only, while still answering), the quote
//     draft (quotes.draft only; no price on a quoted line; linked back),
//     the "AI is paused" mark, and who hears about a new request;
//   * the client's words are hidden in the audit log.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_new_work_db");
const as = h.as;

const id = (n: number) => `f1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const R_A = id(1);      // Client A's request, started by Owner A, still being answered
const R_A_SENT = id(2); // Client A's request, already sent (by Member A)
const R_B = id(3);      // Client B's request, sent
const CONV = id(10);    // an interview conversation of Client A
const QCONV = id(11);   // a quote-draft conversation of Client A

const ids = (rows: Record<string, unknown>[]) => rows.map((r) => r.id).sort();

describe.skipIf(!ADMIN_URL)("new work requests", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into public.new_work_requests (id, org_id, requested_by, status, scope, submitted_at) values
        ('${R_A}', '${ORG.A}', '${U.ownerA}', 'interviewing', '{}', null),
        ('${R_A_SENT}', '${ORG.A}', '${U.memberA}', 'submitted', '{"title": "Invoices", "task": "Read invoices", "offer": "ai_fibers"}', now()),
        ('${R_B}', '${ORG.B}', '${U.ownerB}', 'submitted', '{"task": "Build a dashboard"}', now());
      insert into public.ai_conversations (id, job, model_id, org_id) values
        ('${CONV}', 'new_work_interview', (select id from public.llm_models limit 1), '${ORG.A}'),
        ('${QCONV}', 'quote_draft', (select id from public.llm_models limit 1), '${ORG.A}');
    `);
  });
  afterAll(() => h.teardown());

  it("both instructions are seeded at version 1, without the old product name", async () => {
    const rows = await as("super1", "aal2", (q) => q("select key, version, body from public.ai_prompts where key like 'new_work.%' order by key"));
    expect(rows.map((r) => `${r.key} v${r.version}`)).toEqual(["new_work.interview v1", "new_work.quote_draft v1"]);
    for (const r of rows) expect(String(r.body)).not.toMatch(/GrokBot/);
  });

  describe("who reads requests", () => {
    const all = "select id from public.new_work_requests";
    it("a client sees only their own company's requests", async () => {
      expect(ids(await as("ownerA", "aal1", (q) => q(all)))).toEqual([R_A, R_A_SENT].sort());
      expect(ids(await as("memberA", "aal1", (q) => q(all)))).toEqual([R_A, R_A_SENT].sort());
      expect(ids(await as("ownerB", "aal1", (q) => q(all)))).toEqual([R_B]);
      expect(await as("lead", "aal1", (q) => q(all))).toEqual([]);
    });
    it("staff per assignment, after two-factor only", async () => {
      expect(ids(await as("manager1", "aal2", (q) => q(all)))).toEqual([R_A, R_A_SENT].sort());
      expect(await as("manager1", "aal1", (q) => q(all))).toEqual([]);
      expect(await as("manager2", "aal2", (q) => q(all))).toEqual([]);
      expect(ids(await as("admin", "aal2", (q) => q(all)))).toEqual([R_A, R_A_SENT, R_B].sort());
      expect(await as("super1", "aal1", (q) => q(all))).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q(all)))).toMatch(/permission denied/);
    });
    it("nobody writes directly, not even an admin", async () => {
      for (const who of ["ownerA", "admin"] as const) {
        expect(await as(who, "aal2", (q) => fails(q(`insert into public.new_work_requests (org_id) values ('${ORG.A}')`)))).toMatch(/permission denied/);
        expect(await as(who, "aal2", (q) => fails(q(`update public.new_work_requests set status = 'quoted'`)))).toMatch(/permission denied/);
        expect(await as(who, "aal2", (q) => fails(q(`delete from public.new_work_requests`)))).toMatch(/permission denied/);
      }
    });
    it("the server functions are for the server's key only", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(`select public.new_work_start('${ORG.A}', '${U.ownerA}')`)))).toMatch(/permission denied/);
      expect(await as("admin", "aal2", (q) => fails(q(`select public.new_work_quote_draft('${R_A_SENT}', '${U.admin}', '{}')`)))).toMatch(/permission denied/);
    });
  });

  describe("the client side (server functions)", () => {
    it("Owners and Members start a request for their own company only", async () => {
      const start = (org: string, user: string) => `select public.new_work_start('${org}', '${user}') as id`;
      for (const user of [U.ownerA, U.memberA]) {
        const row = await as("server", "aal1", async (q) => {
          const [{ id: newId }] = await q(start(ORG.A, user));
          const [r] = await q(`select org_id, requested_by, status, mode from public.new_work_requests where id = '${newId}'`);
          return r;
        });
        expect(row).toEqual({ org_id: ORG.A, requested_by: user, status: "interviewing", mode: "ai" });
      }
      for (const [org, user] of [[ORG.A, U.ownerB], [ORG.L, U.lead], [ORG.A, U.manager1], [ORG.A, U.admin]]) {
        expect(await as("server", "aal1", (q) => fails(q(start(org, user))))).toMatch(/Not allowed/);
      }
    });

    it("a turn saves the transcript, scope, mode and links the conversation; only for the requester", async () => {
      const turn = (user: string, changes: string) => `select public.new_work_save_turn('${R_A}', '${user}', '${changes}'::jsonb)`;
      const saved = await as("server", "aal1", async (q) => {
        await q(turn(U.ownerA, JSON.stringify({
          entries: [{ role: "user", text: "We copy orders", at: "2026-12-12T10:00:00Z" }, { role: "assistant", text: "Which tools?" }],
          scope: { task: "Copy orders", offer: "ai_fibers", offer_reason: "Separate task" }, conversation: CONV,
        })));
        await q(turn(U.ownerA, '{"mode": "form"}'));
        const [r] = await q(`select transcript, scope, mode, ai_conversation_id from public.new_work_requests where id = '${R_A}'`);
        const [c] = await q(`select new_work_request_id from public.ai_conversations where id = '${CONV}'`);
        return { ...r, linked: c.new_work_request_id } as Record<string, unknown>;
      });
      expect(saved).toMatchObject({ mode: "form", ai_conversation_id: CONV, linked: R_A, scope: { task: "Copy orders", offer: "ai_fibers" } });
      expect((saved.transcript as unknown[]).length).toBe(2);

      expect(await as("server", "aal1", (q) => fails(q(turn(U.memberA, '{"mode": "form"}'))))).toMatch(/Not this person/);
      expect(await as("server", "aal1", (q) => fails(q(turn(U.ownerA, '{"scope": {"price": "x"}}'))))).toMatch(/Bad draft scope/);
      expect(await as("server", "aal1", (q) => fails(q(turn(U.ownerA, '{"scope": {"offer": "made_up"}}'))))).toMatch(/Bad draft scope/);
      expect(await as("server", "aal1", (q) => fails(q(turn(U.ownerA, '{"entries": [{"role": "system", "text": "x"}]}'))))).toMatch(/Bad transcript/);
      // A sent request is no longer answered.
      expect(await as("server", "aal1", (q) => fails(q(
        `select public.new_work_save_turn('${R_A_SENT}', '${U.memberA}', '{"mode": "form"}')`)))).toMatch(/already sent/);
    });

    it("sending needs a task; the form's answers become the scope", async () => {
      expect(await as("server", "aal1", (q) => fails(q(`select public.new_work_submit('${R_A}', '${U.ownerA}', '{"tools": "Gmail"}')`))))
        .toMatch(/Describe the task/);
      const row = await as("server", "aal1", async (q) => {
        const [{ org }] = await q(`select public.new_work_submit('${R_A}', '${U.ownerA}', '{"task": "Copy orders", "volume": "40 a day"}') as org`);
        const [r] = await q(`select status, scope, submitted_at is not null as sent from public.new_work_requests where id = '${R_A}'`);
        return { org, ...r };
      });
      expect(row).toEqual({ org: ORG.A, status: "submitted", sent: true, scope: { task: "Copy orders", volume: "40 a day" } });
      expect(await as("server", "aal1", (q) => fails(q(`select public.new_work_submit('${R_A}', '${U.memberA}')`)))).toMatch(/Not this person/);
    });
  });

  describe("the quote draft (staff with quotes.draft)", () => {
    const draft = (request: string, staff: string, body: object, conv = "null") =>
      `select public.new_work_quote_draft('${request}', '${staff}', '${JSON.stringify(body)}'::jsonb, ${conv}) as q`;
    const AI = {
      source: "ai", title: "Invoice reader", scope: "Read supplier invoices into the books.",
      items: [{ offer: "ai_fibers", description: "Invoice reader", quantity: 2 }, { offer: "mcc_starter", description: "Setup" }],
    };

    it("an assigned manager makes an AI draft: quoted lines unpriced, listed lines at the catalog price, linked back", async () => {
      const out = await as("server", "aal1", async (q) => {
        const [{ q: quote }] = await q(draft(R_A_SENT, U.manager1, AI, `'${QCONV}'`));
        const [qr] = await q(`select status, source, title, deposit_percent, created_by, org_id from public.quotes where id = '${quote}'`);
        const lines = await q(`select o.key, i.unit_price_cents, i.quantity, i.position from public.quote_items i
                                 join public.offers o on o.id = i.offer_id where i.quote_id = '${quote}' order by i.position`);
        const [r] = await q(`select status, quote_id from public.new_work_requests where id = '${R_A_SENT}'`);
        const [c] = await q(`select quote_id, new_work_request_id from public.ai_conversations where id = '${QCONV}'`);
        return { quote, qr, lines, r, c };
      });
      expect(out.qr).toEqual({ status: "ai_draft", source: "ai", title: "Invoice reader", deposit_percent: 50, created_by: U.manager1, org_id: ORG.A });
      expect(out.lines).toEqual([
        { key: "ai_fibers", unit_price_cents: null, quantity: 2, position: 0 },
        { key: "mcc_starter", unit_price_cents: 250000, quantity: 1, position: 1 },
      ]);
      expect(out.r).toEqual({ status: "quoted", quote_id: out.quote });
      expect(out.c).toEqual({ quote_id: out.quote, new_work_request_id: R_A_SENT });
    });

    it("the client does not see the draft quote (not sent yet); the manager does", async () => {
      const setup = `set local role service_role; select public.new_work_quote_draft('${R_A_SENT}', '${U.manager1}', '${JSON.stringify(AI)}'::jsonb); reset role;`;
      expect(await as("ownerA", "aal1", (q) => q("select id from public.quotes"), setup)).toEqual([]);
      expect((await as("manager1", "aal2", (q) => q("select id from public.quotes"), setup)).length).toBe(1);
    });

    it("custom software sets a 40% deposit; a hand-made draft is a plain draft", async () => {
      const row = await as("server", "aal1", async (q) => {
        const [{ q: quote }] = await q(draft(R_B, U.admin, { source: "staff", title: "Dashboard", scope: "", items: [{ offer: "custom_software" }] }));
        const [qr] = await q(`select status, source, deposit_percent, scope from public.quotes where id = '${quote}'`);
        return qr;
      });
      expect(row).toEqual({ status: "draft", source: "staff", deposit_percent: 40, scope: null });
    });

    it("refused: another company's manager, no quotes.draft, a price, a bad offer, a second draft, an unsent request", async () => {
      expect(await as("server", "aal1", (q) => fails(q(draft(R_A_SENT, U.manager2, AI))))).toMatch(/Not allowed/);
      expect(await as("server", "aal1", (q) => fails(q(draft(R_B, U.manager1, AI))))).toMatch(/Not allowed/);
      expect(await as("server", "aal1", (q) => fails(q(draft(R_A_SENT, U.ownerA, AI))))).toMatch(/Not allowed/);
      expect(await as("server", "aal1", (q) => fails(q(draft(R_A_SENT, U.manager1,
        { ...AI, items: [{ offer: "ai_fibers", unit_price_cents: 500000 }] }))))).toMatch(/Bad quote draft/);
      expect(await as("server", "aal1", (q) => fails(q(draft(R_A_SENT, U.manager1, { ...AI, items: [{ offer: "made_up" }] }))))).toMatch(/Bad quote draft/);
      expect(await as("server", "aal1", (q) => fails(q(draft(R_A_SENT, U.manager1, { ...AI, title: " " }))))).toMatch(/Bad quote draft/);
      expect(await as("server", "aal1", async (q) => {
        await q(draft(R_A_SENT, U.manager1, AI));
        return fails(q(draft(R_A_SENT, U.manager1, AI)));
      })).toMatch(/already has a quote/);
      expect(await as("server", "aal1", (q) => fails(q(draft(R_A, U.manager1, AI))))).toMatch(/already has a quote, or was not sent/);
    });

    it("'AI is paused' is remembered for the team, by quotes.draft holders only", async () => {
      const at = await as("server", "aal1", async (q) => {
        await q(`select public.new_work_mark_paused('${R_A_SENT}', '${U.manager1}')`);
        const [r] = await q(`select quote_draft_paused_at is not null as paused from public.new_work_requests where id = '${R_A_SENT}'`);
        return r.paused;
      });
      expect(at).toBe(true);
      expect(await as("server", "aal1", (q) => fails(q(`select public.new_work_mark_paused('${R_A_SENT}', '${U.ownerA}')`)))).toMatch(/Not allowed/);
    });
  });

  it("who hears about a new request: the assigned managers, else the admins and superadmins", async () => {
    const who = (org: string) => as("server", "aal1", async (q) =>
      (await q(`select user_id from public.new_work_alert_recipients('${org}')`)).map((r) => r.user_id).sort());
    expect(await who(ORG.A)).toEqual([U.manager1]);
    expect(await who(ORG.B)).toEqual([U.admin, U.super1, U.super2].sort());
  });

  it("the audit log records changes with the client's words hidden", async () => {
    const entry = await as("server", "aal1", async (q) => {
      await q(`select public.new_work_submit('${R_A}', '${U.ownerA}', '{"task": "Secret plan for Acme"}')`);
      await q("reset role");
      const [e] = await q(`select action, details::text as d from public.audit_log
                            where target_table = 'new_work_requests' and target_id = '${R_A}' order by at desc limit 1`);
      return e;
    });
    expect(entry.action).toBe("new_work_requests.update");
    expect(entry.d).not.toContain("Acme");
    expect(entry.d).toContain("[redacted]");
  });
});
