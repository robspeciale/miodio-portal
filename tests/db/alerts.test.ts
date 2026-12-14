// Database tests for "who hears about an event" (migration
// 20261208002000_alert_recipients.sql). Each alert must reach only people
// who could open the thing it points to, so these check the answers for the
// sample accounts of the Build spec's "Tests that must pass" table, and that
// nobody but the server can ask the question at all.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_alerts");
const as = h.as;

// Every sample account and company, for the side-by-side permission check.
const PEOPLE = Object.keys(U) as (keyof typeof U)[];
const ORGS = [ORG.A, ORG.B, ORG.L, null];
const KEYS = ["approvals.view", "approvals.decide", "messages.use", "files.use", "vault.view_log",
  "crm.manage", "org.manage_members", "roles.manage"];

// The audience, as the server asks for it, sorted by name for easy reading.
const name = (id: unknown) => PEOPLE.find((p) => U[p] === id) ?? String(id);
async function audience(org: string, who: string, keys: string[], setup?: string) {
  const rows = await as("server", "aal1", (q) =>
    q("select user_id from public.alert_audience($1, $2, $3)", [org, who, keys]), setup);
  return rows.map((r) => name(r.user_id)).sort();
}

// A held Strategy Session for the lead (lead@example.test), hosted by host.
async function heldBooking(q: Query, host: string | null, email = "lead@example.test") {
  const rows = await q(
    `select public.capture_record_booking('BOOKING_REQUESTED', $1, null, 'clarity_remote', '9001',
       '2026-12-15T15:00:00Z', '2026-12-15T16:00:00Z', 'Lena Lead', $2, $3, 'Host') as r`,
    [`uid-${Math.random()}`, email, host]);
  return (rows[0].r as { booking_id: string }).booking_id;
}
const bookingRecipient = async (q: Query, id: string) =>
  name((await q("select public.alert_booking_recipient($1) as u", [id]))[0].u);

// An invitation sent by `by`, already accepted by `accepted`.
const INVITE = "f1000000-0000-4000-8000-000000000001";
const acceptedInvite = (org: string | null, by: string, accepted: string) => `
  insert into public.invitations (id, org_id, email, client_role, staff_role, full_name, token_hash, invited_by,
                                  accepted_at, accepted_by)
  values ('${INVITE}', ${org ? `'${org}'` : "null"}, 'someone@example.test',
          ${org ? "'member'" : "null"}, ${org ? "null" : "'manager'"}, 'Some One',
          '${"a".repeat(64)}', '${by}', now(), '${accepted}');`;
const inviteRecipient = (setup: string) =>
  as("server", "aal1", (q) => q("select user_id, org_id, is_staff from public.alert_invite_recipient($1)", [INVITE]), setup);

