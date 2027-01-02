// Database tests for ordering (20270102120000_order_anything.sql): who may
// place an order, what it makes, the proof it leaves, and what it refuses.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_orders");
const SESSION = "53000000-0000-4000-8000-000000000001", VISITOR = "53000000-0000-4000-8000-000000000002";
const QUOTE = "53000000-0000-4000-8000-000000000003", QUOTE2 = "53000000-0000-4000-8000-000000000004";
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];
const chat = `
  insert into auth.users (id, email) values ('${VISITOR}', null);
  insert into public.intake_sessions (id, user_id) values ('${SESSION}', '${VISITOR}');`;
const signature = `insert into public.countersignatures (image_png, sha256, adoption_text)
  values ('data:image/png;base64,AAAA', '${"c".repeat(64)}', 'I adopt this image as my signature for testing.');`;
async function refused(q: Query, run: () => Promise<unknown>) {
  await q("savepoint try_it");
  const err = await fails(run());
  await q("rollback to savepoint try_it");
  return err;
}
const BUYER = { name: "New Person", email: "New.Person@example.test", title: "Owner", company: "New Co LLC", entity: "Florida LLC", address: "1 Main St" };
const BOXES = ["I skip the free call.", "I read my proposal.", "Nothing else is included."];
let KEY = "";
const order = { channel: "website", kind: "placed", session: SESSION, user: VISITOR, title: "AI Fiber, Standard and more", ip: "1.2.3.4",
  lines: [{ offer: "software_old_data", quantity: 1 }, { offer: "fiber_form_replies", quantity: 1 }], total_cents: 275000 };
const place = (q: Query, change: object = {}, { buyer = BUYER as object, quote = QUOTE, hash = "d", words = {} } = {}) =>
  one(q, "select public.order_place($1, $2, $3, $4, $5) as r", [JSON.stringify({ ...order, ...change }), JSON.stringify(buyer),
    JSON.stringify({ purpose: "Build it.", deliverables: "Things", timeline: "Soon", notIncluded: "Travel", confirmations: BOXES, signNote: "Signed after payment.", ...words }), quote,
    JSON.stringify({ hash: hash.repeat(64), sealed: { v: 1, eph: "x", nonce: "x", box: "x" }, vault_key: KEY })]).then((r) => r.r as Record<string, unknown>);

beforeAll(async () => {
  if (!ADMIN_URL) return;
  await h.setup();
  KEY = (await h.db.query("select public.vault_register_key($1) as f", [Buffer.alloc(1216, 7).toString("base64")])).rows[0].f;
}, 120_000);
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("the price list", () => {
  it("has every approved item at the approved price, payable in halves", async () => {
    const { rows } = await h.db.query("select key, public.offer_current_price_cents(o) / 100 as usd, deposit_percent as half from public.offers o where order_group is not null");
    expect(Object.fromEntries(rows.map((r) => [r.key, r.usd]))).toEqual({
      mcc_starter: 2500, mcc_full: 5000, mcc_upgrade: 2500, fiber_simple: 1000, fiber_standard: 2000, fiber_advanced: 4500, fiber_extra_app: 375, ai_setup: 250,
      fiber_web_leads: 1000, fiber_invoice_reminders: 1000, fiber_form_replies: 2000, fiber_review_replies: 2000, fiber_lead_follow_up: 4500, software_job_tracker: 10000,
      software_small_app: 10000, software_client_portal: 5000, software_dashboard: 2500, software_quotes_invoices: 3500, software_booking: 3500,
      software_ai_assistant: 4000, software_team_roles: 2500, software_extra_app: 1000, software_more_screens: 2500, software_old_data: 750,
      support_small_change: 250, care_support: 250, care_checkup: 500, care_managed: 1500,
    });
    expect(rows.filter((r) => !r.key.startsWith("care_")).every((r) => r.half === 50)).toBe(true);
  });
});

