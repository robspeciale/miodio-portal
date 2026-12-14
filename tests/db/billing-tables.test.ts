// Stage 2 billing tables (20261212100100): invoices, invoice lines,
// payments, care plans, saved payment methods, credits and the Stripe event
// log. Proves:
//   * who reads which company's money rows (clients, a lead, managers, admin);
//   * nobody but the server writes them, and payments are never edited;
//   * saved payment methods are seen by the Owner and the team only;
//   * a Stripe event is handled once, and only the server may ask;
//   * a paid booking linked to its new company carries its money rows along,
//     and a rescheduled booking moves its Strategy Session credit;
//   * the two safety locks exist on every new table.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails } from "./harness";

const h = createHarness("portal_test_billing_tables");

// Fixed ids for the sample rows written before the tests.
const INV_A = "d1000000-0000-4000-8000-0000000000a1";
const INV_B = "d1000000-0000-4000-8000-0000000000b1";
const INV_L = "d1000000-0000-4000-8000-0000000000c1";
const PAY_A = "d2000000-0000-4000-8000-0000000000a1";
const BOOKING = "d3000000-0000-4000-8000-000000000001"; // paid before the buyer had an account
const INV_BOOK = "d1000000-0000-4000-8000-0000000000d1";

const TABLES = ["credits", "invoices", "invoice_items", "payments", "subscriptions", "payment_methods"];

