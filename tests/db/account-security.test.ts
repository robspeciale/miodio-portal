// Database tests for Account > Security (migration 20261229010000): a security
// key counts as a fresh second step, and only our server can write down a
// security change. Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_account_security");
const as = h.as;

// How old the database thinks this sign-in's second step is, in seconds
// (null: none). The function is private, so the test reads it with full rights.
async function age(method: string, secondsAgo: number) {
  const amr = [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - 3600 }, { method, timestamp: Math.floor(Date.now() / 1000) - secondsAgo }];
  await h.db.query("begin");
  try {
    await h.db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.ownerA, aal: "aal2", role: "authenticated", amr })]);
    const { rows } = await h.db.query("select private.two_factor_age_seconds() as s");
    return rows[0].s === null ? null : Number(rows[0].s);
  } finally {
    await h.db.query("rollback");
  }
}
const log = (user: string, change: string) => `select public.account_security_log('${user}', '${change}')`;
const entries = (q: Query, user: string) =>
  q(`select action, summary, actor_id, actor_email, actor_role, org_id, details from public.audit_log where actor_id = '${user}' and action like 'account.%'`);

describe.skipIf(!ADMIN_URL)("account security", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("an authenticator code and a security key are both a second step; signing in is not", async () => {
    for (const method of ["totp", "mfa/totp", "mfa/webauthn"]) {
      const s = await age(method, 60);
      expect(s, method).toBeGreaterThanOrEqual(59);
      expect(s, method).toBeLessThan(75);
    }
    // A passkey (or any other way of signing in) never counts as the second step.
    for (const method of ["passkey", "webauthn", "otp", "oauth"]) expect(await age(method, 60), method).toBeNull();
  });

  it("only the server can write down a security change", async () => {
    for (const user of ["anon", "ownerA", "manager1", "super1"] as User[]) {
      expect(await as(user, user === "anon" ? "aal1" : "aal2", (q) => fails(q(log(U.ownerA, "google_connected")))), user).toMatch(/permission denied/);
    }
  });

  it("writes who, what and nothing private", async () => {
    await h.db.query("begin");
    try {
      await h.db.query("set local role service_role");
      await h.db.query(log(U.ownerA, "google_connected"));
      await h.db.query(log(U.manager1, "key_added"));
      await h.db.query("reset role");
      const q: Query = async (sql, params) => (await h.db.query(sql, params)).rows;
      expect(await entries(q, U.ownerA)).toEqual([expect.objectContaining({
        action: "account.google_connected", summary: "Connected Google sign-in", actor_role: "user", org_id: null, details: {},
      })]);
      expect(await entries(q, U.manager1)).toEqual([expect.objectContaining({ action: "account.key_added", actor_role: "manager" })]);
    } finally {
      await h.db.query("rollback");
    }
  });

  it("writes a Google connection down once, and again only after a new one", async () => {
    await h.db.query("begin");
    try {
      const connect = (at: string) => h.db.query(`insert into auth.identities (id, user_id, provider, created_at) values (gen_random_uuid(), $1, 'google', ${at})`, [U.ownerA]);
      const write = async () => (await h.db.query(log(U.ownerA, "google_connected"))).rows[0].account_security_log;
      await connect("now() - interval '1 minute'");
      expect(await write()).toBe(true);
      expect(await write()).toBe(false); // the page was opened again
      await h.db.query("delete from auth.identities where user_id = $1", [U.ownerA]);
      await connect("now() + interval '1 minute'"); // disconnected, then connected anew
      expect(await write()).toBe(true);
    } finally {
      await h.db.query("rollback");
    }
  });

  it("refuses changes and people it does not know", async () => {
    expect(await as("server", "aal1", (q) => fails(q(log(U.ownerA, "made_admin"))))).toMatch(/Unknown security change/);
    expect(await as("server", "aal1", (q) => fails(q(log("00000000-0000-4000-8000-0000000000ff", "key_added"))))).toMatch(/No such person/);
  });

  it("after an email change, the team list follows the sign-in email (and only then)", async () => {
    await h.db.query("begin");
    try {
      const listed = async () => (await h.db.query("select email from public.staff_members where user_id = $1", [U.manager1])).rows[0].email;
      await h.db.query("update auth.users set email = 'moved@example.test' where id = $1", [U.manager1]);
      await h.db.query("set local role service_role");
      await h.db.query(log(U.manager1, "password_changed"));
      await h.db.query("reset role");
      expect(await listed()).not.toBe("moved@example.test");
      await h.db.query("set local role service_role");
      await h.db.query(log(U.manager1, "email_changed"));
      await h.db.query("reset role");
      expect(await listed()).toBe("moved@example.test");
    } finally {
      await h.db.query("rollback");
    }
  });
});