describe.skipIf(!ADMIN_URL)("the prices from March 31, 2027", () => {
  // The same database as if that midnight has passed.
  const passed = "create or replace function public.founding_ends() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;";
  const quoteAt = (created: string) => `
    insert into public.quotes (id, org_id, title, status, valid_until, created_at) values ('${QUOTE}', '${ORG.A}', 'Full', 'draft', '2027-06-30', ${created});
    insert into public.quote_items (quote_id, org_id, offer_id, quantity, unit_price_cents, pricing, position)
      select '${QUOTE}', '${ORG.A}', id, 1, founding_price_cents, 'listed', 0 from public.offers where key = 'mcc_full';`;
  it("start at midnight in New York", async () => {
    expect((await h.db.query("select public.founding_ends() = '2027-03-31T04:00:00Z' as ok")).rows[0].ok).toBe(true);
  });
  it("are the approved ones, and so is the price of each item", async () => {
    const rows = await server((q) => q(`select key, public.offer_current_price_cents(o) / 100 as usd from public.offers o where key like 'mcc_%'`), passed);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.usd]))).toEqual({ mcc_starter: 5000, mcc_full: 10000, mcc_upgrade: 5000 });
    const { rows: items } = await h.db.query(`select o.key, array_agg((i ->> 'cents')::int / 100 order by n) as usd
      from public.offers o, jsonb_array_elements(private.item_prices(o.id, o.list_price_cents)) with ordinality x (i, n) where o.key like 'mcc_%' group by 1`);
    expect(Object.fromEntries(items.map((r) => [r.key, r.usd]))).toEqual({
      mcc_starter: [1000, 2500, 1000, 500], mcc_full: [1500, 5500, 2000, 1000], mcc_upgrade: [500, 3000, 1000, 500] });
  });
  it("a proposal at the founding price is good until that day and can't be signed after it", async () => {
    // The rules about who may move a proposal are tested elsewhere: only this trigger runs here.
    const alone = "alter table public.quotes disable trigger user; alter table public.quotes enable trigger zz_founding_price;";
    const run = (setup: string) => h.as("server", "aal2", async (q) => q(`select valid_until::text as d, status from public.quotes where id = '${QUOTE}'`), setup);
    const sent = `update public.quotes set status = 'approved' where id = '${QUOTE}'; update public.quotes set status = 'sent' where id = '${QUOTE}';`;
    expect(await run(quoteAt("now()") + alone + sent)).toEqual([{ d: "2027-03-31", status: "sent" }]);
    expect(await fails(run(quoteAt("now() - interval '1 day'") + alone + sent + passed + `update public.quotes set status = 'accepted' where id = '${QUOTE}';`))).toMatch(/has expired/);
  });
});

