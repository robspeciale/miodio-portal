// Database tests for the chart functions (migration
// 20261213110000_chart_series.sql): money per month on the ops dashboard,
// and AI cost per day and per job on the Team > AI pages. Who may call
// them, and that the sums add up.
//
// The clock for money is fixed at Wednesday 16 December 2026, 12:00 in
// New York (17:00 UTC). Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type User } from "./harness";

const h = createHarness("portal_test_chart_series");
const NOW = "2026-12-16T17:00:00Z";

// Payments over three months. Same counting rules as ops_money.
const paymentsSeed = `
  insert into public.payments (org_id, kind, status, method, amount_cents, stripe_payment_intent_id,
                               stripe_refund_id, stripe_dispute_id, stripe_event_id, created_at) values
    -- December: 20000 recorded twice for one payment intent (counts once), 5000 offline, a 3000 refund.
    ('${ORG.B}', 'payment', 'succeeded', 'card', 20000, 'pi_c1', null, null, 'evt_c1', '2026-12-12T12:00:00Z'),
    ('${ORG.B}', 'payment', 'succeeded', 'card', 20000, 'pi_c1', null, null, 'evt_c2', '2026-12-12T12:00:05Z'),
    ('${ORG.A}', 'offline', 'succeeded', 'offline', 5000, null, null, null, 'evt_c3', '2026-12-02T12:00:00Z'),
    ('${ORG.B}', 'refund',  'succeeded', 'card', 3000, 'pi_c1', 're_c1', null, 'evt_c4', '2026-12-05T12:00:00Z'),
    -- After "now": not counted yet.
    ('${ORG.A}', 'offline', 'succeeded', 'offline', 777, null, null, null, 'evt_c5', '2026-12-20T12:00:00Z'),
    -- A failed payment never counts.
    ('${ORG.A}', 'payment', 'failed', 'card', 9999, 'pi_c2', null, null, 'evt_c6', '2026-12-03T12:00:00Z'),
    -- November: 40000, a lost dispute of 2000.
    ('${ORG.B}', 'payment', 'succeeded', 'card', 40000, 'pi_c3', null, null, 'evt_c7', '2026-11-10T12:00:00Z'),
    ('${ORG.B}', 'dispute', 'lost',      'card', 2000,  'pi_c3', null, 'dp_c1', 'evt_c8', '2026-11-12T12:00:00Z'),
    -- 1 December 01:00 UTC is still 30 November in New York.
    ('${ORG.B}', 'payment', 'succeeded', 'card', 1000, 'pi_c4', null, null, 'evt_c9', '2026-12-01T01:00:00Z'),
    -- August: before a 4-month window.
    ('${ORG.B}', 'payment', 'succeeded', 'card', 88800, 'pi_c5', null, null, 'evt_c10', '2026-08-15T12:00:00Z');
`;

// One AI usage row (Claude Haiku 5.5; 320 micro-dollars, as in ai-foundation.test.ts).
const usage = (at: string, job = "background") => `
  insert into public.ai_usage (at, job, model_id, input_tokens, cached_input_tokens, output_tokens,
    first_reply_ms, input_micro_usd, output_micro_usd, cached_micro_usd, cost_micro_usd)
  select '${at}', '${job}', id, 1000, 2000, 400, 350, input_micro_usd, output_micro_usd, cached_micro_usd, 320
    from public.llm_models where api_model_id = 'claude-haiku-5-5';`;

const byMonth = `select month::text m, collected_cents::int c, returned_cents::int r
                   from public.ops_money_by_month('${NOW}', 4)`;
const byDay = `select day::text d, calls::int n, cost_micro_usd::int c
                 from public.ai_usage_by_day('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z')`;
const byJob = `select job, calls::int n, cost_micro_usd::int c
                 from public.ai_usage_by_job('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z')`;

describe.skipIf(!ADMIN_URL)("chart series", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(paymentsSeed);
    // AI calls: two on 2 Dec (one assistant), one late on 3 Dec UTC, one in November.
    await h.db.query([
      usage("2026-12-02T10:00:00Z"), usage("2026-12-02T23:00:00Z", "assistant"),
      usage("2026-12-03T23:59:00Z"), usage("2026-11-30T23:59:00Z"),
    ].join("\n"));
  }, 120_000);
  afterAll(() => h.teardown());

  describe("money per month (ops dashboard)", () => {
    it("adds up each New York month, oldest first, with empty months as zeros", async () => {
      const rows = await h.as("admin", "aal2", (q) => q(byMonth));
      expect(rows).toEqual([
        { m: "2026-09-01", c: 0, r: 0 },
        { m: "2026-10-01", c: 0, r: 0 },
        { m: "2026-11-01", c: 41000, r: 2000 },
        { m: "2026-12-01", c: 25000, r: 3000 },
      ]);
    });

    it("refuses anyone without ops.view, never showing zeros", async () => {
      const refused: [User, "aal1" | "aal2"][] = [["admin", "aal1"], ["manager1", "aal2"], ["ownerA", "aal1"], ["lead", "aal1"]];
      for (const [user, aal] of refused) {
        expect(await h.as(user, aal, (q) => fails(q(byMonth)))).toMatch(/Not allowed/);
      }
    });

    it("refuses a silly number of months", async () => {
      expect(await h.as("admin", "aal2", (q) => fails(q(`select * from public.ops_money_by_month('${NOW}', 0)`)))).toMatch(/between 1 and 24/);
    });
  });

  describe("AI cost per day and per job", () => {
    it("adds up each UTC day, only days with calls", async () => {
      expect(await h.as("super1", "aal2", (q) => q(byDay))).toEqual([
        { d: "2026-12-02", n: 2, c: 640 },
        { d: "2026-12-03", n: 1, c: 320 },
      ]);
    });

    it("adds up each job, biggest cost first, and takes the model filter", async () => {
      expect(await h.as("admin", "aal2", (q) => q(byJob))).toEqual([
        { job: "background", n: 2, c: 640 },
        { job: "assistant", n: 1, c: 320 },
      ]);
      const other = "00000000-0000-4000-8000-000000000000";
      expect(await h.as("admin", "aal2", (q) =>
        q(`select * from public.ai_usage_by_job('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', '${other}')`))).toEqual([]);
    });

    it("shows nothing to people who may not read the cost log", async () => {
      for (const [user, aal] of [["admin", "aal1"], ["manager1", "aal2"], ["ownerA", "aal1"]] as [User, "aal1" | "aal2"][]) {
        expect(await h.as(user, aal, (q) => q(byDay))).toEqual([]);
        expect(await h.as(user, aal, (q) => q(byJob))).toEqual([]);
      }
    });
  });
});
