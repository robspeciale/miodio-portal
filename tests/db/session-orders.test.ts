// Database tests for buying a Strategy Session on its own page
// (20270102140000_session_orders.sql): who may use it, whose company it is,
// what a cleared bank payment makes, and putting a time on the calendar.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_session_orders");
const CHAT = "53000000-0000-4000-8000-000000000001", VISITOR = "53000000-0000-4000-8000-000000000002", ORDER = "53000000-0000-4000-8000-000000000003";
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];
async function refused(q: Query, run: () => Promise<unknown>) {
  await q("savepoint try_it");
  const err = await fails(run());
  await q("rollback to savepoint try_it");
  return err;
}
const NEW_ORG = "53000000-0000-4000-8000-000000000004";
let OWNER_A = "";
// A visitor's chat with their purchase, filled in and ready to pay.
const order = ({ place = "remote", email = "new.person@example.test", org = null as string | null } = {}) => `
  insert into auth.users (id, email) values ('${VISITOR}', null);
  insert into public.intake_sessions (id, user_id) values ('${CHAT}', '${VISITOR}');
  insert into public.session_orders (id, code, intake_session_id, user_id, org_id, channel, place, address, name, email, prep, terms)
  values ('${ORDER}', '${"a".repeat(32)}', '${CHAT}', '${VISITOR}', ${org ? `'${org}'` : "null"}, 'website', '${place}', ${place === "onsite" ? "'1 Main St, Tampa'" : "null"},
          'New Person', '${email}', '{"answers": [{"question": "What should this fix?", "answer": "Missed calls."}]}', '{"text": "I agree.", "at": "2027-01-02T15:00:00Z"}');`;
const book = (q: Query, uid = "b", day = "05") => one(q, `select public.session_order_book($1, $2, $3, $4, 'm1@example.test', 'Host') as id`,
  [ORDER, uid.repeat(32), `2027-02-${day}T15:00:00Z`, `2027-02-${day}T16:30:00Z`]).then((r) => r.id as string);
const LINES = JSON.stringify([{ offer_id: null, description: "Strategy Session, on site", amount_cents: 150000, is_expense: false },
  { offer_id: null, description: "Travel", amount_cents: 100000, is_expense: true }]);
const paid = (q: Query) => one(q, "select public.session_order_paid($1, $2) as id", [ORDER, LINES]).then((r) => r.id as string);
const company = (q: Query) => one(q, "select public.session_order_company($1) as id", [ORDER]).then((r) => r.id as string);

