// Database security test for "does the signed-in person have a password?"
// (migration 20261208002100). It checks that the function answers only about
// the person asking, never shows the stored value, and that only signed-in
// people may call it. Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_password_status");
const ask = "select public.my_password_status() as has";

describe.skipIf(!ADMIN_URL)("password status", () => {
  beforeAll(async () => {
    await h.setup();
    // ownerA has a password; the lead signed in only with emailed links.
    await h.db.query("update auth.users set encrypted_password = '$2a$10$scrambled' where id = $1", [U.ownerA]);
  });
  afterAll(async () => {
    await h.teardown();
  });

  it("answers yes or no about the person asking", async () => {
    const [owner] = await h.as("ownerA", "aal1", (q) => q(ask));
    const [lead] = await h.as("lead", "aal1", (q) => q(ask));
    expect(owner.has).toBe(true);
    expect(lead.has).toBe(false);
  });

  it("an empty stored value counts as no password", async () => {
    await h.db.query("update auth.users set encrypted_password = '' where id = $1", [U.memberA]);
    const [member] = await h.as("memberA", "aal1", (q) => q(ask));
    expect(member.has).toBe(false);
  });

  it("people who are not signed in, and the server key, cannot call it", async () => {
    for (const user of ["anon", "server"] as const) {
      expect(await h.as(user, "aal1", (q) => fails(q(ask))), user).toMatch(/permission denied/);
    }
  });

  it("nobody reads the stored password through the API", async () => {
    expect(await h.as("ownerA", "aal2", (q) => fails(q("select encrypted_password from auth.users"))))
      .toMatch(/permission denied/);
  });
});
