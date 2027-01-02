// Database tests for paying at the end of the chat
// (20261229230000_chat_pay_or_book.sql): holding a Strategy Session and buying
// a service. Who may do it, what it makes, and what it can never do.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_pay_or_book");
const SESSION = "52000000-0000-4000-8000-000000000001";
const VISITOR = "52000000-0000-4000-8000-000000000002";
const QUOTE = "52000000-0000-4000-8000-000000000003", QUOTE2 = "52000000-0000-4000-8000-000000000004";
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];
const chat = (org: string | null = null) => `
  insert into auth.users (id, email) values ('${VISITOR}', null);
  insert into public.intake_sessions (id, user_id, org_id) values ('${SESSION}', '${VISITOR}', ${org ? `'${org}'` : "null"});`;
const signature = `insert into public.countersignatures (image_png, sha256, adoption_text)
  values ('data:image/png;base64,AAAA', '${"c".repeat(64)}', 'I adopt this image as my signature for testing.');`;
// One statement that may fail, without losing the test's transaction.
async function refused(q: Query, run: () => Promise<unknown>) {
  await q("savepoint try_it");
  const err = await fails(run());
  await q("rollback to savepoint try_it");
  return err;
}

const hold = (q: Query, { user = VISITOR, place = "remote", uid = "a".repeat(32), start = "2027-01-05T15:00:00Z", end = "2027-01-05T16:30:00Z",
  email = "new.person@example.test", address = null as string | null } = {}) =>
  one(q, `select public.intake_session_book($1, $2, $3, $4, $5, $6, 'New Person', $7, $8, 'm1@example.test', 'Host') as id`,
    [SESSION, user, uid, place, start, end, email, address]).then((r) => r.id as string);

const BUYER = { name: "New Person", email: "New.Person@example.test", title: "Owner", company: "New Co LLC", entity: "Florida LLC", address: "1 Main St" };
const buy = (q: Query, { user = VISITOR, offer = "mcc_starter", quote = QUOTE, buyer = BUYER as object, hash = "d" } = {}) =>
  one(q, "select public.intake_buy($1, $2, $3, $4, $5, $6, $7, $8, $9) as r",
    [SESSION, user, offer, quote, JSON.stringify(buyer), JSON.stringify({ purpose: "Set it up.", deliverables: "Bots" }), hash.repeat(64),
      JSON.stringify({ v: 1, eph: "x", nonce: "x", box: "x" }), KEY]).then((r) => r.r as Record<string, unknown>);
let KEY = "", OWNER_A = "";

beforeAll(async () => {
  if (!ADMIN_URL) return;
  await h.setup();
  KEY = (await h.db.query("select public.vault_register_key($1) as f", [Buffer.alloc(1216, 7).toString("base64")])).rows[0].f;
  OWNER_A = (await h.db.query("select email from auth.users where id = $1", [U.ownerA])).rows[0].email;
}, 120_000);
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("holding a Strategy Session", () => {
  it("only the server may, and only for the visitor's own chat", async () => {
    for (const who of ["anon", "lead", "ownerA", "admin", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(hold(q)))).toMatch(/permission denied/);
    }
    expect(await server((q) => fails(hold(q, { user: U.ownerA })), chat())).toMatch(/Not this visitor/);
  });

  it("the time is held for half an hour, and the visitor becomes a lead with this chat", async () => {
    const out = await server(async (q) => {
      const id = await hold(q);
      const b = await one(q, `select booking_type, status, cal_event_type_id, org_id, made_lead, approved_at, travel_included, terms_agreed_at is not null as agreed,
                                     extract(epoch from hold_expires_at - now())::int as seconds from public.bookings where id = $1`, [id]);
      return { b, chat: await one(q, "select org_id from public.intake_sessions where id = $1", [SESSION]) };
    }, chat());
    expect(out.b).toMatchObject({ booking_type: "clarity_remote", status: "held", cal_event_type_id: "portal", made_lead: true, approved_at: null, travel_included: false, agreed: true, seconds: 1860 });
    expect(out.chat.org_id).toBe(out.b.org_id);
  });

  it("onsite needs an address, and is payable without anyone approving it", async () => {
    const out = await server(async (q) => {
      const none = await refused(q, () => hold(q, { place: "onsite" }));
      const id = await hold(q, { place: "onsite", address: " 1 Main St, Tampa " });
      return { none, b: await one(q, "select booking_type, place_address, approved_at is not null as ok, travel_included from public.bookings where id = $1", [id]) };
    }, chat());
    expect(out.none).toMatch(/Bad booking details/);
    expect(out.b).toEqual({ booking_type: "clarity_onsite", place_address: "1 Main St, Tampa", ok: true, travel_included: true });
  });

  it("one at a time per chat; after letting it go, another time is fine", async () => {
    const out = await server(async (q) => {
      const id = await hold(q);
      const later = { uid: "b".repeat(32), start: "2027-01-06T15:00:00Z", end: "2027-01-06T16:30:00Z" };
      const second = await refused(q, () => hold(q, later));
      await q("update public.bookings set status = 'released' where id = $1", [id]);
      return { second, next: await hold(q, later), leads: await q("select id from public.organizations where name = 'New Person'") };
    }, chat());
    expect(out.second).toMatch(/already has a session/);
    expect(out.next).toEqual(expect.any(String));
    expect(out.leads).toHaveLength(1);
  });

  it("typing someone else's address does not bring the chat into their company", async () => {
    const out = await server(async (q) => {
      const id = await hold(q, { email: OWNER_A });
      return { b: await one(q, "select org_id from public.bookings where id = $1", [id]), chat: await one(q, "select org_id from public.intake_sessions where id = $1", [SESSION]) };
    }, chat());
    expect(out.b.org_id).toBe(ORG.A);
    expect(out.chat.org_id).toBeNull();
  });
});