describe.skipIf(!ADMIN_URL)("placing an order", () => {
  it("only the server may, and only for the visitor's own chat", async () => {
    for (const who of ["anon", "lead", "ownerA", "admin", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(place(q)))).toMatch(/permission denied/);
    }
    expect(await server((q) => fails(place(q, { user: U.ownerA })), chat + signature)).toMatch(/Not this visitor/);
  });

  it("makes one proposal of several lines at catalog prices, with the proof", async () => {
    const out = await server(async (q) => {
      const r = await place(q);
      return {
        r,
        quote: await one(q, `select status, total_cents::int as total, deposit_percent, timeline, allow_pay_in_full,
                                    countersignature_id is not null as signed,
                                    not_included, confirmations, sign_note from public.quotes where id = $1`, [QUOTE]),
        items: await q("select o.key, i.quantity from public.quote_items i join public.offers o on o.id = i.offer_id where i.quote_id = $1 order by i.position", [QUOTE]),
        proof: await one(q, "select lines, total_cents::int as total, buyer_email, ip, channel from public.orders"),
        chat: await one(q, "select org_id from public.intake_sessions where id = $1", [SESSION]),
      };
    }, chat + signature);
    expect(out.r).toMatchObject({ status: "placed", quote_id: QUOTE, total_cents: 275000, fresh: true });
    expect(out.quote).toEqual({ status: "sent", total: 275000, deposit_percent: 50, timeline: "Soon", allow_pay_in_full: true, signed: false,
      not_included: "Travel", confirmations: BOXES, sign_note: "Signed after payment." });
    expect(out.items).toEqual([{ key: "fiber_form_replies", quantity: 1 }, { key: "software_old_data", quantity: 1 }]);
    expect(out.proof).toEqual({ total: 275000, buyer_email: "new.person@example.test", ip: "1.2.3.4", channel: "website",
      lines: [{ offer: "fiber_form_replies", name: "AI Fiber: drafted replies to website forms", quantity: 1, unit_cents: 200000 }, { offer: "software_old_data", name: expect.any(String), quantity: 1, unit_cents: 75000 }] });
    expect(out.chat.org_id).toBe(out.r.org_id);
  });

  it("a package shows the price of each part, adding up to what is charged, and its bots are kept", async () => {
    const out = await server(async (q) => {
      await place(q, { lines: [{ offer: "mcc_full", quantity: 1 }], total_cents: 500000, bots: [{ name: "Inbox Sorter", description: "Sorts" }] });
      return { item: await one(q, "select price_items from public.quote_items where quote_id = $1", [QUOTE]), o: await one(q, "select bots, price_list_version from public.orders") };
    }, chat + signature);
    expect(out.item.price_items).toEqual([{ name: "Planning and workspace setup", cents: 75000 }, { name: "AI agent bots", cents: 275000 },
      { name: "Skills, routines and testing", cents: 100000 }, { name: "Walkthrough and handoff", cents: 50000 }]);
    expect(out.o).toEqual({ bots: [{ name: "Inbox Sorter", description: "Sorts" }], price_list_version: expect.stringMatching(/./) });
  });

  it("another total than they saw is not placed", async () => {
    const out = await server(async (q) => ({ r: await place(q, { total_cents: 100 }), n: await q("select id from public.orders") }), chat + signature);
    expect(out).toEqual({ r: { status: "changed" }, n: [] });
  });

  it("refuses what may not be bought this way", async () => {
    const out = await server(async (q) => ({
      session: await refused(q, () => place(q, { lines: [{ offer: "clarity_remote", quantity: 1 }], total_cents: 150000 })),
      care: await refused(q, () => place(q, { lines: [{ offer: "care_support", quantity: 1 }], total_cents: 25000 })),
      many: await refused(q, () => place(q, { lines: [{ offer: "software_more_screens", quantity: 3 }], total_cents: 750000 })),
      twice: await refused(q, () => place(q, { lines: [{ offer: "ai_setup", quantity: 1 }, { offer: "ai_setup", quantity: 1 }], total_cents: 50000 })),
      big: await refused(q, () => place(q, { lines: [{ offer: "software_job_tracker", quantity: 1 }, { offer: "software_client_portal", quantity: 1 }, { offer: "fiber_web_leads", quantity: 1 }], total_cents: 1600000 })),
      undescribed: await refused(q, () => place(q, { lines: [{ offer: "fiber_standard", quantity: 1 }], total_cents: 200000 })),
      noBots: await refused(q, () => place(q, { lines: [{ offer: "mcc_starter", quantity: 1 }], total_cents: 250000 })),
      sixBots: await refused(q, () => place(q, { lines: [{ offer: "mcc_starter", quantity: 1 }], total_cents: 250000, bots: Array.from({ length: 6 }, (_, i) => ({ name: `B${i}`, description: "x" })) })),
      box: await refused(q, () => place(q, {}, { words: { confirmations: [] } })),
      buyer: await refused(q, () => place(q, {}, { buyer: { ...BUYER, entity: "" } })),
      company: await refused(q, () => place(q, { org: ORG.A })),
    }), chat + signature);
    for (const k of ["session", "care", "many", "twice", "undescribed"] as const) expect(out[k]).toMatch(/cannot be ordered online/);
    for (const k of ["noBots", "sixBots"] as const) expect(out[k]).toMatch(/bots/i);
    expect(out.big).toMatch(/goes to the team first/);
    expect(out.box).toMatch(/confirmations/);
    expect(out.buyer).toMatch(/buyer's details/);
    expect(out.company).toMatch(/Not allowed/);
  });

  it("the same order again is the same proposal with a second proof; another one replaces it", async () => {
    const out = await server(async (q) => {
      await place(q);
      const again = await place(q, {}, { quote: QUOTE2, hash: "e" });
      const other = await place(q, { lines: [{ offer: "fiber_web_leads", quantity: 1 }], total_cents: 100000 }, { quote: QUOTE2, hash: "e" });
      return { again, other, old: await one(q, "select status from public.quotes where id = $1", [QUOTE]), n: (await q("select id from public.orders")).length };
    }, chat + signature);
    expect(out.again).toMatchObject({ quote_id: QUOTE, fresh: false });
    expect(out.other).toMatchObject({ quote_id: QUOTE2, fresh: true });
    expect(out).toMatchObject({ old: { status: "void" }, n: 3 });
  });

  it("a customer orders for their own company, and both orders stay open", async () => {
    const mine = { channel: "portal", session: null, org: ORG.A, user: U.ownerA };
    const out = await server(async (q) => {
      const a = await place(q, mine);
      const b = await place(q, { ...mine, lines: [{ offer: "fiber_web_leads", quantity: 1 }], total_cents: 100000 }, { quote: QUOTE2, hash: "e" });
      return { a, b, open: (await q("select id from public.quotes where id = any($1) and status = 'sent'", [[QUOTE, QUOTE2]])).length };
    }, signature);
    expect(out.a).toMatchObject({ org_id: ORG.A, fresh: true });
    expect(out.open).toBe(2);
  });

  it("an order the team prices first makes no proposal and no company, only the request", async () => {
    const out = await server(async (q) => {
      const r = await place(q, { kind: "needs_price", unlisted: ["a drone"], reasons: ["unlisted"] }, { buyer: { name: "New Person", email: BUYER.email } });
      return { r, quotes: await q("select id from public.quotes where id = $1", [QUOTE]), o: await one(q, "select kind, unlisted from public.orders"),
        chat: await one(q, "select org_id, contact_email from public.intake_sessions where id = $1", [SESSION]) };
    }, chat);
    expect(out.r).toMatchObject({ status: "needs_price", quote_id: null, org_id: null });
    expect(out).toMatchObject({ quotes: [], o: { kind: "needs_price", unlisted: ["a drone"] }, chat: { org_id: null, contact_email: "new.person@example.test" } });
  });

  it("data retention: an order goes with its agreement, or with the chat of a visitor we don't know", async () => {
    const left = (setup: (q: Query) => Promise<unknown>, remove: string) => server(async (q) => {
      await setup(q);
      await q("reset role"); // as the nightly job does it, from inside the database
      await q("select set_config('app.retention_delete', 'on', true)");
      await q(remove);
      return (await q("select id from public.orders")).length;
    }, chat + signature);
    const asked = (q: Query) => place(q, { kind: "needs_price", unlisted: ["a drone"], reasons: ["unlisted"] }, { buyer: { name: "New Person", email: BUYER.email } });
    expect(await left(asked, "delete from public.intake_sessions")).toBe(0);
    expect(await left((q) => place(q), "delete from public.intake_sessions")).toBe(1);
    expect(await left((q) => place(q), `delete from public.quotes where id = '${QUOTE}'`)).toBe(0);
  });
});