describe.skipIf(!ADMIN_URL)("alert recipients", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("user_has_permission gives the same answer as has_permission, for every sample account", async () => {
    const mismatches: string[] = [];
    for (const person of PEOPLE) {
      // has_permission asks about the signed-in person (after two-factor, as
      // an alert is read after signing in); user_has_permission about anyone.
      const theirs = await as(person, "aal2", async (q) => {
        const out: Record<string, boolean> = {};
        for (const org of ORGS) for (const key of KEYS) {
          out[`${key}@${org}`] = (await q("select private.has_permission($1, $2) as ok", [key, org]))[0].ok as boolean;
        }
        return out;
      });
      for (const org of ORGS) for (const key of KEYS) {
        const ours = (await h.db.query("select private.user_has_permission($1, $2, $3) as ok", [U[person], key, org])).rows[0].ok;
        if (ours !== theirs[`${key}@${org}`]) mismatches.push(`${person} ${key}@${org}`);
      }
    }
    expect(mismatches).toEqual([]);
  }, 60_000);

  it("a personal denial or grant counts the same way as in has_permission", async () => {
    const deny = `insert into public.permission_overrides (user_id, org_id, permission_key, effect)
                  values ('${U.memberA}', '${ORG.A}', 'approvals.view', 'deny')`;
    await h.db.query("begin");
    try {
      await h.db.query(deny);
      const ok = (await h.db.query("select private.user_has_permission($1, 'approvals.view', $2) as ok", [U.memberA, ORG.A])).rows[0].ok;
      expect(ok).toBe(false);
    } finally {
      await h.db.query("rollback");
    }
  });

  describe("people of a company (alert_audience)", () => {
    it("client A's people hear about approvals; client B's and the lead's do not", async () => {
      expect(await audience(ORG.A, "client", ["approvals.view", "approvals.decide"])).toEqual(["memberA", "ownerA"]);
      expect(await audience(ORG.B, "client", ["approvals.view", "approvals.decide"])).toEqual(["ownerB"]);
      // A lead holds only the small lead set: no approvals, but messages.
      expect(await audience(ORG.L, "client", ["approvals.view", "approvals.decide"])).toEqual([]);
      expect(await audience(ORG.L, "client", ["messages.use"])).toEqual(["lead"]);
    });

    it("only the assigned manager hears about client A; nobody is assigned to B", async () => {
      expect(await audience(ORG.A, "managers", ["approvals.view"])).toEqual(["manager1"]);
      expect(await audience(ORG.A, "managers", ["messages.use"])).toEqual(["manager1"]);
      expect(await audience(ORG.B, "managers", ["messages.use"])).toEqual([]);
      // Admins and superadmins see every company but are not "assigned": they
      // are not alerted about each client's day-to-day work.
      expect(await audience(ORG.A, "managers", ["messages.use"])).not.toContain("admin");
    });

    it("only Owners hear that a saved login was opened", async () => {
      expect(await audience(ORG.A, "owners", ["vault.view_log"])).toEqual(["ownerA"]);
      expect(await audience(ORG.B, "owners", ["vault.view_log"])).toEqual(["ownerB"]);
    });

    it("a denied permission, a removed person or a deactivated manager hears nothing", async () => {
      const denied = `insert into public.permission_overrides (user_id, org_id, permission_key, effect) values
        ('${U.memberA}', '${ORG.A}', 'approvals.view', 'deny'), ('${U.memberA}', '${ORG.A}', 'approvals.decide', 'deny')`;
      expect(await audience(ORG.A, "client", ["approvals.view", "approvals.decide"], denied)).toEqual(["ownerA"]);
      const removed = `update public.org_members set status = 'removed' where user_id = '${U.memberA}'`;
      expect(await audience(ORG.A, "client", ["messages.use"], removed)).toEqual(["ownerA"]);
      const inactive = `update public.staff_members set active = false where user_id = '${U.manager1}'`;
      expect(await audience(ORG.A, "managers", ["messages.use"], inactive)).toEqual([]);
    });

    it("refuses a made-up audience or an empty key list", async () => {
      expect(await as("server", "aal1", (q) => fails(q("select * from public.alert_audience($1, 'everyone', '{messages.use}')", [ORG.A]))))
        .toMatch(/Bad alert audience/);
      expect(await as("server", "aal1", (q) => fails(q("select * from public.alert_audience($1, 'client', '{}')", [ORG.A]))))
        .toMatch(/Bad alert audience/);
    });
  });

  describe("a held Strategy Session (alert_booking_recipient)", () => {
    it("goes to the deal's owner (here the host, who owns the new deal)", async () => {
      expect(await as("server", "aal1", async (q) => bookingRecipient(q, await heldBooking(q, "m1@example.test"))))
        .toBe("manager1");
    });

    it("goes to the deal's owner rather than the host when someone else owns the deal", async () => {
      const r = await as("server", "aal1", async (q) => {
        const id = await heldBooking(q, "m1@example.test");
        await q("update public.deals set owner_id = $1 where org_id = $2", [U.manager2, ORG.L]);
        return bookingRecipient(q, id);
      });
      expect(r).toBe("manager2");
    });

    it("falls back to the host when the owner has left the team, and to nobody without a host", async () => {
      const r = await as("server", "aal1", async (q) => {
        const id = await heldBooking(q, "m1@example.test");
        await q("update public.deals set owner_id = $1 where org_id = $2", [U.manager2, ORG.L]);
        await q("update public.staff_members set active = false where user_id = $1", [U.manager2]);
        const withHost = await bookingRecipient(q, id);
        await q("update public.bookings set host_id = null where id = $1", [id]);
        return [withHost, await bookingRecipient(q, id)];
      });
      expect(r).toEqual(["manager1", "null"]);
    });

    it("a booking from someone with no account yet (no deal) goes to the host", async () => {
      expect(await as("server", "aal1", async (q) => bookingRecipient(q, await heldBooking(q, "m1@example.test", "new@example.test"))))
        .toBe("manager1");
    });

    it("nobody once the booking is no longer held", async () => {
      const r = await as("server", "aal1", async (q) => {
        const id = await heldBooking(q, "m1@example.test");
        await q("update public.bookings set status = 'confirmed' where id = $1", [id]);
        return bookingRecipient(q, id);
      });
      expect(r).toBe("null");
    });
  });

  describe("an accepted invitation (alert_invite_recipient)", () => {
    it("goes back to the Owner who sent it, or to the superadmin for a team invite", async () => {
      expect(await inviteRecipient(acceptedInvite(ORG.A, U.ownerA, U.lead)))
        .toEqual([{ user_id: U.ownerA, org_id: ORG.A, is_staff: false }]);
      expect(await inviteRecipient(acceptedInvite(null, U.super1, U.lead)))
        .toEqual([{ user_id: U.super1, org_id: null, is_staff: true }]);
      // The assigned manager may invite into client A too.
      expect(await inviteRecipient(acceptedInvite(ORG.A, U.manager1, U.lead)))
        .toEqual([{ user_id: U.manager1, org_id: ORG.A, is_staff: true }]);
    });

    it("nobody when the sender may no longer invite there, or the invite is still open", async () => {
      // Owner A became a Member after sending it (Members cannot invite).
      const left = `${acceptedInvite(ORG.A, U.ownerA, U.lead)}
        update public.org_members set role = 'owner' where user_id = '${U.memberA}';
        update public.org_members set role = 'member' where user_id = '${U.ownerA}';`;
      expect(await inviteRecipient(left)).toEqual([]);
      // A manager not assigned to client A cannot invite there.
      expect(await inviteRecipient(acceptedInvite(ORG.A, U.manager2, U.lead))).toEqual([]);
      const open = `${acceptedInvite(ORG.A, U.ownerA, U.lead)}
        update public.invitations set accepted_at = null, accepted_by = null where id = '${INVITE}';`;
      expect(await inviteRecipient(open)).toEqual([]);
    });
  });

  describe("only the server may ask", () => {
    const calls = [
      `select * from public.alert_audience('${ORG.A}', 'client', '{messages.use}')`,
      `select public.alert_booking_recipient('${INVITE}')`,
      `select * from public.alert_invite_recipient('${INVITE}')`,
      `select private.user_has_permission('${U.ownerA}', 'messages.use', '${ORG.A}')`,
    ];
    // Every signed-in sample account (staff with and without two-factor) and
    // a signed-out visitor are refused.
    const callers: [User, "aal1" | "aal2"][] = [
      ["ownerA", "aal1"], ["memberA", "aal1"], ["ownerB", "aal1"], ["lead", "aal1"],
      ["manager1", "aal2"], ["manager2", "aal2"], ["admin", "aal1"], ["admin", "aal2"],
      ["super1", "aal1"], ["super1", "aal2"], ["anon", "aal1"],
    ];
    for (const [user, aal] of callers) {
      it(`${user} (${aal}) is refused`, async () => {
        for (const sql of calls) expect(await as(user, aal, (q) => fails(q(sql)))).toMatch(/permission denied/);
      });
    }

    it("a superadmin viewing as a client is refused too", async () => {
      const session = await as("super1", "aal2", async (q) =>
        (await q("select public.start_view_as($1, 'Checking an alert question') as id", [ORG.A]))[0].id as string);
      // start_view_as ran in a rolled-back transaction: recreate it in setup.
      const setup = `insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason)
                     values ('${session}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking an alert question')`;
      const refused = await as("super1", "aal2", (q) => fails(q(calls[0])), setup, { "x-view-as": session });
      expect(refused).toMatch(/permission denied/);
    });
  });
});
