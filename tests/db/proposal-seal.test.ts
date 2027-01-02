// Database tests for migration 20261213133000_proposal_seal.sql: MioDio's
// seal key (server only, never edited, one in use), a sealed PDF's facts
// (attached once, never edited, readable with the agreement), and the
// Verify page's lookup by SHA-256.
// Harness and sample accounts: tests/db/harness.ts.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_proposal_seal");
const as = h.as;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const Q = "ef100000-0000-4000-8000-000000000001"; // a signed proposal
const LINK = "2".repeat(64);
const TOKEN = "3".repeat(64);
const BODY = "Proposal MD-2, NDA and Terms text";
const PDF_SHA = "d".repeat(64);
const CERT = "e".repeat(64);

const seed = `
  alter table public.quotes disable trigger quote_guard;
  insert into public.quotes (id, org_id, status, title, signer_name, signer_email, client_legal_name, valid_until, sent_at)
    values ('${Q}', '${ORG.A}', 'sent', 'Proposal', 'Ann Owner', 'ann@example.com', 'A LLC', current_date + 10, now());
  -- One line with its price: a proposal without prices can't be signed.
  alter table public.quote_items disable trigger user;
  insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, unit_price_cents, position)
    select '${ORG.A}', '${Q}', id, 'Lead form', 1, 100000, 1 from public.offers where key = 'fiber_simple';
  alter table public.quote_items enable trigger user;
  update public.quotes set total_cents = 100000 where id = '${Q}';
  alter table public.quotes enable trigger quote_guard;
  insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
    values ('${Q}', '${ORG.A}', '${LINK}', '{}'::jsonb, '${"6".repeat(64)}');
  insert into public.proposal_sessions (token_hash, quote_id, expires_at, consent_version, consented_at)
    values ('${TOKEN}', '${Q}', now() + interval '1 hour', 'erd-2026-12-11', now());
`;

const sign = `select public.proposal_sign('${LINK}', '${TOKEN}', 'Proposal MD-2', '${BODY}', '${sha(BODY)}',
  'typed', 'Ann Owner', 'classic', null, '{"nda": true, "terms": true}'::jsonb, '192.0.2.7'::inet, 'Browser') as id`;

const attach = (id: string) => `select public.server_attach_sealed_pdf('${id}', '${ORG.A}/agreements/${id}.pdf', 'Signed.pdf',
  '${PDF_SHA}', 1234, '${CERT}', '2026-12-13T15:00:05Z', 'Test TSA') as file`;

// Runs a statement that should fail inside its own savepoint.
async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

const keyRow = (n: string) => `insert into public.seal_keys (certificate_pem, cert_sha256, private_key_sealed, vault_key)
  values ('${"-".repeat(120)}', '${n.repeat(64)}', '{"v":1}'::jsonb, '${"6".repeat(64)}')`;

describe.skipIf(!ADMIN_URL)("sealed proposal PDFs", () => {
  let contract = "";
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
    // Sign and attach the sealed PDF for real (kept for every test below;
    // each test's own changes are rolled back).
    contract = (await h.db.query(sign)).rows[0].id as string;
    await h.db.query(attach(contract));
  }, 120_000);
  afterAll(() => h.teardown());

  it("the seal key: the server adds one, only one is in use, and it is never edited", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(keyRow("1"));
      const second = await refused(q, keyRow("2"));
      const edit = await refused(q, "update public.seal_keys set retired_at = now()");
      return { second, edit };
    });
    expect(out.second).toMatch(/duplicate key|unique/);
    expect(out.edit).toBeTruthy();
    // Browsers, the team included, see nothing.
    expect(await as("super1", "aal2", (q) => fails(q("select id from public.seal_keys")))).toMatch(/permission denied/);
  });

  it("a signed proposal gets its sealed PDF and seal facts once", async () => {
    const out = await as("server", "aal1", async (q) => {
      const again = await refused(q, attach(contract));
      await q("reset role");
      const [seal] = await q(`select cert_sha256, timestamp_authority from public.contract_seals where contract_id = '${contract}'`);
      const [c] = await q(`select f.sha256 from public.contracts c join public.files f on f.id = c.signed_pdf_file_id where c.id = '${contract}'`);
      const edit = await refused(q, `update public.contract_seals set timestamp_authority = 'Other' where contract_id = '${contract}'`);
      return { seal, c, again, edit };
    });
    expect(out.c.sha256).toBe(PDF_SHA);
    expect(out.seal).toMatchObject({ cert_sha256: CERT, timestamp_authority: "Test TSA" });
    expect(out.again).toMatch(/Only a signed agreement without a PDF/);
    expect(out.edit).toBeTruthy();
  });

  it("the company reads its seal facts; another company does not", async () => {
    const mine = await as("ownerA", "aal1", (q) => q(`select cert_sha256 from public.contract_seals where contract_id = '${contract}'`));
    expect(mine).toEqual([{ cert_sha256: CERT }]);
    const other = await as("ownerB", "aal1", (q) => q(`select cert_sha256 from public.contract_seals where contract_id = '${contract}'`));
    expect(other).toEqual([]);
  });

  it("the Verify lookup finds the exact file only, for the server only", async () => {
    const out = await as("server", "aal1", async (q) => {
      const [hit] = await q(`select * from public.verify_document('${PDF_SHA}')`);
      const miss = await q(`select * from public.verify_document('${"0".repeat(64)}')`);
      const junk = await q(`select * from public.verify_document('not-a-hash')`);
      return { hit, miss, junk };
    });
    expect(out.hit).toMatchObject({
      title: "Proposal MD-2", signer_name: "Ann Owner", cert_sha256: CERT, timestamp_authority: "Test TSA",
    });
    expect(out.hit.client_company).toBeTruthy();
    expect(out.miss).toEqual([]);
    expect(out.junk).toEqual([]);
    expect(await as("anon", "aal1", (q) => fails(q(`select * from public.verify_document('${PDF_SHA}')`)))).toMatch(/permission denied/);
    expect(await as("ownerA", "aal1", (q) => fails(q(`select * from public.verify_document('${PDF_SHA}')`)))).toMatch(/permission denied/);
  });
});
