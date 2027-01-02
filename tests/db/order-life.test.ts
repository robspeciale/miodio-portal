// The life of a signed order (supabase/migrations/20270102153000_order_life.sql):
// starting work, the ready notice, handing over, and the customer cancelling.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_order_life");
beforeAll(async () => { if (ADMIN_URL) await h.setup(); }, 120_000);
afterAll(() => h.teardown());

const QUOTE = "a1000000-0000-4000-8000-000000000001", CONTRACT = "a1000000-0000-4000-8000-000000000002", INVOICE = "a1000000-0000-4000-8000-000000000003";
const LINK = "a".repeat(64), TOKEN = "b".repeat(64);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];

// An order signed by both sides. boxes: signed with the refund rules next to the boxes.
const order = (total = 200000, boxes = true) => `
  insert into public.countersignatures (image_png, sha256, adoption_text)
    values ('data:image/png;base64,AAAA', '${"c".repeat(64)}', 'I adopt this image as my signature for testing.');
  alter table public.quotes disable trigger user;
  insert into public.quotes (id, org_id, status, title, source, total_cents, deposit_percent, signer_name, signer_email, client_legal_name, sent_at, countersigned_at, countersignature_id)
    select '${QUOTE}', '${ORG.A}', 'accepted', 'AI Fiber, Standard', 'buy_online', ${total}, 50, 'Ana', 'ana@example.com', 'Diaz LLC', now(), now(), id from public.countersignatures limit 1;
  alter table public.quotes enable trigger user;
  insert into public.contracts (id, org_id, quote_id, template_id, template_key, template_version, title, body, sha256, status, signed_at)
    select '${CONTRACT}', '${ORG.A}', '${QUOTE}', id, key, version, 'T', 'B', repeat('a', 64), 'signed', now()
      from public.contract_templates where key = 'miodio_proposal' and status = 'active' limit 1;
  insert into public.signatures (org_id, contract_id, method, typed_name, typed_style, consent_version, contract_sha256, checks)
    values ('${ORG.A}', '${CONTRACT}', 'typed', 'Ana Diaz', 'classic', 'test', repeat('a', 64), '{"boxesCoverAll": ${boxes}}');
  insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key) values ('${QUOTE}', '${ORG.A}', '${LINK}', '{}', '${"6".repeat(64)}');
  insert into public.proposal_sessions (token_hash, quote_id, expires_at, consented_at, consent_version) values ('${TOKEN}', '${QUOTE}', now() + interval '1 hour', now(), 'x');
  insert into public.invoices (id, org_id, quote_id, stripe_invoice_id, kind, status) values ('${INVOICE}', '${ORG.A}', '${QUOTE}', 'in_1', 'deposit', 'paid');`;
// One part paid, in both books. n keeps the ids apart.
const pay = (part: string, cents: number, n = 1) => `
  insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, paid_at)
    values ('${QUOTE}', '${ORG.A}', '${part}', 'card', ${cents}, ${cents}, 'paid', now());
  insert into public.payments (id, org_id, invoice_id, kind, status, method, amount_cents, stripe_payment_intent_id, created_at)
    values ('a2000000-0000-4000-8000-00000000000${n}', '${ORG.A}', '${INVOICE}', 'payment', 'succeeded', 'card', ${cents}, 'pi_${n}', now() + interval '${n} minutes');`;
const P = (n: number) => `a2000000-0000-4000-8000-00000000000${n}`;

const asServer = async <T>(q: Query, fn: () => Promise<T>) => { await q("reset role"); await q("set local role service_role"); const r = await fn(); await q("reset role"); await q("set local role authenticated"); return r; };
const pageState = async (q: Query) => (await one(q, "select public.order_page_state($1, $2) as r", [LINK, TOKEN])).r;
const pageCancel = async (q: Query, seen: string, refund: number | null) =>
  (await one(q, "select public.order_page_cancel($1, $2, $3, $4, '192.0.2.1', 'Browser') as r", [LINK, TOKEN, seen, refund])).r;
const start = (q: Query) => q("select public.order_start_work($1)", [QUOTE]);
const ready = async (q: Query, url: string | null = "https://example.com/tour") => Number((await one(q, "select public.order_work_ready($1, $2) as r", [QUOTE, url])).r);
const handOver = (q: Query) => q("select public.order_hand_over($1)", [QUOTE]);
const server = <T>(fn: (q: Query) => Promise<T>, setup: string) => h.as("server", "aal1", fn, setup);
const team = <T>(fn: (q: Query) => Promise<T>, setup: string) => h.as("super1", "aal2", fn, setup);
async function refused(q: Query, run: () => Promise<unknown>) {
  await q("savepoint try_it");
  const err = await fails(run());
  await q("rollback to savepoint try_it");
  return err;
}

