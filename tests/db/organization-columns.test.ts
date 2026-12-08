// Proves migration 20261208001300: a client Owner can rename their company and
// require two-factor, but cannot change its status or its activity clocks;
// an admin (after two-factor) can change the status.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails } from "./harness";

const h = createHarness("portal_test_org_columns");

describe.skipIf(!ADMIN_URL)("organizations: who may change which column", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("an Owner can rename the company and require two-factor", async () => {
    const rows = await h.as("ownerA", "aal1", (q) =>
      q(`update public.organizations set name = 'New name', require_two_factor = true where id = '${ORG.A}' returning name`));
    expect(rows).toHaveLength(1);
  });

  it("an Owner cannot change the status", async () => {
    expect(await fails(h.as("ownerA", "aal1", (q) =>
      q(`update public.organizations set status = 'past' where id = '${ORG.A}'`)))).toBeTruthy();
  });

  it("an Owner cannot touch the activity or work-ended clocks", async () => {
    expect(await fails(h.as("ownerA", "aal1", (q) =>
      q(`update public.organizations set last_activity_at = now() - interval '5 years' where id = '${ORG.A}'`)))).toBeTruthy();
    expect(await fails(h.as("ownerA", "aal1", (q) =>
      q(`update public.organizations set work_ended_at = now() where id = '${ORG.A}'`)))).toBeTruthy();
  });

  it("a Member changes nothing", async () => {
    const rows = await h.as("memberA", "aal1", (q) =>
      q(`update public.organizations set name = 'Hijacked' where id = '${ORG.A}' returning id`));
    expect(rows).toHaveLength(0);
  });

  it("an admin with two-factor can change the status", async () => {
    const rows = await h.as("admin", "aal2", (q) =>
      q(`update public.organizations set status = 'past' where id = '${ORG.A}' returning status`));
    expect(rows).toEqual([{ status: "past" }]);
  });
});