// An order up to a given point: placed, signed by the customer, and paid.
const CONTRACT = "53000000-0000-4000-8000-000000000005";
const accepted = `
  alter table public.quotes disable trigger user;
  insert into public.quotes (id, org_id, status, title, source, total_cents, deposit_percent, signer_name, signer_email, client_legal_name, confirmations, sent_at)
    values ('${QUOTE}', '${ORG.A}', 'accepted', 'Order', 'buy_online', 275000, 50, 'Ann', 'ann@example.com', 'A LLC', '${JSON.stringify(BOXES)}', now());
  alter table public.quotes enable trigger user;
  insert into public.contracts (id, org_id, quote_id, template_id, template_key, template_version, title, body, sha256, status, signed_at)
    select '${CONTRACT}', '${ORG.A}', '${QUOTE}', id, key, version, 'T', 'B', repeat('a', 64), 'signed', now()
      from public.contract_templates where key = 'miodio_proposal' and status = 'active' limit 1;
  insert into public.orders (id, org_id, channel, kind, lines, total_cents, buyer_name, buyer_email, quote_id)
    values ('${QUOTE2}', '${ORG.A}', 'website', 'placed', '[]', 275000, 'Ann', 'ann@example.com', '${QUOTE}');`;
const payment = (status: string) => `
  insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, paid_at, stripe_checkout_session_id)
    values ('${QUOTE}', '${ORG.A}', 'deposit', 'ach', 137500, 137500, '${status}', ${status === "paid" ? "now()" : "null"}, 'cs_${status}');`;
