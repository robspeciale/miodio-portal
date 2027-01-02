// Tests for the record of who accepted the Terms
// (supabase/migrations/20270102150000_terms_acceptances.sql).
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_terms");
const q = async (sql: string, values: unknown[] = []) => (await h.db.query(sql, values)).rows;

const WORDS = "I am at least 18, and I agree to the MioDio Terms of Service.";
// Saves a tick the way our server does, and gives back the record's id.
const accept = async (who: { user?: string; email?: string }, terms = "Version 2.0") =>
  (await q("select public.terms_accept($1, $2, $3, 'Privacy 1', $4, '203.0.113.7', 'Test browser') as id",
    [who.user ?? null, who.email ?? null, terms, WORDS]))[0].id as string;
const link = async (user: string, record: string) =>
  (await q("select public.terms_link_signup($1, $2) as ok", [user, record]))[0].ok as boolean;
const row = async (id: string) => (await q("select * from private.terms_acceptances where id = $1", [id]))[0];
// The version the sign-in token carries for this person.
const tokenTerms = async (user: string) =>
  (await q("select public.custom_access_token_hook($1::jsonb) as e", [JSON.stringify({ user_id: user, claims: {} })]))[0].e.claims.portal.terms;
const confirmEmail = (user: string) => q("update auth.users set email_confirmed_at = now() where id = $1", [user]);

describe.skipIf(!ADMIN_URL)("terms acceptances", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());
  // Every test starts from the sample accounts again.
  beforeEach(() => q("begin"));
  afterEach(() => q("rollback"));

  it("saves the words, versions, address and time for a signed-in person, with their own email", async () => {
    const id = await accept({ user: U.ownerA, email: "someone-else@example.test" });
    expect(await row(id)).toMatchObject({
      user_id: U.ownerA, email: "ownera@example.test", source: "sign_in", terms_version: "Version 2.0",
      privacy_version: "Privacy 1", checkbox_text: WORDS, ip: "203.0.113.7", user_agent: "Test browser",
    });
    expect((await row(id)).accepted_at).toBeInstanceOf(Date);
    expect((await row(id)).verified_at).toBeInstanceOf(Date);
  });

  it("puts the newest accepted version in the sign-in token", async () => {
    expect(await tokenTerms(U.ownerA)).toBeNull();
    const old = await accept({ user: U.ownerA }, "Version 1");
    await q("update private.terms_acceptances set accepted_at = now() - interval '1 day' where id = $1", [old]);
    expect(await tokenTerms(U.ownerA)).toBe("Version 1");
    await accept({ user: U.ownerA }, "Version 2.0");
    expect(await tokenTerms(U.ownerA)).toBe("Version 2.0");
    expect(await tokenTerms(U.ownerB)).toBeNull();
  });

  it("ties a sign-up's tick to the account once the email is confirmed, and only once", async () => {
    const id = await accept({ email: " OwnerA@Example.test " });
    expect(await row(id)).toMatchObject({ user_id: null, email: "ownera@example.test", source: "sign_up", verified_at: null });
    expect(await link(U.ownerA, id)).toBe(false); // the email is not confirmed yet
    await confirmEmail(U.ownerA);
    expect(await link(U.ownerA, id)).toBe(true);
    expect(await tokenTerms(U.ownerA)).toBe("Version 2.0");
    expect(await link(U.ownerA, id)).toBe(false);
  });

  it("never ties a tick made for another email address", async () => {
    await confirmEmail(U.ownerB);
    const id = await accept({ email: "ownera@example.test" });
    expect(await link(U.ownerB, id)).toBe(false);
    expect((await row(id)).user_id).toBeNull();
  });

  it("clears sign-ups that were never finished after a week, and keeps every real record", async () => {
    const unfinished = await accept({ email: "gone@example.test" });
    const real = await accept({ user: U.ownerA });
    await q("update private.terms_acceptances set accepted_at = now() - interval '8 days'");
    await accept({ user: U.ownerB });
    expect(await row(unfinished)).toBeUndefined();
    expect(await row(real)).toBeDefined();
  });

  it("keeps the record when the account is deleted", async () => {
    const someone = "00000000-0000-4000-8000-0000000000aa";
    await q("insert into auth.users (id, email) values ($1, 'someone@example.test')", [someone]);
    const id = await accept({ user: someone });
    await q("delete from auth.users where id = $1", [someone]);
    await accept({ user: U.ownerA }); // the clean-up of unfinished sign-ups must not take it
    await q("update private.terms_acceptances set accepted_at = now() - interval '8 days' where id = $1", [id]);
    await accept({ user: U.ownerA });
    expect(await row(id)).toMatchObject({ user_id: null, email: "someone@example.test" });
  });

  it("hides the personal parts in the audit log", async () => {
    await accept({ user: U.ownerA });
    const [entry] = await q("select details from public.audit_log where target_table = 'terms_acceptances' order by id desc limit 1");
    expect(entry.details.new).toMatchObject({ email: "[redacted]", ip: "[redacted]", user_agent: "[redacted]", terms_version: "Version 2.0" });
  });

  it("nobody but our server can save, link or read a record", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const sql of [
        `select public.terms_accept('${U.ownerA}', null, 'v', 'v', 'x', null, null)`,
        `select public.terms_link_signup('${U.ownerA}', gen_random_uuid())`,
        "select * from private.terms_acceptances",
      ]) {
        await q("savepoint s");
        await q(`set local role ${role}`);
        expect(await fails(q(sql)), `${role}: ${sql}`).toMatch(/permission denied/);
        await q("rollback to savepoint s");
      }
    }
    // Supabase Auth reads only what the token needs, and changes nothing.
    await q("savepoint s");
    await q("set local role supabase_auth_admin");
    expect(await fails(q("select email from private.terms_acceptances"))).toMatch(/permission denied/);
    await q("rollback to savepoint s");
  });
});

describe.skipIf(!ADMIN_URL)("the proposal agreement's name", () => {
  const n = createHarness("portal_test_nda_name");
  beforeAll(() => n.setup());
  afterAll(() => n.teardown());

  it("is the Nondisclosure Agreement, and the old version is kept as retired", async () => {
    const { rows } = await n.db.query("select version, title, status from public.contract_templates where key = 'miodio_proposal' order by version");
    expect(rows).toEqual([
      { version: 1, title: "MioDio Proposal, Mutual NDA and Terms of Service", status: "retired" },
      { version: 2, title: "MioDio Proposal, Nondisclosure Agreement and Terms of Service", status: "active" },
    ]);
  });
});
