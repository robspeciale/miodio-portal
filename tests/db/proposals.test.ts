// Database tests for migration 20261213130000_proposals.sql: proposal
// numbers, the 30-day expiry at approval, the lock on the new proposal
// details, the private link table, and issuing (admins only, approved
// quotes only, signer named first).
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_proposals");
const as = h.as;
const HASH = "a".repeat(64);
const KEYFP = "b".repeat(64);
const SEALED = `'{"v":1,"ciphertext":"x"}'::jsonb`;
const issue = (quote: string, hash = HASH) =>
  `select public.issue_proposal('${quote}', '${hash}', ${SEALED}, '${KEYFP}') as n`;

// A priced draft quote of client A (one MCC Starter line) with the details
// a proposal needs, made by the person running the test.
async function draft(q: Query, withSigner = true): Promise<string> {
  const [row] = await q(`insert into public.quotes (org_id, title${withSigner ? ", signer_name, signer_email, client_legal_name, signer_title, client_entity, client_address, purpose" : ""})
    values ('${ORG.A}', 'Proposal'${withSigner ? ", 'Ann Owner', 'ann@example.com', 'Client A LLC', 'Owner', 'a Florida limited liability company', '1 Main St, Orlando, FL', 'A new website'" : ""}) returning id`);
  await q(`insert into public.quote_items (org_id, quote_id, offer_id)
           select '${ORG.A}', '${row.id}', id from public.offers where key = 'mcc_starter'`);
  return row.id as string;
}

async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

