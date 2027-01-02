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
const WAIVER = "I skip the free call for now.";
let KEY = "";
const order = { channel: "website", kind: "placed", session: SESSION, user: VISITOR, title: "AI Fiber, Standard and more", waiver: WAIVER, ip: "1.2.3.4",
  lines: [{ offer: "fiber_extra_app", quantity: 2 }, { offer: "fiber_standard", quantity: 1 }], total_cents: 275000 };
const place = (q: Query, change: object = {}, { buyer = BUYER as object, quote = QUOTE, hash = "d" } = {}) =>
  one(q, "select public.order_place($1, $2, $3, $4, $5) as r", [JSON.stringify({ ...order, ...change }), JSON.stringify(buyer),
    JSON.stringify({ purpose: "Build it.", deliverables: "Things", timeline: "Soon" }), quote,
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
      software_small_app: 10000, software_client_portal: 5000, software_dashboard: 2500, software_quotes_invoices: 3500, software_booking: 3500,
      software_ai_assistant: 4000, software_team_roles: 2500, software_extra_app: 1000, software_more_screens: 2500, software_old_data: 750,
      support_small_change: 250, care_support: 250, care_checkup: 500, care_managed: 1500,
    });
    expect(rows.filter((r) => !r.key.startsWith("care_")).every((r) => r.half === 50)).toBe(true);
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
        quote: await one(q, `select status, total_cents::int as total, deposit_percent, timeline, contract_template_key as template, allow_pay_in_full,
                                    countersignature_id is not null as signed from public.quotes where id = $1`, [QUOTE]),
        items: await q("select o.key, i.quantity from public.quote_items i join public.offers o on o.id = i.offer_id where i.quote_id = $1 order by i.position", [QUOTE]),
        proof: await one(q, "select lines, total_cents::int as total, waiver_text, agreed_at is not null as agreed, buyer_email, ip, channel from public.orders"),
        chat: await one(q, "select org_id from public.intake_sessions where id = $1", [SESSION]),
      };
    }, chat + signature);
    expect(out.r).toMatchObject({ status: "placed", quote_id: QUOTE, total_cents: 275000, fresh: true });
    expect(out.quote).toEqual({ status: "sent", total: 275000, deposit_percent: 50, timeline: "Soon", template: "services_general", allow_pay_in_full: true, signed: true });
    expect(out.items).toEqual([{ key: "fiber_standard", quantity: 1 }, { key: "fiber_extra_app", quantity: 2 }]);
    expect(out.proof).toEqual({ total: 275000, waiver_text: WAIVER, agreed: true, buyer_email: "new.person@example.test", ip: "1.2.3.4", channel: "website",
      lines: [{ offer: "fiber_standard", name: "AI Fiber, Standard", quantity: 1, unit_cents: 200000 }, { offer: "fiber_extra_app", name: "Extra app on a Fiber", quantity: 2, unit_cents: 37500 }] });
    expect(out.chat.org_id).toBe(out.r.org_id);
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
      big: await refused(q, () => place(q, { lines: [{ offer: "fiber_advanced", quantity: 4 }], total_cents: 1800000 })),
      box: await refused(q, () => place(q, { waiver: " " })),
      buyer: await refused(q, () => place(q, {}, { buyer: { ...BUYER, entity: "" } })),
      company: await refused(q, () => place(q, { org: ORG.A })),
    }), chat + signature);
    for (const k of ["session", "care", "many", "twice"] as const) expect(out[k]).toMatch(/cannot be ordered online/);
    expect(out.big).toMatch(/goes to the team first/);
    expect(out.box).toMatch(/not ticked/);
    expect(out.buyer).toMatch(/buyer's details/);
    expect(out.company).toMatch(/Not allowed/);
  });

  it("the same order again is the same proposal with a second proof; another one replaces it", async () => {
    const out = await server(async (q) => {
      await place(q);
      const again = await place(q, {}, { quote: QUOTE2, hash: "e" });
      const other = await place(q, { lines: [{ offer: "fiber_simple", quantity: 1 }], total_cents: 100000 }, { quote: QUOTE2, hash: "e" });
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
      const b = await place(q, { ...mine, lines: [{ offer: "fiber_simple", quantity: 1 }], total_cents: 100000 }, { quote: QUOTE2, hash: "e" });
      return { a, b, open: (await q("select id from public.quotes where id = any($1) and status = 'sent'", [[QUOTE, QUOTE2]])).length };
    }, signature);
    expect(out.a).toMatchObject({ org_id: ORG.A, fresh: true });
    expect(out.open).toBe(2);
  });

  it("an order the team prices first makes no proposal and no company, only the request", async () => {
    const out = await server(async (q) => {
      const r = await place(q, { kind: "needs_price", waiver: null, unlisted: ["a drone"], reasons: ["unlisted"] }, { buyer: { name: "New Person", email: BUYER.email } });
      return { r, quotes: await q("select id from public.quotes where id = $1", [QUOTE]), o: await one(q, "select kind, unlisted, waiver_text from public.orders"),
        chat: await one(q, "select org_id, contact_email from public.intake_sessions where id = $1", [SESSION]) };
    }, chat);
    expect(out.r).toMatchObject({ status: "needs_price", quote_id: null, org_id: null });
    expect(out).toMatchObject({ quotes: [], o: { kind: "needs_price", unlisted: ["a drone"], waiver_text: null }, chat: { org_id: null, contact_email: "new.person@example.test" } });
  });
});

describe.skipIf(!ADMIN_URL)("the proof", () => {
  const made = `insert into public.orders (id, org_id, channel, kind, lines, total_cents, buyer_name, buyer_email, waiver_text, agreed_at, ip)
    values ('${QUOTE}', '${ORG.A}', 'portal', 'placed', '[]', 5, 'A', 'a@example.test', 'Yes', now(), '1.2.3.4');`;
  it("never changes, not even by the server's owner", async () => {
    await h.db.query("begin");
    await h.db.query(made);
    await expect(h.db.query(`update public.orders set waiver_text = 'Other'`)).rejects.toThrow(/never changes/);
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
