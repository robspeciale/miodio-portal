// Tests for the sign-in token hook (supabase/migrations/20261208000300_auth_claims.sql).
//
// Supabase Auth calls public.custom_access_token_hook as the role
// supabase_auth_admin each time it issues a token. These tests call it the
// same way and check the "portal" claim it adds for every sample account,
// and that nobody else can call it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_auth");

// The event Supabase Auth sends: the user and the token's claims so far.
const event = (userId: string) => ({
  user_id: userId,
  authentication_method: "password",
  claims: {
    iss: "http://127.0.0.1:54321/auth/v1", aud: "authenticated", exp: 1, iat: 0, sub: userId,
    role: "authenticated", aal: "aal1", session_id: "s1", email: "x@example.test", phone: "",
    is_anonymous: false, amr: [{ method: "password", timestamp: 0 }],
  },
});

// Runs the hook as `role` inside a transaction that is always rolled back.
// "setup" runs first with full rights (for example, to add a two-factor app).
async function runHook(role: string, userId: string, setup?: string) {
  await h.db.query("begin");
  try {
    if (setup) await h.db.query(setup);
    await h.db.query(`set local role ${role}`);
    const { rows } = await h.db.query("select public.custom_access_token_hook($1::jsonb) as e", [JSON.stringify(event(userId))]);
    return rows[0].e as ReturnType<typeof event> & { claims: { portal: { staff_role: string | null; has_2fa: boolean } } };
  } finally {
    await h.db.query("rollback");
  }
}
const portal = async (user: keyof typeof U, setup?: string) => (await runHook("supabase_auth_admin", U[user], setup)).claims.portal;
const addApp = (user: keyof typeof U, status: "verified" | "unverified", type = "totp") =>
  `insert into auth.mfa_factors (id, user_id, factor_type, status)
   values (gen_random_uuid(), '${U[user]}', '${type}', '${status}')`;

describe.skipIf(!ADMIN_URL)("sign-in token hook", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("gives each active team member their role", async () => {
    expect((await portal("super1")).staff_role).toBe("superadmin");
    expect((await portal("super2")).staff_role).toBe("superadmin");
    expect((await portal("admin")).staff_role).toBe("admin");
    expect((await portal("manager1")).staff_role).toBe("manager"); // assigned to client A
    expect((await portal("manager2")).staff_role).toBe("manager"); // assigned to nobody
  });

  it("gives clients and leads no team role", async () => {
    for (const user of ["ownerA", "memberA", "ownerB", "lead"] as const) {
      expect(await portal(user), user).toEqual({ staff_role: null, has_2fa: false, terms: null });
    }
  });

  it("treats an inactive team member as not on the team", async () => {
    const deactivate = `update public.staff_members set active = false where user_id = '${U.manager2}'`;
    expect((await portal("manager2", deactivate)).staff_role).toBeNull();
  });

  it("gives an unknown account no role", async () => {
    const e = await runHook("supabase_auth_admin", "00000000-0000-4000-8000-0000000000ff");
    expect(e.claims.portal).toEqual({ staff_role: null, has_2fa: false, terms: null });
  });

  it("says whether the person has a verified authenticator app", async () => {
    expect((await portal("super1")).has_2fa).toBe(false);
    expect((await portal("super1", addApp("super1", "verified"))).has_2fa).toBe(true);
    // An unfinished setup does not count.
    expect((await portal("super1", addApp("super1", "unverified"))).has_2fa).toBe(false);
    // Someone else's app does not count.
    expect((await portal("super1", addApp("super2", "verified"))).has_2fa).toBe(false);
    // A security key counts as well; other kinds do not.
    expect((await portal("super1", addApp("super1", "verified", "webauthn"))).has_2fa).toBe(true);
    expect((await portal("super1", addApp("super1", "unverified", "webauthn"))).has_2fa).toBe(false);
    expect((await portal("super1", addApp("super1", "verified", "phone"))).has_2fa).toBe(false);
    // Clients too (two-factor is optional for them).
    expect((await portal("ownerA", addApp("ownerA", "verified"))).has_2fa).toBe(true);
  });

  it("keeps every other claim exactly as Supabase sent it", async () => {
    const e = await runHook("supabase_auth_admin", U.admin);
    const { portal: added, ...rest } = e.claims;
    expect(added).toEqual({ staff_role: "admin", has_2fa: false, terms: null });
    expect(rest).toEqual(event(U.admin).claims);
    expect(e.user_id).toBe(U.admin);
  });

  it("nobody but Supabase Auth can call it: signed-out visitors, users and the server key are refused", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(await fails(runHook(role, U.super1)), role).toMatch(/permission denied for function custom_access_token_hook/);
    }
  });

  it("Supabase Auth reads only the team role columns, and cannot change them", async () => {
    const asAuth = async (sql: string) => {
      await h.db.query("begin");
      try {
        await h.db.query("set local role supabase_auth_admin");
        return (await h.db.query(sql)).rows;
      } finally {
        await h.db.query("rollback");
      }
    };
    expect(await fails(asAuth("select email from public.staff_members"))).toMatch(/permission denied/);
    expect(await fails(asAuth("update public.staff_members set role = 'superadmin'"))).toMatch(/permission denied/);
    expect(await fails(asAuth("select * from public.org_members"))).toMatch(/permission denied/);
    expect((await asAuth("select user_id from public.staff_members")).length).toBe(5);
  });
});