describe.skipIf(!ADMIN_URL)("billing tables", () => {
  beforeAll(async () => {
    await h.setup();
    // Sample rows, written as the database owner.
    await h.db.query(
      `insert into public.invoices (id, org_id, stripe_invoice_id, status, total_cents, description) values
         ($1, $4, 'in_A1', 'open', 50000, 'Client A build'),
         ($2, $5, 'in_B1', 'open', 70000, 'Client B build'),
         ($3, $6, 'in_L1', 'open', 49700, 'Lead deposit')`,
      [INV_A, INV_B, INV_L, ORG.A, ORG.B, ORG.L],
    );
    await h.db.query(
      `insert into public.invoice_items (invoice_id, org_id, stripe_line_id, amount_cents) values
         ($1, $3, 'il_A1', 50000), ($2, $4, 'il_B1', 70000)`,
      [INV_A, INV_B, ORG.A, ORG.B],
    );
    await h.db.query(
      `insert into public.payments (id, org_id, invoice_id, kind, status, method, amount_cents, stripe_event_id) values
         ($1, $2, $3, 'payment', 'succeeded', 'card', 50000, 'evt_pay_A1')`,
      [PAY_A, ORG.A, INV_A],
    );
    await h.db.query(
      `insert into public.subscriptions (org_id, stripe_subscription_id, status) values ($1, 'sub_A1', 'active'), ($2, 'sub_B1', 'active')`,
      [ORG.A, ORG.B],
    );
    await h.db.query(
      `insert into public.payment_methods (org_id, stripe_payment_method_id, type, brand, last4) values
         ($1, 'pm_A1', 'card', 'visa', '4242'), ($2, 'pm_B1', 'us_bank_account', 'Test Bank', '6789')`,
      [ORG.A, ORG.B],
    );
    await h.db.query(
      `insert into public.credits (org_id, kind, amount_cents) values ($1, 'goodwill', 1000), ($2, 'goodwill', 2000)`,
      [ORG.A, ORG.B],
    );
    // A Strategy Session paid before the buyer confirmed their email: no
    // company on the booking or its money rows yet.
    await h.db.query(
      `insert into public.bookings (id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email, status, paid_at)
         values ($1, 'clarity_remote', 'cal_uid_1', '2027-01-10 15:00+00', '2027-01-10 16:30+00', 'Pat Buyer', 'pat@example.test', 'confirmed', now())`,
      [BOOKING],
    );
    await h.db.query(
      `insert into public.invoices (id, booking_id, stripe_invoice_id, stripe_customer_id, kind, status, total_cents)
         values ($1, $2, 'in_BOOK', 'cus_buyer', 'clarity_session', 'paid', 49700)`,
      [INV_BOOK, BOOKING],
    );
    await h.db.query(
      `insert into public.invoice_items (invoice_id, stripe_line_id, amount_cents) values ($1, 'il_BOOK', 49700)`,
      [INV_BOOK],
    );
    await h.db.query(
      `insert into public.payments (invoice_id, kind, status, method, amount_cents, stripe_event_id)
         values ($1, 'payment', 'succeeded', 'card', 49700, 'evt_book')`,
      [INV_BOOK],
    );
    await h.db.query(
      `insert into public.credits (booking_id, kind, amount_cents, ends_at)
         values ($1, 'clarity_session', 49700, '2027-02-09 15:00+00')`,
      [BOOKING],
    );
  }, 120_000);
  afterAll(() => h.teardown());

  const invoiceIds = (user: Parameters<typeof h.as>[0], aal: "aal1" | "aal2" = "aal1") =>
    h.as(user, aal, async (q) => (await q("select id from public.invoices order by id")).map((r) => r.id));

  describe("who reads invoices", () => {
    it("the Owner and a member of client A see only A's invoices", async () => {
      expect(await invoiceIds("ownerA")).toEqual([INV_A]);
      expect(await invoiceIds("memberA")).toEqual([INV_A]);
    });

    it("client B sees only B's", async () => {
      expect(await invoiceIds("ownerB")).toEqual([INV_B]);
    });

    it("a lead sees their own company's invoice (through offers.buy), nothing else", async () => {
      expect(await invoiceIds("lead")).toEqual([INV_L]);
    });

    it("a manager sees the companies assigned to them, with two-factor only", async () => {
      expect(await invoiceIds("manager1", "aal2")).toEqual([INV_A]);
      expect(await invoiceIds("manager1", "aal1")).toEqual([]);
      expect(await invoiceIds("manager2", "aal2")).toEqual([]);
    });

    it("an admin with two-factor sees every invoice", async () => {
      expect((await invoiceIds("admin", "aal2")).length).toBe(4);
      expect(await invoiceIds("admin", "aal1")).toEqual([]);
    });

    it("a signed-out visitor cannot read billing at all", async () => {
      const err = await h.as("anon", "aal1", (q) => fails(q("select id from public.invoices")));
      expect(err).toMatch(/permission denied/);
    });

    it("lines, payments, plans and credits follow the same rule", async () => {
      const counts = await h.as("ownerA", "aal1", async (q) => ({
        items: (await q("select org_id from public.invoice_items")).map((r) => r.org_id),
        payments: (await q("select org_id from public.payments")).map((r) => r.org_id),
        plans: (await q("select org_id from public.subscriptions")).map((r) => r.org_id),
        credits: (await q("select org_id from public.credits")).map((r) => r.org_id),
      }));
      expect(counts).toEqual({ items: [ORG.A], payments: [ORG.A], plans: [ORG.A], credits: [ORG.A] });
    });
  });

  describe("saved payment methods", () => {
    const methods = (user: Parameters<typeof h.as>[0], aal: "aal1" | "aal2" = "aal1") =>
      h.as(user, aal, async (q) => (await q("select stripe_payment_method_id as id from public.payment_methods order by 1")).map((r) => r.id));

    it("the Owner sees their company's; a member does not", async () => {
      expect(await methods("ownerA")).toEqual(["pm_A1"]);
      expect(await methods("memberA")).toEqual([]);
    });

    it("the team sees them with two-factor; a lead sees none of them", async () => {
      expect(await methods("manager1", "aal2")).toEqual(["pm_A1"]);
      expect(await methods("admin", "aal2")).toEqual(["pm_A1", "pm_B1"]);
      expect(await methods("lead")).toEqual([]);
    });
  });

  describe("only the server writes", () => {
    it("a client cannot write any billing table", async () => {
      for (const sql of [
        `update public.invoices set status = 'paid'`,
        `insert into public.credits (org_id, kind, amount_cents) values ('${ORG.A}', 'goodwill', 99999)`,
        `delete from public.payment_methods`,
        `update public.subscriptions set cancel_at_period_end = true`,
      ]) {
        const err = await h.as("ownerA", "aal1", (q) => fails(q(sql)));
        expect(err).toMatch(/permission denied/);
      }
    });

    it("not even a superadmin writes money rows from the browser", async () => {
      const err = await h.as("super1", "aal2", (q) => fails(q(`update public.invoices set total_cents = 1`)));
      expect(err).toMatch(/permission denied/);
    });

    it("the server can record an invoice", async () => {
      const rows = await h.as("server", "aal1", (q) => q(
        `insert into public.invoices (org_id, stripe_invoice_id, status) values ($1, 'in_new', 'draft') returning id`, [ORG.A]));
      expect(rows).toHaveLength(1);
    });
  });

  describe("payments are never edited", () => {
    it("the server cannot change or delete a payment", async () => {
      const upd = await h.as("server", "aal1", (q) => fails(q(`update public.payments set amount_cents = 1 where id = $1`, [PAY_A])));
      expect(upd).toMatch(/permission denied/);
      // Even the database owner is stopped by the trigger.
      const err = await fails(h.db.query(`update public.payments set amount_cents = 1 where id = $1`, [PAY_A]));
      expect(err).toMatch(/can never be changed/);
      const del = await fails(h.db.query(`delete from public.payments where id = $1`, [PAY_A]));
      expect(del).toMatch(/can never be changed/);
    });

    it("the link switch allows only an empty company to be filled in", async () => {
      const err = await fails(h.db.query(
        `begin; select set_config('app.billing_link', 'on', true);
         update public.payments set org_id = '${ORG.B}' where id = '${PAY_A}'; commit`));
      await h.db.query("rollback");
      expect(err).toMatch(/can never be changed/);
    });
  });

  describe("the Stripe event log", () => {
    it("an event is handled once; a second delivery while it runs is told to wait", async () => {
      const answers = await h.as("server", "aal1", async (q) => {
        const first = (await q(`select public.billing_claim_stripe_event('evt_test_1', 'invoice.paid') as r`))[0].r;
        const busy = (await q(`select public.billing_claim_stripe_event('evt_test_1', 'invoice.paid') as r`))[0].r;
        await q(`select public.billing_finish_stripe_event('evt_test_1')`);
        const dup = (await q(`select public.billing_claim_stripe_event('evt_test_1', 'invoice.paid') as r`))[0].r;
        return [first, busy, dup];
      });
      expect(answers).toEqual(["process", "busy", "duplicate"]);
    });

    it("a failed try lets the next delivery handle it again", async () => {
      const again = await h.as("server", "aal1", async (q) => {
        await q(`select public.billing_claim_stripe_event('evt_test_2', 'invoice.paid')`);
        await q(`select public.billing_finish_stripe_event('evt_test_2', 'store_error')`);
        return (await q(`select public.billing_claim_stripe_event('evt_test_2', 'invoice.paid') as r`))[0].r;
      });
      expect(again).toBe("process");
    });

    it("a bad event id is refused", async () => {
      const err = await h.as("server", "aal1", (q) => fails(q(`select public.billing_claim_stripe_event('not_an_event', 'x')`)));
      expect(err).toMatch(/check constraint/);
    });

    it("browsers cannot call the event functions or read the log", async () => {
      for (const user of ["ownerA", "anon"] as const) {
        const err = await h.as(user, "aal1", (q) => fails(q(`select public.billing_claim_stripe_event('evt_x', 'x')`)));
        expect(err).toMatch(/permission denied/);
      }
      const err = await h.as("super1", "aal2", (q) => fails(q(`select public.billing_finish_stripe_event('evt_x')`)));
      expect(err).toMatch(/permission denied/);
      const log = await h.as("server", "aal1", (q) => fails(q(`select * from private.stripe_events`)));
      expect(log).toMatch(/permission denied/);
    });
  });

  describe("bookings and money rows stay in step", () => {
    it("linking a paid booking to its company carries the invoice, lines, payment, credit and customer", async () => {
      const after = await h.as("server", "aal1", async (q) => {
        await q(`update public.bookings set org_id = $1 where id = $2`, [ORG.L, BOOKING]);
        return {
          invoice: (await q(`select org_id from public.invoices where id = $1`, [INV_BOOK]))[0].org_id,
          items: (await q(`select org_id from public.invoice_items where invoice_id = $1`, [INV_BOOK]))[0].org_id,
          payment: (await q(`select org_id from public.payments where invoice_id = $1`, [INV_BOOK]))[0].org_id,
          credit: (await q(`select org_id from public.credits where booking_id = $1`, [BOOKING]))[0].org_id,
          customer: (await q(`select stripe_customer_id from public.organizations where id = $1`, [ORG.L]))[0].stripe_customer_id,
        };
      });
      expect(after).toEqual({ invoice: ORG.L, items: ORG.L, payment: ORG.L, credit: ORG.L, customer: "cus_buyer" });
    });

    it("a rescheduled booking moves its credit's end date (30 days after the new start)", async () => {
      const ends = await h.as("server", "aal1", async (q) => {
        await q(`update public.bookings set starts_at = '2027-03-01 15:00+00', ends_at = '2027-03-01 16:30+00' where id = $1`, [BOOKING]);
        return (await q(`select ends_at from public.credits where booking_id = $1`, [BOOKING]))[0].ends_at as Date;
      });
      expect(ends.toISOString()).toBe("2027-03-31T15:00:00.000Z");
    });

    it("only one Strategy Session credit per booking", async () => {
      const err = await h.as("server", "aal1", (q) => fails(q(
        `insert into public.credits (booking_id, kind, amount_cents) values ($1, 'clarity_session', 49700)`, [BOOKING])));
      expect(err).toMatch(/credits_one_per_booking/);
    });
  });

  describe("checks and locks", () => {
    it("money is whole cents in USD only", async () => {
      const err = await h.as("server", "aal1", (q) => fails(q(
        `insert into public.invoices (org_id, stripe_invoice_id, status, currency) values ($1, 'in_eur', 'open', 'eur')`, [ORG.A])));
      expect(err).toMatch(/check constraint/);
    });

    it("every billing table has row security, the two-factor lock and the three view-as locks", async () => {
      const { rows } = await h.db.query(
        `select tablename, policyname from pg_policies where schemaname = 'public' and tablename = any($1) and permissive = 'RESTRICTIVE'`,
        [TABLES],
      );
      for (const t of TABLES) {
        const names = rows.filter((r) => r.tablename === t).map((r) => r.policyname).sort();
        expect(names.some((n: string) => n.endsWith("staff need two-factor"))).toBe(true);
        for (const op of ["insert", "update", "delete"]) {
          expect(names.some((n: string) => n.endsWith(`read-only while viewing as (${op})`))).toBe(true);
        }
      }
      const rls = await h.db.query(
        `select relname from pg_class where relnamespace = 'public'::regnamespace and relname = any($1) and relrowsecurity`, [TABLES]);
      expect(rls.rows.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
    });

    it("every billing table writes to the audit log", async () => {
      const { rows } = await h.db.query(
        `select distinct event_object_table as t from information_schema.triggers
          where trigger_schema = 'public' and trigger_name = 'audit' and event_object_table = any($1)`, [TABLES]);
      expect(rows.map((r) => r.t).sort()).toEqual([...TABLES].sort());
    });
  });
});