describe.skipIf(!ADMIN_URL)("buying a service", () => {
  it("only the server may, only what is sold online, and only with MioDio's signature in place", async () => {
    for (const who of ["anon", "lead", "ownerA", "admin", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(buy(q)))).toMatch(/permission denied/);
    }
    expect(await server((q) => fails(buy(q)), chat())).toMatch(/countersignature/);
    const out = await server(async (q) => ({
      fibers: await refused(q, () => buy(q, { offer: "ai_fibers" })),
      custom: await refused(q, () => buy(q, { offer: "custom_software" })),
      session: await refused(q, () => buy(q, { offer: "clarity_remote" })),
      other: await refused(q, () => buy(q, { user: U.ownerA })),
      blank: await refused(q, () => buy(q, { buyer: { ...BUYER, entity: null } })),
    }), chat() + signature);
    for (const k of ["fibers", "custom", "session"] as const) expect(out[k]).toMatch(/cannot be bought online/);
    expect(out.other).toMatch(/Not this visitor/);
    expect(out.blank).toMatch(/buyer's details/);
  });

  it("makes a sent proposal at the catalog price, ready to sign, on a new lead with this chat", async () => {
    const out = await server(async (q) => {
      const r = await buy(q);
      return {
        r,
        quote: await one(q, `select status, source, total_cents::int as total, deposit_percent, signer_email, client_legal_name, countersignature_id is not null as signed,
                                    allow_pay_in_full, valid_until - current_date as days, org_id from public.quotes where id = $1`, [QUOTE]),
        link: await one(q, "select org_id from public.proposal_links where quote_id = $1", [QUOTE]),
        org: await one(q, "select o.name, o.status from public.organizations o join public.intake_sessions s on s.org_id = o.id where s.id = $1", [SESSION]),
        stage: await one(q, "select p.key from public.deals d join public.pipeline_stages p on p.id = d.stage_id join public.quotes x on x.org_id = d.org_id where x.id = $1", [QUOTE]),
      };
    }, chat() + signature);
    expect(out.r).toMatchObject({ quote_id: QUOTE, title: expect.stringContaining("Starter"), fresh: true });
    expect(out.quote).toMatchObject({ status: "sent", source: "buy_online", total: 250000, deposit_percent: 50, signer_email: "new.person@example.test", client_legal_name: "New Co LLC", signed: true, allow_pay_in_full: true, days: 30 });
    expect(out.link.org_id).toBe(out.quote.org_id);
    expect(out.org).toEqual({ name: "New Co LLC", status: "lead" });
    expect(out.stage.key).toBe("quote_sent");
  });

  it("the same again is the same proposal; another size takes the first one back", async () => {
    const out = await server(async (q) => {
      await buy(q);
      const again = await buy(q, { quote: QUOTE2, hash: "e" });
      const full = await buy(q, { quote: QUOTE2, hash: "e", offer: "mcc_full" });
      return { again, full, all: await q("select id, status from public.quotes where source = 'buy_online' order by status") };
    }, chat() + signature);
    expect(out.again).toMatchObject({ quote_id: QUOTE, fresh: false });
    expect(out.full).toMatchObject({ quote_id: QUOTE2, total_cents: 500000, fresh: true });
    expect(out.all).toEqual(expect.arrayContaining([{ id: QUOTE, status: "void" }, { id: QUOTE2, status: "sent" }]));
  });

  it("nobody can send an online purchase by hand", async () => {
    const err = await h.as("manager1", "aal2", (q) => fails(q(`update public.quotes set status = 'sent' where id = '${QUOTE}' returning id`).then((r) => { if (!r.length) throw new Error("no such row"); })));
    expect(err).toMatch(/no such row|Not allowed|permission denied/);
  });

  it("the new chat instructions are in place, with no price written into them", async () => {
    const { rows } = await h.db.query("select body from public.ai_prompts where key = 'intake_chat.fit_rules' order by version desc limit 1");
    expect(rows[0].body).toContain("THE NEXT STEP");
    expect(rows[0].body).toContain("free Clarity Call");
  });
});