// Signing by itself: Rob accepted the written authorization, and the switch is on.
const on = `update public.settings set value = '{"autoSign": true}' where key = 'orders';`;
const auto = `insert into public.countersignatures (image_png, sha256, adoption_text, authorization_version, adopted_at)
  values ('data:image/png;base64,AAAA', '${"c".repeat(64)}', 'The written authorization.', '2027-01-02', now() + interval '1 second'); ${on}`;
const state = (q: Query) => one(q, "select countersigned_at is not null as signed, cancelled_at is not null as cancelled from public.quotes where id = $1", [QUOTE]);

describe.skipIf(!ADMIN_URL)("MioDio's signature", () => {
  const paid = (setup: string) => server(async (q) => ({ r: (await one(q, "select public.order_paid($1) as r", [QUOTE])).r, ...(await state(q)) }), setup);

  it("waits for a person until signing by itself is turned on", async () => {
    expect(await paid(accepted + payment("paid") + signature)).toMatchObject({ r: { status: "waiting", order_id: QUOTE2, org_id: ORG.A }, signed: false });
  });
  it("is added by itself once that is on, but only after the payment cleared", async () => {
    expect(await paid(accepted + payment("paid") + signature + auto)).toMatchObject({ r: { status: "signed", contract_id: CONTRACT }, signed: true });
    for (const s of ["open", "processing", "failed"]) {
      expect(await paid(accepted + payment(s) + signature + auto)).toMatchObject({ r: { status: "none" }, signed: false });
    }
    // The switch alone is not enough, and neither is an authorization that was taken back.
    expect(await paid(accepted + payment("paid") + signature + on)).toMatchObject({ r: { status: "waiting" }, signed: false });
    expect(await paid(accepted + payment("paid") + signature + auto + "insert into public.countersignature_revocations (countersignature_id) select public.countersignature_in_use();"))
      .toMatchObject({ r: { status: "waiting" }, signed: false });
    // No adopted signature: the order waits, and nothing breaks.
    expect(await paid(accepted + payment("paid") + on)).toMatchObject({ r: { status: "waiting" }, signed: false });
  });
  it("a second message about the same payment changes nothing", async () => {
    const out = await server(async (q) => {
      await q("select public.order_paid($1)", [QUOTE]);
      return (await one(q, "select public.order_paid($1) as r", [QUOTE])).r;
    }, accepted + payment("paid") + signature + auto);
    expect(out).toEqual({ status: "none" });
  });
  it("the team adds it to a paid order; a customer can't, and not before the payment", async () => {
    const sign = (who: Parameters<typeof h.as>[0], setup: string) =>
      h.as(who, "aal2", async (q) => ({ id: (await one(q, "select public.order_sign($1) as id", [QUOTE])).id, ...(await state(q)) }), setup);
    expect(await sign("admin", accepted + payment("paid") + signature)).toMatchObject({ id: CONTRACT, signed: true });
    expect(await fails(sign("ownerA", accepted + payment("paid") + signature))).toMatch(/Not allowed/);
    expect(await fails(sign("admin", accepted + payment("processing") + signature))).toMatch(/after its first payment/);
    expect(await fails(sign("admin", accepted + payment("paid")))).toMatch(/Adopt/);
  });
  it("only the server hears about payments", async () => {
    for (const who of ["ownerA", "super1"] as const) expect(await h.as(who, "aal2", (q) => fails(q("select public.order_paid($1)", [QUOTE])))).toMatch(/permission denied/);
  });
});

