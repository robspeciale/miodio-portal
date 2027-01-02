// Database tests for migration 20261213132000_proposal_sign.sql: MioDio's
// countersignature (adopted by a superadmin, stamped at issue), the
// "Before you sign" consent, and signing from the proposal link.
// Harness and sample accounts: tests/db/harness.ts.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_proposal_sign");
const as = h.as;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const Q = "ef000000-0000-4000-8000-000000000001"; // a sent proposal with an open session
const LINK = "1".repeat(64);
const TOKEN = "5".repeat(64);
const IP = "'192.0.2.7'::inet";
const PNG = "data:image/png;base64,AAAA";
const BODY = "Proposal MD-1, NDA and Terms text";
const CHECKS = `'{"nda": true, "terms": true, "ndaReadAt": "2026-12-13T10:00:00Z"}'::jsonb`;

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
  insert into public.proposal_sessions (token_hash, quote_id, expires_at) values ('${TOKEN}', '${Q}', now() + interval '1 hour');
`;

// A draft with everything the NDA needs, approved by the admin running the test.
async function approved(q: Query, isTest: boolean): Promise<string> {
  const [row] = await q(`insert into public.quotes (org_id, title, signer_name, signer_email, client_legal_name,
      signer_title, client_entity, client_address, purpose, is_test)
    values ('${ORG.A}', 'P', 'Ann', 'ann@example.com', 'A LLC', 'Owner', 'an LLC', '1 Main St', 'Site', ${isTest}) returning id`);
  await q(`insert into public.quote_items (org_id, quote_id, offer_id)
           select '${ORG.A}', '${row.id}', id from public.offers where key = 'mcc_starter'`);
  await q(`update public.quotes set status = 'approved' where id = '${row.id}'`);
  return row.id as string;
}
const issue = (id: string) =>
  `select public.issue_proposal('${id}', '${sha(id)}', '{"v":1}'::jsonb, '${"b".repeat(64)}') as n`;

const sign = (body = BODY, checks = CHECKS, method = "'typed'", image = "null") =>
  `select public.proposal_sign('${LINK}', '${TOKEN}', 'Proposal MD-1', '${body}', '${sha(BODY)}',
     ${method}, 'Ann Owner', 'flowing', ${image}, ${checks}, ${IP}, 'Browser') as id`;

// Runs a statement that should fail inside its own savepoint, so the test
// can go on in the same transaction.
async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

describe.skipIf(!ADMIN_URL)("proposal signing", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  it("only a superadmin adopts the countersignature", async () => {
    expect(await as("admin", "aal2", (q) => fails(q(`select public.adopt_countersignature('${PNG}', 'I adopt this image.')`))))
      .toMatch(/Only a superadmin/);
    expect(await as("super1", "aal1", (q) => fails(q(`select public.adopt_countersignature('${PNG}', 'I adopt this image.')`))))
      .toMatch(/Only a superadmin/);
    const out = await as("super1", "aal2", async (q) => {
      const [{ id }] = await q(`select public.adopt_countersignature('${PNG}', 'I adopt this image as my signature.') as id`);
      const [row] = await q(`select sha256 from public.countersignatures where id = '${id}'`);
      const edit = await refused(q, `update public.countersignatures set adoption_text = 'changed text here'`);
      return { sha: row.sha256, edit };
    });
    expect(out.sha).toBe(sha(PNG));
    expect(out.edit).toBeTruthy();
  });

  it("only a superadmin takes it back; then none is in use, also not an older one, until a new one is adopted", async () => {
    const adopt = `select public.adopt_countersignature('${PNG}', 'I adopt this image as my signature.', '2027-01-02') as id`;
    expect(await as("admin", "aal2", (q) => fails(q("select public.revoke_countersignature()")))).toMatch(/Only a superadmin/);
    const out = await as("super1", "aal2", async (q) => {
      const inUse = async () => { await q("reset role"); const [r] = await q("select public.countersignature_in_use() as id"); await q("set local role authenticated"); return r.id; };
      await q(adopt);
      const none = [(await q("select public.revoke_countersignature() as done"))[0].done, await inUse(), (await q("select public.revoke_countersignature() as done"))[0].done];
      const edit = await refused(q, "delete from public.countersignature_revocations");
      await q("reset role");
      await q("update public.countersignature_revocations set revoked_at = revoked_at"); // still there
      return { none, edit };
    });
    expect(out.none).toEqual([true, null, false]);
    expect(out.edit).toMatch(/permission denied/);
  });

  it("a real proposal needs an adopted countersignature; a test one does not", async () => {
    const out = await as("admin", "aal2", async (q) => {
      const real = await refused(q, issue(await approved(q, false)));
      const testId = await approved(q, true);
      await q(issue(testId));
      const [test] = await q(`select countersignature_id, countersigned_at from public.quotes where id = '${testId}'`);
      return { real, test };
    });
    expect(out.real).toMatch(/Adopt MioDio's countersignature/);
    expect(out.test.countersignature_id).toBeNull();
    expect(out.test.countersigned_at).not.toBeNull();
  });

  it("issuing stamps the newest countersignature, which nobody can change afterwards", async () => {
    const out = await as("admin", "aal2", async (q) => {
      await q("reset role");
      const [{ id: counter }] = await q(`insert into public.countersignatures (image_png, sha256, adoption_text)
        values ('${PNG}', '${sha(PNG)}', 'I adopt this image as my signature.') returning id`);
      await q("set local role authenticated");
      const id = await approved(q, false);
      await q(issue(id));
      const [row] = await q(`select countersignature_id from public.quotes where id = '${id}'`);
      const change = await refused(q, `update public.quotes set countersigned_at = now() where id = '${id}'`);
      return { counter, stamped: row.countersignature_id, change };
    });
    expect(out.stamped).toBe(out.counter);
    expect(out.change).toMatch(/permission denied/) // browsers have no right to these columns at all;
  });

  it("issuing needs what the NDA needs", async () => {
    const err = await as("admin", "aal2", async (q) => {
      const id = await approved(q, true);
      await q("reset role");
      await q(`alter table public.quotes disable trigger quote_a_proposal_guard;
               update public.quotes set client_entity = null where id = '${id}';
               alter table public.quotes enable trigger quote_a_proposal_guard;`);
      await q("set local role authenticated");
      return fails(q(issue(id)));
    });
    expect(err).toMatch(/The NDA needs/);
  });

  it("signing needs the consent first, then both boxes, the right text and a name", async () => {
    const out = await as("server", "aal1", async (q) => {
      const early = await refused(q, sign());
      const [{ ok }] = await q(`select public.proposal_consent('${LINK}', '${TOKEN}', 'erd-2026-12-11', ${IP}, 'Browser') as ok`);
      const badText = await refused(q, sign("Something else"));
      const noBox = await refused(q, sign(BODY, `'{"nda": true}'::jsonb`));
      const noPicture = await refused(q, sign(BODY, CHECKS, "'drawn'"));
      return { early, ok, badText, noBox, noPicture };
    });
    expect(out.early).toMatch(/electronic records first/);
    expect(out.ok).toBe(true);
    expect(out.badText).toMatch(/fingerprint/);
    expect(out.noBox).toMatch(/both boxes/);
    expect(out.noPicture).toMatch(/picture/);
  });

  it("a good signature accepts the proposal and records the agreement, signature and trail", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(`select public.proposal_consent('${LINK}', '${TOKEN}', 'erd-2026-12-11', ${IP}, 'Browser')`);
      await q(`select public.proposal_note('${LINK}', '${TOKEN}', 'nda_read', ${IP}, 'Browser')`);
      const [{ id }] = await q(sign(BODY, CHECKS, "'uploaded'", `'${PNG}'`));
      await q("reset role");
      const [quote] = await q(`select status from public.quotes where id = '${Q}'`);
      const [contract] = await q(`select status, template_key, sha256, body from public.contracts where id = '${id}'`);
      const [signature] = await q(`select method, typed_name, typed_style, signer_email, consent_version, host(ip) as ip,
        checks ->> 'nda' as nda from public.signatures where contract_id = '${id}'`);
      const trail = await q(`select event from public.signature_events where contract_id = '${id}' order by at`);
      const events = await q(`select event from public.proposal_events where quote_id = '${Q}' order by id`);
      await q("set local role service_role");
      const again = await refused(q, sign());
      return { quote, contract, signature, trail, events, again };
    });
    expect(out.quote.status).toBe("accepted");
    expect(out.contract).toMatchObject({ status: "signed", template_key: "miodio_proposal", sha256: sha(BODY), body: BODY });
    expect(out.signature).toMatchObject({
      method: "uploaded", typed_name: "Ann Owner", typed_style: null, signer_email: "ann@example.com",
      consent_version: "erd-2026-12-11", ip: "192.0.2.7", nda: "true",
    });
    expect(out.trail.map((e) => e.event)).toEqual(["sent", "consented", "signed"]);
    expect(out.events.map((e) => e.event)).toEqual(["consented", "nda_read", "signed"]);
    expect(out.again).toMatch(/not open for signing/);
  });

  it("an online order is signed only with every box ticked, word for word and with its time", async () => {
    const boxes = (...list: [string, string?][]) => `'${JSON.stringify({ nda: true, terms: true, confirmations: list.map(([text, at]) => ({ text, at })) })}'::jsonb`;
    const signed = (checks: string) => sign(BODY, checks, "'uploaded'", `'${PNG}'`);
    const at = "2027-01-02T12:00:00.000Z";
    const out = await as("server", "aal1", async (q) => {
      await q(`select public.proposal_consent('${LINK}', '${TOKEN}', 'erd-2026-12-11', ${IP}, 'Browser')`);
      return {
        none: await refused(q, signed(CHECKS)),
        missing: await refused(q, signed(boxes(["Skip.", at]))),
        untimed: await refused(q, signed(boxes(["Skip.", at], ["Read."]))),
        other: await refused(q, signed(boxes(["Skip.", at], ["Something else.", at]))),
        good: await q(signed(boxes(["Skip.", at], ["Read.", at]))),
      };
    }, `alter table public.quotes disable trigger user; update public.quotes set confirmations = '["Skip.", "Read."]' where id = '${Q}'; alter table public.quotes enable trigger user;`);
    for (const k of ["none", "missing", "untimed", "other"] as const) expect(out[k]).toMatch(/every box ticked/);
    expect(out.good[0].id).toBeTruthy();
  });

  it("browsers cannot run the signing functions", async () => {
    const err = await as("ownerA", "aal1", (q) => fails(q(sign())));
    expect(err).toMatch(/permission denied/);
  });
});
