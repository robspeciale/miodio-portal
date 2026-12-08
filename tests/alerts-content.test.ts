// Unit tests for what alerts say and how they are sent:
//   * src/lib/alerts/content.ts: each event's words and link;
//   * src/lib/email/templates/*: the branded email around them;
//   * src/lib/alerts/dispatch.ts: sendAlert never throws, never alerts the
//     person who acted, and logs only a short code.
// The main promise tested: no private content (message text, file names,
// item titles, saved-login data) ever reaches an alert, an email or a log.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { content, type AlertContent } from "../src/lib/alerts/content";
import { alertAfter, errorCode, sendAlert, type AlertDeps, type AlertEvent } from "../src/lib/alerts/dispatch";
import { alertEmail } from "../src/lib/email/templates/alert";
import { digestEmail } from "../src/lib/email/templates/digest";
import { CONTACT_EMAIL, portalUrl } from "../src/lib/email/templates/layout";
import type { RecipientDb } from "../src/lib/alerts/recipients";

const ORG = "a0000000-0000-4000-8000-00000000000a";
const ITEM = "b0000000-0000-4000-8000-00000000000b";

// Every alert the portal can send, with the words a CLIENT reads marked.
const all: { name: string; toClient: boolean; c: AlertContent }[] = [
  { name: "approval sent", toClient: true, c: content.approvalSent({ orgId: ORG, itemId: ITEM, newVersion: false }) },
  { name: "new version", toClient: true, c: content.approvalSent({ orgId: ORG, itemId: ITEM, newVersion: true }) },
  { name: "approved", toClient: false, c: content.approvalDecided({ orgId: ORG, orgName: "Acme", decision: "approved" }) },
  { name: "changes", toClient: false, c: content.approvalDecided({ orgId: ORG, orgName: "Acme", decision: "changes_requested" }) },
  { name: "team message", toClient: true, c: content.message({ orgId: ORG, threadId: ITEM, fromTeam: true, orgName: null }) },
  { name: "client message", toClient: false, c: content.message({ orgId: ORG, threadId: ITEM, fromTeam: false, orgName: "Acme" }) },
  { name: "team file", toClient: true, c: content.teamFile({ orgId: ORG }) },
  { name: "login revealed", toClient: true, c: content.loginRevealed({ orgId: ORG }) },
  { name: "booking held", toClient: false, c: content.bookingHeld({ orgId: ORG }) },
  { name: "invite (client)", toClient: true, c: content.inviteAccepted({ orgId: ORG, orgName: null, isStaff: false }) },
  { name: "invite (team, company)", toClient: false, c: content.inviteAccepted({ orgId: ORG, orgName: "Acme", isStaff: true }) },
  { name: "invite (team)", toClient: false, c: content.inviteAccepted({ orgId: null, orgName: null, isStaff: true }) },
];

describe("what each alert says", () => {
  it.each(all)("$name: short, no em-dash, links a portal page", ({ c }) => {
    expect(c.title.length).toBeLessThanOrEqual(200);
    expect(c.body.length).toBeLessThanOrEqual(1000);
    expect(`${c.title} ${c.body}`).not.toMatch(/—/);
    expect(c.link).toMatch(/^\/[a-z]/);
  });

  it("client alerts speak of \"the team\" when the team did something, never a person", () => {
    for (const { name, c } of all.filter((a) => a.toClient && !a.name.startsWith("invite"))) {
      expect(c.title.toLowerCase(), name).toContain("the team");
    }
  });

  it("links and kinds point where each person can look", () => {
    const byName = Object.fromEntries(all.map((a) => [a.name, a.c]));
    expect(byName["approval sent"]).toMatchObject({ kind: "approvals", link: `/approvals/${ITEM}` });
    expect(byName["approved"]).toMatchObject({ kind: "approvals", link: `/team/clients/${ORG}`, title: "Acme approved an item" });
    expect(byName["team message"]).toMatchObject({ kind: "messages", link: `/messages/${ITEM}` });
    expect(byName["client message"]).toMatchObject({ kind: "messages", title: "New message from Acme" });
    expect(byName["login revealed"]).toMatchObject({ kind: "security", link: "/account/access" });
    expect(byName["booking held"]).toMatchObject({ link: `/team/leads/${ORG}` });
    expect(content.bookingHeld({ orgId: null }).link).toBe("/team/leads");
    // A company with no name still says which kind of thing happened.
    expect(content.approvalDecided({ orgId: ORG, orgName: "  ", decision: "approved" }).title).toBe("A client approved an item");
  });
});

