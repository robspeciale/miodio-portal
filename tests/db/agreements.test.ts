// Database tests for migration 20261212101000_quotes_contracts_signatures.sql:
// who reads and writes contract templates, quotes and their lines,
// contracts, signatures and the signing trail; the quote status rules
// (only admins approve and send, no approval with an unpriced quoted line,
// no AI price on a quoted line); the frozen contract text; the never-edited
// signature tables; signing by the Owner only; and buying online.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";
import { CLIENT_IP_HEADER, signClientIp } from "../../src/lib/supabase/client-ip";

const h = createHarness("portal_test_agreements_core");
const as = h.as;

const id = (n: number) => `ae000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const QA = id(1);   // an accepted quote of client A (one MCC Full line)
const CA = id(2);   // its contract, waiting for a signature
const QB = id(3);   // a sent quote of client B
const KEY = "test-key-0123456789abcdef0123456789abcdef";
const BODY = "The frozen agreement text for client A.";

// Arranges the sample quotes and contract as the database owner. The quote
// guard is switched off for this setup transaction only, so the rows can be
// placed straight in the state each test needs.
const seed = `
  alter table public.quotes disable trigger quote_guard;
  insert into public.quotes (id, org_id, status, title, contract_template_key, sent_at, accepted_at)
    values ('${QA}', '${ORG.A}', 'accepted', 'Quote A', 'services_general', now(), now()),
           ('${QB}', '${ORG.B}', 'sent', 'Quote B', 'services_general', now(), null);
  alter table public.quote_items disable trigger quote_item_guard;
  insert into public.quote_items (org_id, quote_id, offer_id, pricing, unit_price_cents)
    select '${ORG.A}', '${QA}', id, 'listed', 500000 from public.offers where key = 'mcc_full';
  alter table public.quote_items enable trigger quote_item_guard;
  alter table public.quotes enable trigger quote_guard;
  insert into public.contracts (id, org_id, quote_id, template_id, template_key, template_version, title, body, sha256)
    select '${CA}', '${ORG.A}', '${QA}', t.id, t.key, t.version, 'Agreement', '${BODY}',
           encode(sha256(convert_to('${BODY}', 'UTF8')), 'hex')
      from public.contract_templates t where t.key = 'services_general' and t.status = 'active';
  insert into vault.decrypted_secrets (name, decrypted_secret) values ('portal_client_ip_key', '${KEY}');