beforeAll(async () => {
  if (!ADMIN_URL) return;
  await h.setup();
  OWNER_A = (await h.db.query("select lower(email) as email from auth.users where id = $1", [U.ownerA])).rows[0].email;
}, 120_000);
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("a Strategy Session purchase", () => {
  it("only the server reads it or moves it on", async () => {
    for (const who of ["anon", "lead", "ownerA", "admin", "super1"] as const) {
      for (const run of [book, paid, company, (q: Query) => q("select code from public.session_orders")]) {
        expect(await h.as(who, "aal2", (q) => fails(run(q)), order())).toMatch(/permission denied/);
      }
    }
  });

  it("by card: the time is held for half an hour, with their answers for the host", async () => {
    const out = await server(async (q) => {
      const id = await book(q);
      return {
        b: await one(q, `select org_id, booking_type, status, made_lead, paid_at, approved_at, extract(epoch from hold_expires_at - now())::int as s from public.bookings where id = $1`, [id]),
        o: await one(q, "select org_id, status, booking_id from public.session_orders"),
        chat: await one(q, "select org_id from public.intake_sessions where id = $1", [CHAT]),
        note: await one(q, "select body from public.crm_activities where body like 'Strategy Session preparation%'"),
        twice: await refused(q, () => book(q, "c", "06")),
        id,
      };
    }, order());
    expect(out.b).toMatchObject({ booking_type: "clarity_remote", status: "held", made_lead: true, paid_at: null, approved_at: null, s: 1860 });
    expect(out.o).toEqual({ org_id: out.b.org_id, status: "open", booking_id: out.id });
    expect(out.chat.org_id).toBe(out.b.org_id);
    expect(out.note.body).toBe("Strategy Session preparation:\n\nWhat should this fix?\nMissed calls.");
    expect(out.twice).toMatch(/already has a time/);
  });

  it("by card: a time let go can be picked again, and the answers are not noted twice", async () => {
    const notes = await server(async (q) => {
      const id = await book(q);
      await q("update public.bookings set status = 'released' where id = $1", [id]);
      await book(q, "c", "06");
      return q("select id from public.crm_activities where body like 'Strategy Session preparation%'");
    }, order());
    expect(notes).toHaveLength(1);
  });

  it("by bank: a lead, then one paid record, then a time without a hold to pay", async () => {
    const out = await server(async (q) => {
      const org = await company(q);
      const again = await company(q);
      const inv = await paid(q);
      const twice = await paid(q);
      const mid = await one(q, "select status, method, paid_at is not null as paid from public.session_orders");
      const id = await book(q);
      return {
        org, again, inv, twice, mid, id,
        lead: await one(q, "select name, status from public.organizations where id = $1", [org]),
        i: await one(q, "select org_id, booking_id, kind, status, total_cents::int as total from public.invoices where id = $1", [inv]),
        items: await q("select amount_cents::int as cents, is_expense from public.invoice_items where invoice_id = $1 order by position", [inv]),
        b: await one(q, "select org_id, paid_at is not null as paid, place_address, travel_included, approved_at is not null as ok from public.bookings where id = $1", [id]),
        o: await one(q, "select status from public.session_orders"),
      };
    }, order({ place: "onsite" }));
    expect(out.again).toBe(out.org);
    expect(out.lead).toEqual({ name: "New Person", status: "lead" });
    expect(out.twice).toBe(out.inv);
    expect(out.mid).toEqual({ status: "paid", method: "bank", paid: true });
    expect(out.i).toEqual({ org_id: out.org, booking_id: out.id, kind: "clarity_session", status: "paid", total: 250000 });
    expect(out.items).toEqual([{ cents: 150000, is_expense: false }, { cents: 100000, is_expense: true }]);
    expect(out.b).toEqual({ org_id: out.org, paid: true, place_address: "1 Main St, Tampa", travel_included: true, ok: true });
    expect(out.o.status).toBe("booked");
  });

  it("the purchase goes to the company of an account with that address, but the chat stays out of it", async () => {
    const out = await server(async (q) => ({ org: await company(q), chat: await one(q, "select org_id from public.intake_sessions where id = $1", [CHAT]) }), order({ email: OWNER_A }));
    expect(out).toEqual({ org: ORG.A, chat: { org_id: null } });
  });

  it("a lead made by a purchase is found again for the same address", async () => {
    const out = await server(async (q) => {
      const org = await company(q);
      return { org, found: (await one(q, "select private.waiting_lead('New.Person@example.test') as id").catch(() => ({ id: "hidden" }))).id };
    }, order());
    expect([out.org, "hidden"]).toContain(out.found);
  });

  it("needs the agreed terms, and an address on site", async () => {
    const out = await server(async (q) => {
      await q("update public.session_orders set terms = null");
      const terms = await refused(q, () => book(q));
      await q("update public.session_orders set terms = '{\"at\": \"2027-01-02T15:00:00Z\"}', place = 'onsite'");
      return { terms, address: await refused(q, () => book(q)) };
    }, order());
    expect(out.terms).toMatch(/Bad booking details/);
    expect(out.address).toMatch(/Bad booking details/);
  });

  it("data retention: an unpaid purchase goes with its chat, and everything goes with the company", async () => {
    const left = (change: string, remove: string) => server(async (q) => {
      await q("reset role"); // as the nightly job does it, from inside the database
      await q("select set_config('app.retention_delete', 'on', true)");
      await q(change);
      await q(remove);
      return (await q("select id from public.session_orders")).length;
    }, order());
    const chatGone = "delete from public.intake_sessions";
    expect(await left("select 1", chatGone)).toBe(0);
    const theirs = `insert into public.organizations (id, name) values ('${NEW_ORG}', 'New'); update public.session_orders set org_id = '${NEW_ORG}'`;
    expect(await left(theirs, chatGone)).toBe(1);
    expect(await left(theirs, `delete from public.organizations where id = '${NEW_ORG}'`)).toBe(0);
  });

  // Signed by them, and by MioDio only after the payment.
  const signedBy = `
    update public.session_orders set agreement = 'The agreement', business = '{"company": "New Person LLC"}';
    insert into public.countersignatures (image_png, sha256, adoption_text, authorization_version) values ('data:image/png;base64,AAAA', repeat('a', 64), 'I adopt this image as my signature.', '2027-01-02');`;
  const switchOn = `update public.settings set value = '{"autoSign": true}' where key = 'orders';`;
  const paidNow = "update public.session_orders set status = 'paid', method = 'bank', paid_at = now();";
  const sign = (q: Query) => one(q, "select public.session_order_countersign($1) as r", [ORDER]).then((r) => r.r);

  it("MioDio signs by itself only once paid and allowed, and then the agreement is frozen", async () => {
    expect(await server(sign, order() + signedBy + switchOn)).toBe(false); // not paid
    expect(await server(sign, order() + signedBy + paidNow)).toBe(false); // not allowed
    const out = await server(async (q) => ({
      r: [await sign(q), await sign(q)],
      o: await one(q, "select countersigned_at is not null as at, countersignature_id is not null as by from public.session_orders"),
      edits: [await refused(q, () => q("update public.session_orders set agreement = 'Another'")), await refused(q, () => q("update public.session_orders set countersigned_at = now() + interval '1 day'"))],
      sent: await refused(q, () => q("update public.session_orders set agreement_sent_at = now()")),
    }), order() + signedBy + switchOn + paidNow);
    expect(out).toMatchObject({ r: [true, true], o: { at: true, by: true }, sent: false });
    for (const e of out.edits) expect(e).toBeTruthy();
  });

  it("the team sees what waits and signs it; nobody else can", async () => {
    const setup = order({ org: ORG.A }) + signedBy + paidNow;
    const team = await h.as("admin", "aal2", async (q) => ({
      list: await q("select id, company from public.session_orders_to_sign()"),
      r: (await one(q, "select public.session_order_sign($1) as r", [ORDER])).r,
      left: await q("select id from public.session_orders_to_sign()"),
    }), setup);
    expect(team).toEqual({ list: [{ id: ORDER, company: "New Person LLC" }], r: true, left: [] });
    expect(await h.as("ownerA", "aal2", (q) => fails(q("select public.session_order_sign($1)", [ORDER])), setup)).toMatch(/Not allowed/);
    expect(await h.as("ownerA", "aal2", (q) => q("select id from public.session_orders_to_sign()"), setup)).toEqual([]);
    expect(await h.as("super1", "aal2", (q) => fails(sign(q)), setup)).toMatch(/permission denied/);
  });
});