describe("the emails", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("one alert: subject, button to the PORTAL_URL page, settings link, contact, no private content", () => {
    vi.stubEnv("PORTAL_URL", "https://portal.example.test/");
    for (const { c } of all) {
      const email = alertEmail({ to: "ann@example.test", title: c.title, body: c.body, link: c.link, notificationId: "n1" });
      expect(email.subject).toBe(c.title);
      expect(email.html).toContain(`href="https://portal.example.test${c.link}"`);
      expect(email.text).toContain(`https://portal.example.test${c.link}`);
      expect(email.html).toContain("https://portal.example.test/account/notifications");
      expect(email.html).toContain(`mailto:${CONTACT_EMAIL}`);
      expect(email.text).toContain(CONTACT_EMAIL);
      expect(email.html).toContain("MioDio");
      expect(email.idempotencyKey).toBe("notification/n1");
    }
  });

  it("escapes every piece of text, so a company name cannot add markup", () => {
    const c = content.message({ orgId: ORG, threadId: ITEM, fromTeam: false, orgName: "<img src=x onerror=alert(1)>" });
    const email = alertEmail({ to: "m@example.test", title: c.title, body: c.body, link: c.link, notificationId: "n2" });
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain("&lt;img");
  });

  it("a link outside the portal becomes the home page", () => {
    expect(portalUrl("//evil.example")).toBe("https://app.miodiollc.com/home");
    expect(portalUrl("https://evil.example")).toBe("https://app.miodiollc.com/home");
    expect(portalUrl("/files")).toBe("https://app.miodiollc.com/files");
  });

  it("the digest lists each alert with its link inside the same frame", () => {
    const email = digestEmail("ann@example.test", [
      { deliveryId: "d1", title: "The team shared a new file", body: null, link: "/files" },
      { deliveryId: "d2", title: "New message from the team", body: "Open the conversation.", link: "/messages/1" },
    ]);
    expect(email.subject).toBe("Your MioDio daily summary: 2 updates");
    expect(email.html).toContain("https://app.miodiollc.com/messages/1");
    expect(email.text).toContain("- The team shared a new file: https://app.miodiollc.com/files");
    expect(email.html).toContain(`mailto:${CONTACT_EMAIL}`);
    expect(email.idempotencyKey).toBe("digest/d1");
  });
});

describe("sendAlert", () => {
  // A pretend outside world: the database answers with `ids` for every audience.
  function deps(ids: string[] | Error, notifyFails: string[] = []) {
    const sent: { userId: string; kind: string; payload: Record<string, unknown> }[] = [];
    const db: RecipientDb = {
      rpc: async (fn) => {
        if (ids instanceof Error) return { data: null, error: { message: ids.message, code: "42501" } };
        if (fn === "alert_booking_recipient") return { data: ids[0] ?? null, error: null };
        if (fn === "alert_invite_recipient") return { data: ids.map((u) => ({ user_id: u, org_id: ORG, is_staff: true })), error: null };
        return { data: ids.map((user_id) => ({ user_id })), error: null };
      },
    };
    const d: AlertDeps = {
      db,
      orgName: async () => "Acme",
      notify: async (userId, kind, payload) => {
        if (notifyFails.includes(userId)) throw Object.assign(new Error("secret message body here"), { code: "23514" });
        sent.push({ userId, kind, payload: payload as Record<string, unknown> });
      },
    };
    return { d, sent };
  }

  // One of each event, each carrying a "secret" the alert must never repeat
  // (as an event would if someone passed a message body or file name in).
  const SECRET = "Top secret: the password is hunter2";
  const events: AlertEvent[] = [
    { type: "approvalSent", orgId: ORG, itemId: ITEM, newVersion: false, actorId: "staff" },
    { type: "approvalDecided", orgId: ORG, decision: "approved", actorId: "owner" },
    { type: "message", orgId: ORG, threadId: ITEM, fromTeam: true, actorId: "staff" },
    { type: "message", orgId: ORG, threadId: ITEM, fromTeam: false, actorId: "owner" },
    { type: "teamFile", orgId: ORG, actorIsStaff: true, actorId: "staff" },
    { type: "loginRevealed", orgId: ORG, actorId: "staff" },
    { type: "bookingHeld", bookingId: ITEM, orgId: ORG },
    { type: "inviteAccepted", invitationId: ITEM, actorId: "newcomer" },
  ];

  it.each(events)("$type: alerts everyone named except the actor, with no private content", async (event) => {
    const { d, sent } = deps(["person-1", "staff", "owner"]);
    await sendAlert({ ...event, body: SECRET } as unknown as AlertEvent, d);
    const actor = "actorId" in event ? event.actorId : null;
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((s) => s.userId)).not.toContain(actor);
    expect(JSON.stringify(sent)).not.toContain("hunter2");
  });

  it("a security alert for a revealed login is of the kind that cannot be switched off", async () => {
    const { d, sent } = deps(["owner"]);
    await sendAlert({ type: "loginRevealed", orgId: ORG, actorId: "staff" }, d);
    expect(sent).toEqual([{ userId: "owner", kind: "security", payload: expect.objectContaining({ link: "/account/access", orgId: ORG }) }]);
  });

  it("never throws: a database failure or one person's failed send only logs a short code", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = deps(new Error("permission denied for table org_members"));
    await expect(sendAlert(events[0], broken.d)).resolves.toBe(0);
    expect(log).toHaveBeenLastCalledWith("alert failed", "approvalSent", "42501");

    const partly = deps(["a", "b", "c"], ["b"]);
    await expect(sendAlert(events[0], partly.d)).resolves.toBe(2);
    expect(partly.sent.map((s) => s.userId)).toEqual(["a", "c"]);
    expect(log).toHaveBeenLastCalledWith("alert failed", "approvalSent", "23514");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret message body");
    log.mockRestore();
  });

  it("error codes in the log are short and safe", () => {
    expect(errorCode({ code: "42501" })).toBe("42501");
    expect(errorCode(new Error("ann@example.test is not allowed"))).toBe("error");
    expect(errorCode({ code: "a very long code with spaces and an email ann@example.test" })).toBe("error");
  });

  it("alertAfter outside a request does not throw (the action always stands)", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => alertAfter(events[0])).not.toThrow();
    log.mockRestore();
  });
});
