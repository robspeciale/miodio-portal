// Database tests for the stage 3 security review fixes (migration
// 20261213108000_security_review.sql, docs/security-review.md). Proves:
//   * H-1: a manager or an admin cannot make themselves a member (or Owner)
//     of a client company, not by adding the row directly and not through
//     an invitation to their own address; an Owner still adds teammates;
//   * H-1: a membership row cannot be re-pointed at another person or
//     company, while changing a role or removing someone still works;
//   * M-1: an admin cannot rename a superadmin-only setting away (which
//     made the portal fall back to its defaults), and still edits values.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_security_review");
const as = h.as;

beforeAll(() => h.setup(), 120_000);
afterAll(() => h.teardown());

describe("H-1: team members cannot become client members", () => {
  const addSelf = (user: string, role: "owner" | "member") =>
    `insert into public.org_members (org_id, user_id, role) values ('${ORG.A}', '${user}', '${role}')`;

  it("an assigned manager cannot add themselves as the client's Owner", async () => {
    expect(await as("manager1", "aal2", (q) => fails(q(addSelf(U.manager1, "owner"))))).toMatch(/team member cannot/);
  });

  it("an admin cannot add themselves either", async () => {
    expect(await as("admin", "aal2", (q) => fails(q(addSelf(U.admin, "member"))))).toMatch(/team member cannot/);
  });

  it("an Owner cannot add a team member to their company", async () => {
    expect(await as("ownerA", "aal1", (q) => fails(q(addSelf(U.manager2, "member"))))).toMatch(/team member cannot/);
  });

  it("an Owner still adds an ordinary person", async () => {
    expect(await as("ownerA", "aal1", (q) => fails(q(addSelf(U.lead, "member"))))).toBe(false);
  });

  it("a manager's invitation to their own address cannot be accepted into the company", async () => {
    const result = await as("manager1", "aal2", async (q) => {
      await q("select public.create_invitation($1, 'manager1@example.test', 'owner', null, null, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')", [ORG.A]);
      return fails(q("select public.accept_invitation('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')"));
    }, `update auth.users set email_confirmed_at = now() where id = '${U.manager1}'`);
    expect(result).toMatch(/team member cannot/);
  });

  it("a membership cannot be moved to another person or company", async () => {
    const toPerson = `update public.org_members set user_id = '${U.lead}' where user_id = '${U.memberA}'`;
    const toOrg = `update public.org_members set org_id = '${ORG.B}' where user_id = '${U.memberA}'`;
    expect(await as("ownerA", "aal1", (q) => fails(q(toPerson)))).toMatch(/permission denied/);
    expect(await as("ownerA", "aal1", (q) => fails(q(toOrg)))).toMatch(/permission denied/);
  });

  it("changing a role and removing someone still work", async () => {
    const rows = await as("ownerA", "aal1", async (q) => {
      await q(`update public.org_members set role = 'owner' where user_id = '${U.memberA}'`);
      return q(`update public.org_members set status = 'removed' where user_id = '${U.memberA}' returning user_id`);
    });
    expect(rows).toHaveLength(1);
  });
});

describe("M-1: superadmin-only settings cannot be renamed away", () => {
  it("an admin cannot change a setting's key", async () => {
    for (const key of ["referrals", "retention", "billing", "newsletter"]) {
      const rename = `update public.settings set key = 'renamed_${key}' where key = '${key}'`;
      expect(await as("admin", "aal2", (q) => fails(q(rename)))).toMatch(/permission denied/);
    }
  });

  it("an admin still edits the value of a setting they own", async () => {
    const rows = await as("admin", "aal2", (q) =>
      q(`update public.settings set value = value where key = 'newsletter' returning key`));
    expect(rows).toEqual([{ key: "newsletter" }]);
  });

  it("an admin still cannot edit a superadmin-only value", async () => {
    const edit = `update public.settings set value = jsonb_set(value, '{approval_cents}', '100000') where key = 'referrals'`;
    expect(await as("admin", "aal2", (q) => fails(q(edit)))).toMatch(/Only a superadmin/);
  });
});