describe.skipIf(!ADMIN_URL)("the customer cancels before work starts", () => {
  it("the fee is 25% or $500, never more than half the price or what was paid", async () => {
    await h.as("server", "aal1", async (q) => {
      await q("reset role");
      const fee = async (price: number, paid: number) => Number((await one(q, "select private.order_cancel_fee($1, $2) as f", [price, paid])).f);
      expect(await fee(25000, 25000)).toBe(12500);
      expect(await fee(100000, 100000)).toBe(50000);
      expect(await fee(200000, 200000)).toBe(50000);
      expect(await fee(500000, 250000)).toBe(125000);
      expect(await fee(1000000, 0)).toBe(0);
    });
  });
  it("shows the fee and the refund, then gives back the newest payment first", async () => {
    await server(async (q) => {
      expect(await pageState(q)).toMatchObject({ cancel: "before", fee: 50000, refund: 150000, paid: 200000 });
      // What they saw is no longer right: nothing happens.
      expect(await pageCancel(q, "before", 1)).toEqual({ status: "changed" });
      expect(await pageCancel(q, "before", 150000)).toMatchObject({ status: "cancelled", when: "before", fee: 50000, refund: 150000, orgId: ORG.A });
      expect((await one(q, "select public.order_cancels_to_settle() as r")).r)
        .toEqual([{ quote: QUOTE, checkouts: [], refunds: [{ payment: P(2), cents: 100000 }, { payment: P(1), cents: 50000 }] }]);
      await q("select public.order_cancel_settled($1)", [QUOTE]);
      expect((await one(q, "select public.order_cancels_to_settle() as r")).r).toEqual([]);
      expect(await refused(q, () => pageCancel(q, "before", 150000))).toMatch(/cancelled here/);
    }, order() + pay("deposit", 100000) + pay("balance", 100000, 2));
  });
  it("nothing paid yet: nothing to keep and nothing to give back", async () => {
    await server(async (q) => expect(await pageCancel(q, "before", 0)).toMatchObject({ status: "cancelled", fee: 0, refund: 0 }), order());
  });
  it("waits while a payment is on its way, and needs the new agreement and a good session", async () => {
    const clearing = `insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status) values ('${QUOTE}', '${ORG.A}', 'deposit', 'ach', 100000, 100000, 'processing');`;
    await server(async (q) => {
      expect(await pageState(q)).toMatchObject({ cancel: "clearing" });
      expect(await refused(q, () => pageCancel(q, "clearing", null))).toMatch(/still clearing/);
    }, order() + clearing);
    await server(async (q) => expect(await pageState(q)).toMatchObject({ cancel: null }), order(200000, false) + pay("deposit", 100000));
    await server(async (q) => expect((await one(q, "select public.order_page_state($1, $2) as r", [LINK, "0".repeat(64)])).r).toBeNull(), order());
  });
  it("after that work can't start, and the team can't refund the fee by accident", async () => {
    await team(async (q) => {
      await asServer(q, () => pageCancel(q, "before", 50000));
      expect(await refused(q, () => start(q))).toMatch(/not running/);
      expect(await refused(q, () => q("select public.order_cancel($1)", [QUOTE]))).toMatch(/customer cancelled/);
    }, order() + pay("deposit", 100000));
  });
});

describe.skipIf(!ADMIN_URL)("after work started", () => {
  it("cancelling refunds nothing, and the rest is due 15 days later", async () => {
    await team(async (q) => {
      await start(q);
      expect(await refused(q, () => start(q))).toMatch(/started already/);
      const out = await asServer(q, async () => {
        // The screen was opened before work started.
        expect(await pageCancel(q, "before", 50000)).toEqual({ status: "changed" });
        return pageCancel(q, "after", null);
      });
      const due = (await one(q, "select to_char((now() at time zone 'America/New_York')::date + 15, 'YYYY-MM-DD') as d")).d;
      expect(out).toMatchObject({ status: "cancelled", when: "after", remaining: 100000, dueOn: due, refund: 0 });
      // The rest can still be paid, and only then is the work handed over.
      expect((await asServer(q, () => one(q, "select payable from public.proposal_pay_state($1, $2)", [LINK, TOKEN]))).payable).toMatchObject([{ part: "balance" }]);
      expect(await refused(q, () => handOver(q))).toMatch(/everything is paid/);
      await q("reset role");
      await q(pay("balance", 100000, 2));
      await q("set local role authenticated");
      await handOver(q);
    }, order() + pay("deposit", 100000));
  });
  it("starts only after the payment cleared and both sides signed, by the team", async () => {
    await team(async (q) => expect(await refused(q, () => start(q))).toMatch(/after the first payment/), order());
    await h.as("ownerA", "aal2", async (q) => expect(await refused(q, () => start(q))).toMatch(/Not allowed/), order() + pay("deposit", 100000));
  });
  it("the start time never changes, not even by the server's owner", async () => {
    await team(async (q) => {
      await start(q);
      await q("reset role");
      expect(await refused(q, () => q("update public.order_progress set work_started_at = now() - interval '1 day'"))).toMatch(/never changes/);
    }, order() + pay("deposit", 100000));
  });
});