`;

// Runs a statement that should fail, inside a savepoint, so the test's
// transaction can go on afterwards. Returns the error message.
async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

// A draft quote of client A with one quoted line (AI Fibers, no price) and
// one listed line (MCC Starter), made by the assigned manager.
async function draftQuote(q: Query): Promise<string> {
  const [row] = await q(`insert into public.quotes (org_id, title) values ('${ORG.A}', 'New work') returning id`);
  await q(`insert into public.quote_items (org_id, quote_id, offer_id, position)
           select '${ORG.A}', '${row.id}', id, sort_order from public.offers where key in ('ai_fibers', 'mcc_starter')`);
  return row.id as string;
}

describe.skipIf(!ADMIN_URL)("quotes, agreements and e-signature", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  describe("contract templates", () => {
    it("the team reads them; clients and leads do not", async () => {
      expect((await as("manager1", "aal2", (q) => q("select key from public.contract_templates"))).length).toBe(3);
      expect(await as("ownerA", "aal1", (q) => q("select key from public.contract_templates"))).toEqual([]);
      expect(await as("lead", "aal1", (q) => q("select key from public.contract_templates"))).toEqual([]);
      expect(await as("admin", "aal1", (q) => q("select key from public.contract_templates"))).toEqual([]);
    });

    it("both starting agreements are active and marked as drafts for the attorney", async () => {
      const rows = await as("admin", "aal2", (q) =>
        q("select key, title from public.contract_templates where status = 'active' order by key"));
      // miodio_proposal (the one-link Proposal + NDA + Terms record) is added
      // by 20261213132000; its wording lives in proposal-docs.ts, not here.
      expect(rows.map((r) => r.key)).toEqual(["mcc_standard", "miodio_proposal", "services_general"]);
      for (const r of rows.filter((r) => r.key !== "miodio_proposal")) expect(r.title).toMatch(/DRAFT/);
    });

    it("only content.manage adds a version; it starts as a numbered draft", async () => {
      const added = await as("admin", "aal2", (q) =>
        q("insert into public.contract_templates (key, title, body) values ('mcc_standard', 'v2', 'Hi {{client_company}}') returning version, status"));
      expect(added).toEqual([{ version: 2, status: "draft" }]);
      const manager = await as("manager1", "aal2", (q) =>
        fails(q("insert into public.contract_templates (key, title, body) values ('mcc_standard', 'v2', 'x')")));
      expect(manager).toMatch(/row-level security/);
    });

    it("a version in use is never edited; activating a new one retires it", async () => {
      const err = await as("super1", "aal2", (q) =>
        fails(q("update public.contract_templates set body = 'changed' where key = 'mcc_standard' and status = 'active'")));
      expect(err).toMatch(/new version/);
      const states = await as("super1", "aal2", async (q) => {
        await q("insert into public.contract_templates (key, title, body) values ('mcc_standard', 'v2', 'New')");
        await q("update public.contract_templates set status = 'active' where key = 'mcc_standard' and version = 2");
        return q("select version, status from public.contract_templates where key = 'mcc_standard' order by version");
      });
      expect(states).toEqual([{ version: 1, status: "retired" }, { version: 2, status: "active" }]);
    });
  });

  describe("quotes", () => {
    it("the assigned manager drafts; an unassigned manager and clients cannot", async () => {
      const ok = await as("manager1", "aal2", async (q) => {
        const qid = await draftQuote(q);
        return q(`select status, total_cents from public.quotes where id = '${qid}'`);
      });
      // The listed MCC Starter line took the catalog price; AI Fibers has none yet.
      expect(ok).toEqual([{ status: "draft", total_cents: "250000" }]);
      expect(await as("manager2", "aal2", (q) => fails(draftQuote(q)))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(draftQuote(q)))).toMatch(/row-level security/);
    });

    it("clients do not see a quote until it is sent", async () => {
      const seen = await as("manager1", "aal2", async (q) => {
        const qid = await draftQuote(q);
        await q("reset role");
        await q(`set local role authenticated`);
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.ownerA, role: "authenticated" })]);
        return q(`select id from public.quotes where id = '${qid}' union all select id from public.quote_items where quote_id = '${qid}'`);
      });
      expect(seen).toEqual([]);
      // Sent quotes: their own company sees them; nobody else does.
      expect(await as("ownerB", "aal1", (q) => q(`select id from public.quotes where id = '${QB}'`))).toHaveLength(1);
      expect(await as("ownerA", "aal1", (q) => q(`select id from public.quotes where id = '${QB}'`))).toEqual([]);
      expect(await as("manager2", "aal2", (q) => q(`select id from public.quotes`))).toEqual([]);
    });

    it("a manager cannot approve; an admin cannot approve while a quoted line has no price", async () => {
      const manager = await as("manager1", "aal2", async (q) => {
        const id2 = await draftQuote(q);
        await q(`update public.quote_items set unit_price_cents = 900000 where quote_id = '${id2}' and unit_price_cents is null`);
        return fails(q(`update public.quotes set status = 'approved' where id = '${id2}'`));
      });
      expect(manager).toMatch(/Not allowed to move this quote/);
      const unpriced = await as("admin", "aal2", async (q) => {
        const id2 = await draftQuote(q);
        return fails(q(`update public.quotes set status = 'approved' where id = '${id2}'`));
      });
      expect(unpriced).toMatch(/needs a price/);
    });

    it("an admin approves a priced quote, the lines lock, and only an admin sends it", async () => {
      const result = await as("admin", "aal2", async (q) => {
        const id2 = await draftQuote(q);
        await q(`update public.quote_items set unit_price_cents = 900000 where quote_id = '${id2}' and unit_price_cents is null`);
        await q(`update public.quotes set status = 'approved' where id = '${id2}'`);
        const locked = await refused(q, `update public.quote_items set unit_price_cents = 1 where quote_id = '${id2}'`);
        const lockedQuote = await refused(q, `update public.quotes set title = 'x' where id = '${id2}'`);
        await q(`update public.quotes set status = 'sent' where id = '${id2}'`);
        const [row] = await q(`select status, total_cents, approved_by, sent_at is not null as sent from public.quotes where id = '${id2}'`);
        return { locked, lockedQuote, row };
      });
      expect(result.locked).toMatch(/locked/);
      expect(result.lockedQuote).toMatch(/locked/);
      expect(result.row).toEqual({ status: "sent", total_cents: "1150000", approved_by: U.admin, sent: true });
    });

    it("an AI draft never carries a price on a quoted line, and staff cannot fake one", async () => {
      const staffAi = await as("super1", "aal2", (q) =>
        fails(q(`insert into public.quotes (org_id, title, status) values ('${ORG.A}', 'x', 'ai_draft')`)));
      expect(staffAi).toMatch(/starts as a draft/);
      const priced = await as("super1", "aal2", async (q) => {
        await q("reset role");
        // The server (no user) writes the AI draft.
        await q("select set_config('request.jwt.claims', '{}', true)");
        const [row] = await q(`insert into public.quotes (org_id, title, status, source) values ('${ORG.A}', 'AI', 'ai_draft', 'ai') returning id`);
        return fails(q(`insert into public.quote_items (org_id, quote_id, offer_id, unit_price_cents)
          select '${ORG.A}', '${row.id}', id, 5000 from public.offers where key = 'custom_software'`));
      });
      expect(priced).toMatch(/AI draft never carries a price/);
    });

    it("only the Owner accepts, and never by editing the row", async () => {
      // Row-level security gives a client no row to change.
      expect(await as("ownerB", "aal1", (q) => q(`update public.quotes set status = 'accepted' where id = '${QB}' returning id`)))
        .toEqual([]);
      expect(await as("ownerA", "aal1", (q) => fails(q(`select public.accept_quote('${QB}')`)))).toMatch(/Not allowed/);
      expect(await as("admin", "aal2", (q) => fails(q(`select public.accept_quote('${QB}')`)))).toMatch(/Not allowed/);
      const accepted = await as("ownerB", "aal1", async (q) => {
        await q(`select public.accept_quote('${QB}')`);
        return q(`select status, accepted_by from public.quotes where id = '${QB}'`);
      });
      expect(accepted).toEqual([{ status: "accepted", accepted_by: U.ownerB }]);
    });
  });

  describe("contracts", () => {
    it("the company reads its own contract; others do not", async () => {
      expect(await as("memberA", "aal1", (q) => q(`select id from public.contracts`))).toEqual([{ id: CA }]);
      expect(await as("ownerB", "aal1", (q) => q(`select id from public.contracts`))).toEqual([]);
      expect(await as("manager2", "aal2", (q) => q(`select id from public.contracts`))).toEqual([]);
      expect(await as("admin", "aal1", (q) => q(`select id from public.contracts`))).toEqual([]);
    });

    it("browsers cannot write contracts; the server function checks the fingerprint", async () => {
      expect(await as("super1", "aal2", (q) => fails(q(`update public.contracts set status = 'void' where id = '${CA}'`))))
        .toMatch(/permission denied/);
      const call = (sha: string) => `select public.server_create_contract('${QA}',
        (select id from public.contract_templates where key = 'services_general' and status = 'active'),
        'Agreement', 'New text', '${sha}')`;
      expect(await as("ownerA", "aal1", (q) => fails(q(call("0".repeat(64)))))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(call("0".repeat(64)))))).toMatch(/fingerprint/);
      // A correct rebuild replaces the unsigned contract and starts its trail.
      const rows = await as("server", "aal1", async (q) => {
        const [{ sha }] = await q(`select encode(sha256(convert_to('New text', 'UTF8')), 'hex') as sha`);
        const [{ server_create_contract: newId }] = await q(call(sha as string));
        return {
          contracts: await q(`select id = '${newId}' as is_new, status, superseded_by = '${newId}' as points from public.contracts order by created_at, is_new`),
          events: await q(`select event, actor_id from public.signature_events where contract_id = '${newId}'`),
        };
      });
      expect(rows.contracts.map((c) => c.status).sort()).toEqual(["awaiting_signature", "void"]);
      expect(rows.contracts.find((c) => c.status === "void")?.points).toBe(true);
      expect(rows.events).toEqual([{ event: "sent", actor_id: null }]);
    });

    it("a contract's text is frozen, even for the database owner", async () => {
      const err = await fails(h.db.query(`update public.contracts set body = 'changed' where id = '${CA}'`));
      expect(err).toMatch(/frozen/);
      expect(await fails(h.db.query(`delete from public.contracts where id = '${CA}'`))).toMatch(/never be deleted/);
    });
  });

  describe("signing", () => {
    const signed = (user: string) => ({
      "cf-connecting-ip": "76.76.21.21",
      "user-agent": "Test Browser 1.0",
      [CLIENT_IP_HEADER]: signClientIp("192.0.2.44", user, KEY),
    });
    const sign = (method = "typed", png: string | null = null) =>
      `select public.sign_contract('${CA}', 'esign-2026-12-12', '${method}', 'Ann Owner', ${png ? `'${png}'` : "null"})`;

    it("a Member, the team and another company cannot sign", async () => {
      expect(await as("memberA", "aal1", (q) => fails(q(sign())))).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(sign())))).toMatch(/Not allowed/);
      expect(await as("ownerB", "aal1", (q) => fails(q(sign())))).toMatch(/Not allowed/);
    });

    it("the Owner signs: consent, signature and trail with time, IP and device", async () => {
      const out = await as("ownerA", "aal1", async (q) => {
        await q(`select public.record_contract_view('${CA}')`);
        await q(`select public.record_contract_view('${CA}')`);   // counted once
        await q(sign("drawn", "data:image/png;base64,iVBORw0KGgo="));
        return {
          sig: await q(`select method, typed_name, consent_version, host(ip) as ip, ip_source, user_agent,
                          contract_sha256 = (select sha256 from public.contracts where id = '${CA}') as same_text
                          from public.signatures where contract_id = '${CA}'`),
          events: await q(`select event, host(ip) as ip from public.signature_events where contract_id = '${CA}' order by at`),
          status: await q(`select status, signed_at is not null as dated from public.contracts where id = '${CA}'`),
          again: await fails(q(sign())),
        };
      }, undefined, signed(U.ownerA));
      expect(out.sig).toEqual([{ method: "drawn", typed_name: "Ann Owner", consent_version: "esign-2026-12-12",
        ip: "192.0.2.44", ip_source: "portal_signed", user_agent: "Test Browser 1.0", same_text: true }]);
      expect(out.events.map((e) => e.event)).toEqual(["viewed", "consented", "signed"]);
      expect(out.events.every((e) => e.ip === "192.0.2.44")).toBe(true);
      expect(out.status).toEqual([{ status: "signed", dated: true }]);
      expect(out.again).toMatch(/not waiting/);
    });

    it("a drawn method needs a drawing and a typed one has none", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(sign("drawn"))))).toMatch(/needs consent/);
      expect(await as("ownerA", "aal1", (q) => fails(q(sign("typed", "data:image/png;base64,AA=="))))).toMatch(/needs consent/);
    });

    it("signatures and events are never edited or deleted, by anyone", async () => {
      await h.db.query("begin");
      try {
        await h.db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: U.ownerA, role: "authenticated" })]);
        await h.db.query("set local role authenticated");
        await h.db.query(sign());
        await h.db.query("reset role");
        expect(await fails(h.db.query("savepoint s; update public.signatures set typed_name = 'Someone else'"))).toMatch(/never be changed/);
        await h.db.query("rollback to savepoint s");
        expect(await fails(h.db.query("delete from public.signature_events"))).toMatch(/never be changed/);
        await h.db.query("rollback to savepoint s");
        // Once signed, the contract can no longer be replaced.
        expect(await fails(h.db.query(`update public.contracts set status = 'void' where id = '${CA}'`))).toMatch(/never changes status/);
      } finally {
        await h.db.query("rollback");
      }
    });

    it("the signed PDF is attached by the server and downloaded by the company only", async () => {
      const out = await as("server", "aal1", async (q) => {
        await q("reset role");
        await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: U.ownerA, role: "authenticated" })]);
        await q("set local role authenticated");
        await q(sign());
        await q("reset role");
        await q("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)");
        await q("set local role service_role");
        await q(`select public.server_attach_signed_pdf('${CA}', '${ORG.A}/agreements/${CA}.pdf', 'Signed agreement.pdf', '${"a".repeat(64)}', 1234)`);
        const twice = await refused(q, `select public.server_attach_signed_pdf('${CA}', '${ORG.A}/x.pdf', 'x.pdf', '${"a".repeat(64)}', 1)`);
        await q("reset role");
        await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: U.ownerB, role: "authenticated" })]);
        await q("set local role authenticated");
        const other = await q(`select * from public.contract_pdf_download('${CA}')`);
        await q("reset role");
        await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: U.memberA, role: "authenticated" })]);
        await q("set local role authenticated");
        const mine = await q(`select * from public.contract_pdf_download('${CA}')`);
        const events = await q(`select event from public.signature_events where contract_id = '${CA}' and event = 'downloaded'`);
        const fileRow = await q(`select name from public.files where storage_path = '${ORG.A}/agreements/${CA}.pdf'`);
        return { twice, other, mine, events, fileRow };
      });
      expect(out.twice).toMatch(/without a PDF/);
      expect(out.other).toEqual([]);
      expect(out.mine).toEqual([{ storage_path: `${ORG.A}/agreements/${CA}.pdf`, name: "Signed agreement.pdf" }]);
      expect(out.events).toHaveLength(1);
      expect(out.fileRow).toEqual([{ name: "Signed agreement.pdf" }]);
    });
  });

  describe("buying MioDio Command Center online", () => {
    const buy = (org: string, offer = "mcc_starter") => `select public.start_online_purchase('${org}', '${offer}') as id`;

    it("the lead's Owner gets an accepted quote at the price in force, once", async () => {
      const out = await as("lead", "aal1", async (q) => {
        const [{ id: first }] = await q(buy(ORG.L));
        const [{ id: second }] = await q(buy(ORG.L));
        const quote = await q(`select status, source, total_cents, deposit_percent, contract_template_key from public.quotes where id = '${first}'`);
        const lines = await q(`select unit_price_cents, pricing from public.quote_items where quote_id = '${first}'`);
        return { same: first === second, quote, lines };
      });
      expect(out.same).toBe(true);
      expect(out.quote).toEqual([{ status: "accepted", source: "buy_online", total_cents: "250000", deposit_percent: 50, contract_template_key: "mcc_standard" }]);
      expect(out.lines).toEqual([{ unit_price_cents: 250000, pricing: "listed" }]);
    });

    it("a client's Owner may buy; a Member, the team and another company may not", async () => {
      expect(await as("ownerA", "aal1", (q) => q(buy(ORG.A)))).toHaveLength(1);
      expect(await as("memberA", "aal1", (q) => fails(q(buy(ORG.A))))).toMatch(/Only the company's Owner/);
      expect(await as("ownerB", "aal1", (q) => fails(q(buy(ORG.A))))).toMatch(/Only the company's Owner/);
      expect(await as("admin", "aal2", (q) => fails(q(buy(ORG.A))))).toMatch(/Only the company's Owner/);
    });

    it("the page's owner check agrees: lead Owner and client Owner yes, Member no", async () => {
      const ask = (org: string) => `select public.can_as_owner('contracts.sign', '${org}') as ok`;
      expect(await as("lead", "aal1", (q) => q(ask(ORG.L)))).toEqual([{ ok: true }]);
      expect(await as("ownerA", "aal1", (q) => q(ask(ORG.A)))).toEqual([{ ok: true }]);
      expect(await as("memberA", "aal1", (q) => q(ask(ORG.A)))).toEqual([{ ok: false }]);
      expect(await as("anon", "aal1", (q) => fails(q(ask(ORG.A))))).toMatch(/permission denied/);
    });

    it("only offers sold online can be bought this way", async () => {
      expect(await as("lead", "aal1", (q) => fails(q(buy(ORG.L, "ai_fibers"))))).toMatch(/cannot be bought online/);
      expect(await as("lead", "aal1", (q) => fails(q(buy(ORG.L, "clarity_remote"))))).toMatch(/cannot be bought online/);
    });

    it("nobody skips the steps: a draft never jumps to accepted outside the buy-online step", async () => {
      const err = await as("super1", "aal2", async (q) => {
        const [row] = await q(`insert into public.quotes (org_id, title) values ('${ORG.L}', 'x') returning id`);
        return fails(q(`update public.quotes set status = 'accepted' where id = '${row.id}'`));
      });
      expect(err).toMatch(/Not allowed to move this quote from draft to accepted/);
    });
  });
});