describe.skipIf(!ADMIN_URL)("cancelling an order", () => {
  const cancel = (who: Parameters<typeof h.as>[0], setup: string) =>
    h.as(who, "aal2", async (q) => ({ r: (await one(q, "select public.order_cancel($1) as r", [QUOTE])).r, ...(await state(q)) }), setup);

  it("closes open payment pages, and can run again to finish a refund", async () => {
    const out = await h.as("super1", "aal2", async (q) => {
      const first = (await one(q, "select public.order_cancel($1) as r", [QUOTE])).r;
      return { first, again: (await one(q, "select public.order_cancel($1) as r", [QUOTE])).r, ...(await state(q)) };
    }, accepted + payment("open"));
    expect(out).toMatchObject({ first: { fresh: true, checkouts: ["cs_open"], payments: [] }, again: { fresh: false, checkouts: ["cs_open"] }, cancelled: true });
  });
  it("a cancelled order is not signed afterwards", async () => {
    const out = await server((q) => one(q, "select public.order_paid($1) as r", [QUOTE]), accepted + payment("paid") + signature + auto
      + `alter table public.quotes disable trigger user; update public.quotes set cancelled_at = now() where id = '${QUOTE}'; alter table public.quotes enable trigger user;`);
    expect(out.r).toEqual({ status: "none" });
  });
  it("waits while a bank payment clears, and a customer can't", async () => {
    expect(await fails(cancel("super1", accepted + payment("processing")))).toMatch(/still clearing/);
    expect(await fails(cancel("ownerA", accepted + payment("paid")))).toMatch(/Not allowed/);
  });
  it("the team's order list can read where each order is", async () => {
    const rows = await h.as("admin", "aal2", (q) => q(`select q.countersigned_at, q.cancelled_at, p.status, s.checks from public.quotes q
      join public.proposal_payments p on p.quote_id = q.id left join public.contracts c on c.quote_id = q.id
      left join public.signatures s on s.contract_id = c.id where q.id = $1`, [QUOTE]), accepted + payment("paid"));
    expect(rows).toHaveLength(1);
  });
});

describe.skipIf(!ADMIN_URL)("the proof", () => {
  const made = `insert into public.orders (id, org_id, channel, kind, lines, total_cents, buyer_name, buyer_email, ip)
    values ('${QUOTE}', '${ORG.A}', 'portal', 'placed', '[]', 5, 'A', 'a@example.test', '1.2.3.4');`;
  it("never changes, not even by the server's owner", async () => {
    await h.db.query("begin");
    await h.db.query(made);
    await expect(h.db.query(`update public.orders set buyer_name = 'Other'`)).rejects.toThrow(/never changes/);
    await h.db.query("rollback");
  });
  it("is read by that company and the team, without the address; nobody else", async () => {
    const see = (who: Parameters<typeof h.as>[0]) => h.as(who, "aal2", (q) => q("select id from public.orders"), made);
    expect(await see("ownerA")).toHaveLength(1);
    expect(await see("admin")).toHaveLength(1);
    expect(await see("ownerB")).toHaveLength(0);
    expect(await h.as("ownerA", "aal2", (q) => fails(q("select ip from public.orders")), made)).toMatch(/permission denied/);
    expect(await h.as("ownerA", "aal2", (q) => fails(q("delete from public.orders")), made)).toMatch(/permission denied/);
  });
  it("the team marks it as checked; a customer can't", async () => {
    const mark = (who: Parameters<typeof h.as>[0]) => h.as(who, "aal2", (q) => one(q, "select public.order_reviewed($1) as r", [QUOTE]), made);
    expect(await mark("admin")).toEqual({ r: true });
    expect(await fails(mark("ownerA"))).toMatch(/Not allowed/);
  });
});
