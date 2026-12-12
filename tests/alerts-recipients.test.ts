// Unit tests for "who hears about each event" (src/lib/alerts/recipients.ts),
// with a pretend database. The database's own answers for every sample
// account are tested in tests/db/alerts.test.ts.
import { describe, expect, it } from "vitest";
import {
  RecipientError, approvalDecidedRecipients, approvalSentRecipients, bookingHeldRecipients, inviteAcceptedRecipients,
  loginRevealedRecipients, messageRecipients, teamFileRecipients, type RecipientDb,
} from "../src/lib/alerts/recipients";

// A pretend database: records each call and answers with `data`.
function fakeDb(data: unknown, error: { message: string; code?: string } | null = null) {
  const calls: { fn: string; args?: Record<string, unknown> }[] = [];
  const db: RecipientDb = {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      return { data, error };
    },
  };
  return { db, calls };
}
const rows = (...ids: string[]) => ids.map((user_id) => ({ user_id }));
const ORG = "org-a";

describe("recipients for each event", () => {
  it("a new approval item: the company's people who read or decide approvals, never the sender", async () => {
    const { db, calls } = fakeDb(rows("owner", "member", "staff-sender"));
    expect(await approvalSentRecipients(db, { orgId: ORG, actorId: "staff-sender" })).toEqual(["owner", "member"]);
    expect(calls).toEqual([{ fn: "alert_audience",
      args: { p_org: ORG, p_audience: "client", p_perms: ["approvals.view", "approvals.decide"] } }]);
  });

  it("a client decision: the assigned managers", async () => {
    const { db, calls } = fakeDb(rows("manager"));
    expect(await approvalDecidedRecipients(db, { orgId: ORG, actorId: "owner" })).toEqual(["manager"]);
    expect(calls[0].args).toEqual({ p_org: ORG, p_audience: "managers", p_perms: ["approvals.view"] });
  });

  it("a message from the team goes to the client's people; from the client, to the managers", async () => {
    const team = fakeDb(rows("owner", "member"));
    expect(await messageRecipients(team.db, { orgId: ORG, actorId: "manager", fromTeam: true })).toEqual(["owner", "member"]);
    expect(team.calls[0].args).toEqual({ p_org: ORG, p_audience: "client", p_perms: ["messages.use"] });

    const client = fakeDb(rows("manager", "member"));
    // A Member who is somehow also listed is never alerted about their own message.
    expect(await messageRecipients(client.db, { orgId: ORG, actorId: "member", fromTeam: false })).toEqual(["manager"]);
    expect(client.calls[0].args).toEqual({ p_org: ORG, p_audience: "managers", p_perms: ["messages.use"] });
  });

  it("a file: only one the team uploaded alerts the client's people", async () => {
    const staff = fakeDb(rows("owner"));
    expect(await teamFileRecipients(staff.db, { orgId: ORG, actorId: "manager", actorIsStaff: true })).toEqual(["owner"]);
    expect(staff.calls[0].args).toEqual({ p_org: ORG, p_audience: "client", p_perms: ["files.use"] });

    const client = fakeDb(rows("owner"));
    expect(await teamFileRecipients(client.db, { orgId: ORG, actorId: "member", actorIsStaff: false })).toEqual([]);
    expect(client.calls).toEqual([]); // not even asked
  });

  it("a revealed saved login: the company's Owners", async () => {
    const { db, calls } = fakeDb(rows("owner", "owner"));
    expect(await loginRevealedRecipients(db, { orgId: ORG, actorId: "manager" })).toEqual(["owner"]); // once each
    expect(calls[0].args).toEqual({ p_org: ORG, p_audience: "owners", p_perms: ["vault.view_log"] });
  });

  it("a held booking: the person the database names, or nobody", async () => {
    const one = fakeDb("deal-owner");
    expect(await bookingHeldRecipients(one.db, { bookingId: "b1" })).toEqual(["deal-owner"]);
    expect(one.calls).toEqual([{ fn: "alert_booking_recipient", args: { p_booking: "b1" } }]);
    expect(await bookingHeldRecipients(fakeDb(null).db, { bookingId: "b1" })).toEqual([]);
  });

  it("an accepted invitation: whoever sent it, never the person who accepted", async () => {
    const { db, calls } = fakeDb([{ user_id: "owner", org_id: ORG, is_staff: false }]);
    expect(await inviteAcceptedRecipients(db, { invitationId: "i1", actorId: "newcomer" }))
      .toEqual([{ userId: "owner", orgId: ORG, isStaff: false }]);
    expect(calls).toEqual([{ fn: "alert_invite_recipient", args: { p_invitation: "i1" } }]);
    const self = fakeDb([{ user_id: "same", org_id: ORG, is_staff: false }]);
    expect(await inviteAcceptedRecipients(self.db, { invitationId: "i1", actorId: "same" })).toEqual([]);
  });

  it("an empty answer means nobody; a database error is never mistaken for nobody", async () => {
    expect(await approvalSentRecipients(fakeDb(null).db, { orgId: ORG, actorId: null })).toEqual([]);
    const broken = fakeDb(null, { message: "permission denied", code: "42501" });
    await expect(approvalSentRecipients(broken.db, { orgId: ORG, actorId: null })).rejects.toBeInstanceOf(RecipientError);
    await expect(bookingHeldRecipients(broken.db, { bookingId: "b" })).rejects.toMatchObject({ code: "42501" });
  });
});