describe.skipIf(!ADMIN_URL)("the ready notice", () => {
  it("needs a preview while something is unpaid, makes the rest due, and comes once", async () => {
    await team(async (q) => {
      expect(await refused(q, () => ready(q))).toMatch(/after work started/);
      await start(q);
      expect(await refused(q, () => ready(q, null))).toMatch(/needs a preview/);
      expect(await ready(q)).toBe(100000);
      expect(await refused(q, () => ready(q))).toMatch(/comes once/);
      const row = await one(q, "select due_on = (now() at time zone 'America/New_York')::date as today, late_on > due_on + 5 as later from public.order_progress");
      expect(row).toEqual({ today: true, later: true });
    }, order() + pay("deposit", 100000));
  });
  it("cancelling after it: the rest keeps the due day of the notice", async () => {
    await team(async (q) => {
      await start(q);
      await ready(q);
      const before = await one(q, "select due_on::text, late_on::text from public.order_progress");
      const today = (await one(q, "select (now() at time zone 'America/New_York')::date::text as d")).d;
      expect(before.due_on).toBe(today);
      const out = await asServer(q, async () => {
        expect(await pageState(q)).toMatchObject({ cancel: "after", dueIfCancelled: today });
        return pageCancel(q, "after", null);
      });
      expect(out).toMatchObject({ status: "cancelled", remaining: 100000, dueOn: today, lateOn: before.late_on });
    }, order() + pay("deposit", 100000));
  });
  it("paid in full: no due day, and it is handed over at once", async () => {
    await team(async (q) => {
      await start(q);
      expect(await ready(q, null)).toBe(0);
      expect((await one(q, "select due_on from public.order_progress")).due_on).toBeNull();
      await handOver(q);
      expect(await asServer(q, () => pageState(q))).toMatchObject({ cancel: null });
    }, order() + pay("full", 200000));
  });
  it("business days skip the weekend", async () => {
    await h.as("server", "aal1", async (q) => {
      await q("reset role");
      const after = async (d: string, n: number) => (await one(q, "select private.business_days_after($1, $2)::text as d", [d, n])).d;
      expect(await after("2027-01-04", 5)).toBe("2027-01-11"); // Monday to Monday
      expect(await after("2027-01-08", 1)).toBe("2027-01-11"); // Friday to Monday
      expect(await after("2027-01-09", 3)).toBe("2027-01-13"); // Saturday to Wednesday
    });
  });
  it("reminds on its days, once each, and not while a payment clears", async () => {
    const at = (daysAgo: number, extra = "") => order() + pay("deposit", 100000) + `
      insert into public.order_progress (quote_id, org_id, work_started_at, ready_at, due_on, late_on)
        select '${QUOTE}', '${ORG.A}', now(), now(), d, private.business_days_after(d, 5) from (select private.miodio_today() - ${daysAgo} as d) x;${extra}`;
    const due = async (q: Query) => (await one(q, "select public.order_reminders_due() as r")).r;
    await server(async (q) => expect(await due(q)).toEqual([]), at(0));
    await server(async (q) => {
      expect(await due(q)).toMatchObject([{ quote: QUOTE, n: 2, late: true, cancelled: false, remaining: 100000 }]);
      await q("select public.order_reminded($1, 2)", [QUOTE]);
      expect(await due(q)).toEqual([]);
    }, at(10));
    await server(async (q) => expect(await due(q)).toEqual([]),
      at(10, `insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status) values ('${QUOTE}', '${ORG.A}', 'balance', 'ach', 100000, 100000, 'processing');`));
  });
});

describe.skipIf(!ADMIN_URL)("who may", () => {
  it("a customer reads their own order's steps and can't use the server's functions", async () => {
    const steps = `insert into public.order_progress (quote_id, org_id, work_started_at) values ('${QUOTE}', '${ORG.A}', now());`;
    const seen = (who: Parameters<typeof h.as>[0]) => h.as(who, "aal2", async (q) => (await q("select quote_id from public.order_progress")).length, order() + steps);
    expect(await seen("ownerA")).toBe(1);
    expect(await seen("super1")).toBe(1);
    expect(await seen("ownerB")).toBe(0);
    await h.as("ownerA", "aal2", async (q) => {
      for (const f of ["order_cancels_to_settle()", "order_reminders_due()", `order_page_state('${LINK}', '${TOKEN}')`]) {
        expect(await refused(q, () => q(`select public.${f}`))).toMatch(/permission denied/);
      }
      expect(await refused(q, () => q("select public.order_cancel_in_writing($1, 'before', 0)", [QUOTE]))).toMatch(/Not allowed/);
    }, order());
  });
  it("the team records a cancellation that came in writing", async () => {
    await team(async (q) => {
      expect((await one(q, "select public.order_team_state($1) as r", [QUOTE])).r).toMatchObject({ cancel: "before", refund: 50000 });
      expect((await one(q, "select public.order_cancel_in_writing($1, 'before', 50000) as r", [QUOTE])).r).toMatchObject({ status: "cancelled" });
      expect((await one(q, "select cancelled_by is not null as by from public.order_progress")).by).toBe(true);
    }, order() + pay("deposit", 100000));
  });
});
