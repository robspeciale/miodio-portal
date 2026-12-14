// What each alert says, and where it links. The words live in
// messages/en.json under "alerts.events".
//
// Rules for every alert (they end up in emails, push alerts and later texts):
//   * say WHAT happened and link to the page; never copy private content
//     (no message text, no file names, no item titles, no saved-login data);
//   * to a client, it is always "the team", never a person's name;
//   * to the team, the client's company name says which client it is.
// Tests: tests/alerts-content.test.ts.
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { Kind } from "../notifications/routing";

const t = createTranslator({ locale: "en", messages, namespace: "alerts.events" });

export type AlertContent = { kind: Kind; title: string; body: string; link: string; orgId?: string };

// A company name for a team alert, or "A client" when it could not be read.
// Kept short, as notifications.title allows 200 characters.
const org = (name: string | null | undefined) => (name?.trim() || t("someClient")).slice(0, 120);

export const content = {
  // To the client: something new to approve (version 1), or a new version.
  approvalSent(e: { orgId: string; itemId: string; newVersion: boolean }): AlertContent {
    const key = e.newVersion ? "approvalVersion" : "approvalSent";
    return { kind: "approvals", title: t(`${key}.title`), body: t(`${key}.body`), link: `/approvals/${e.itemId}`, orgId: e.orgId };
  },

  // To the assigned managers: the client decided.
  approvalDecided(e: { orgId: string; orgName: string | null; decision: "approved" | "changes_requested" }): AlertContent {
    const key = e.decision === "approved" ? "approvalApproved" : "approvalChanges";
    return {
      kind: "approvals", title: t(`${key}.title`, { org: org(e.orgName) }), body: t(`${key}.body`),
      link: `/team/clients/${e.orgId}`, orgId: e.orgId,
    };
  },

  // A new message. To the client: from the team, linking the thread. To the
  // managers: from the client, linking the client's workspace (the team has
  // no conversation screen yet).
  message(e: { orgId: string; threadId: string; fromTeam: boolean; orgName: string | null }): AlertContent {
    return e.fromTeam
      ? { kind: "messages", title: t("teamMessage.title"), body: t("teamMessage.body"), link: `/messages/${e.threadId}`, orgId: e.orgId }
      : {
          kind: "messages", title: t("clientMessage.title", { org: org(e.orgName) }), body: t("clientMessage.body"),
          link: `/team/clients/${e.orgId}`, orgId: e.orgId,
        };
  },

  // To the client: the team uploaded a file.
  teamFile(e: { orgId: string }): AlertContent {
    return { kind: "projects", title: t("teamFile.title"), body: t("teamFile.body"), link: "/files", orgId: e.orgId };
  },

  // To the client's Owners: a security alert, which cannot be switched off.
  loginRevealed(e: { orgId: string }): AlertContent {
    return { kind: "security", title: t("loginRevealed.title"), body: t("loginRevealed.body"), link: "/account/access", orgId: e.orgId };
  },

  // To the deal's owner: a held Strategy Session needs the payment link.
  bookingHeld(e: { orgId: string | null }): AlertContent {
    return {
      kind: "projects", title: t("bookingHeld.title"), body: t("bookingHeld.body"),
      link: e.orgId ? `/team/leads/${e.orgId}` : "/team/leads", orgId: e.orgId ?? undefined,
    };
  },

  // To whoever invited: the invitation was accepted.
  inviteAccepted(e: { orgId: string | null; orgName: string | null; isStaff: boolean }): AlertContent {
    if (!e.orgId) {
      return { kind: "projects", title: t("inviteAcceptedTeam.title"), body: t("inviteAcceptedTeam.body"), link: "/team" };
    }
    if (e.isStaff) {
      return {
        kind: "projects", title: t("inviteAcceptedOrg.title", { org: org(e.orgName) }), body: t("inviteAcceptedOrg.body"),
        link: `/team/clients/${e.orgId}`, orgId: e.orgId,
      };
    }
    return { kind: "projects", title: t("inviteAcceptedClient.title"), body: t("inviteAcceptedClient.body"), link: "/home", orgId: e.orgId };
  },
};