describe.skipIf(!ADMIN_URL)("proposals", () => {
  beforeAll(async () => {
    await h.setup();
    // MioDio's adopted countersignature (a real proposal needs one; step 3).
    await h.db.query(`insert into public.countersignatures (image_png, sha256, adoption_text)
      values ('data:image/png;base64,AAAA', '${"c".repeat(64)}', 'I adopt this image as my signature for testing.')`);
  }, 120_000);
  afterAll(() => h.teardown());

  it("numbers start at 1001, go up, and never change", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const a = await draft(q);
      const b = await draft(q);
      const rows = await q(`select proposal_number::int as n from public.quotes where id in ('${a}', '${b}') order by n`);
      const changed = await refused(q, `update public.quotes set proposal_number = 5 where id = '${a}'`);
      return { rows, changed };
    });
    expect(out.rows[0].n).toBeGreaterThanOrEqual(1001);
    expect(out.rows[1].n).toBe((out.rows[0].n as number) + 1);
    // Browsers may not even name the column; the database owner hits the trigger.
    expect(out.changed).toMatch(/permission denied/);
    // The trigger guards the number even for the database owner.
    await h.db.query("begin");
    try {
      await h.db.query(`alter table public.quotes disable trigger quote_guard;
        insert into public.quotes (org_id, title) values ('${ORG.A}', 'Owner test');
        alter table public.quotes enable trigger quote_guard;`);
      expect(await fails(h.db.query("update public.quotes set proposal_number = 5"))).toMatch(/never changes/);
    } finally {
      await h.db.query("rollback");
    }
  });

  it("approval sets a 30-day expiry when none was given, and locks the new details", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const id = await draft(q);
      await q(`update public.quotes set status = 'approved' where id = '${id}'`);
      const [row] = await q(`select valid_until = current_date + 30 as thirty from public.quotes where id = '${id}'`);
      const locked = await refused(q, `update public.quotes set signer_email = 'x@example.com' where id = '${id}'`);
      const lockedTest = await refused(q, `update public.quotes set is_test = true where id = '${id}'`);
      return { row, locked, lockedTest };
    });
    expect(out.row).toEqual({ thirty: true });
    expect(out.locked).toMatch(/locked/);
    expect(out.lockedTest).toMatch(/locked/);
  });

  it("an admin issues an approved quote: it is sent and its link is stored", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const id = await draft(q);
      await q(`update public.quotes set status = 'approved' where id = '${id}'`);
      const [{ n }] = await q(issue(id));
      const [quote] = await q(`select status, sent_at is not null as sent, proposal_number = ${n} as same from public.quotes where id = '${id}'`);
      return { quote, again: await fails(q(issue(id, "c".repeat(64)))) };
    });
    expect(out.quote).toEqual({ status: "sent", sent: true, same: true });
    expect(out.again).toMatch(/Approve the quote/);
  });

  it("issuing needs an approved quote, a named signer, and a well-formed link", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const plain = await draft(q);
      const notApproved = await refused(q, issue(plain));
      const noSigner = await draft(q, false);
      await q(`update public.quotes set status = 'approved' where id = '${noSigner}'`);
      const missing = await refused(q, issue(noSigner));
      await q(`update public.quotes set status = 'approved' where id = '${plain}'`);
      const badHash = await refused(q, issue(plain, "nothex"));
      return { notApproved, missing, badHash };
    });
    expect(out.notApproved).toMatch(/Approve the quote/);
    expect(out.missing).toMatch(/signer/);
    expect(out.badHash).toMatch(/not valid/);
  });

  it("a test proposal cannot be accepted in the portal (that would make a real invoice)", async () => {
    const setup = `
      alter table public.quotes disable trigger quote_guard;
      insert into public.quotes (id, org_id, status, title, is_test, sent_at)
        values ('dd000000-0000-4000-8000-000000000001', '${ORG.B}', 'sent', 'Test P', true, now()),
               ('dd000000-0000-4000-8000-000000000002', '${ORG.B}', 'sent', 'Real P', false, now());
      alter table public.quotes enable trigger quote_guard;`;
    const out = await as("ownerB", "aal1", async (q) => ({
      test: await refused(q, "select public.accept_quote('dd000000-0000-4000-8000-000000000001')"),
      real: await fails(q("select public.accept_quote('dd000000-0000-4000-8000-000000000002')")),
    }), setup);
    expect(out.test).toMatch(/only through its proposal link/);
    expect(out.real).toBe(false);
  });

  it("a manager and a client cannot issue", async () => {
    const quote = await as("admin", "aal2", async (q) => {
      const id = await draft(q);
      await q(`update public.quotes set status = 'approved' where id = '${id}'`);
      return id;
    });
    // Each test rolls back, so set the approved quote up again for each person.
    const setup = (id: string) => `
      alter table public.quotes disable trigger quote_guard;
      insert into public.quotes (id, org_id, status, title, signer_name, signer_email, client_legal_name,
                                  signer_title, client_entity, client_address, purpose)
        values ('${id}', '${ORG.A}', 'approved', 'P', 'Ann', 'ann@example.com', 'A LLC', 'Owner', 'an LLC', '1 Main St', 'Site');
      alter table public.quotes enable trigger quote_guard;`;
    expect(await as("manager1", "aal2", (q) => fails(q(issue(quote))), setup(quote))).toMatch(/Not allowed/);
    expect(await as("ownerA", "aal1", (q) => fails(q(issue(quote))), setup(quote))).toMatch(/Not allowed/);
  });

  it("browsers cannot read or write proposal links", async () => {
    expect(await as("super1", "aal2", (q) => fails(q("select * from public.proposal_links")))).toMatch(/permission denied/);
    expect(await as("ownerA", "aal1", (q) => fails(q("select * from public.proposal_links")))).toMatch(/permission denied/);
    expect(await as("super1", "aal2", (q) =>
      fails(q(`insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
               values (gen_random_uuid(), '${ORG.A}', '${HASH}', '{}'::jsonb, '${KEYFP}')`)))).toMatch(/permission denied/);
    // The server's own key reads them (the page looks links up this way).
    const rows = await as("admin", "aal2", async (q) => {
      const id = await draft(q);
      await q(`update public.quotes set status = 'approved' where id = '${id}'`);
      await q(issue(id));
      await q("reset role");
      await q("set local role service_role");
      return q(`select org_id, issued_by from public.proposal_links where quote_id = '${id}'`);
    });
    expect(rows).toEqual([{ org_id: ORG.A, issued_by: U.admin }]);
  });
});
