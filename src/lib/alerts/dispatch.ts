// Sending the alerts for one event, without ever getting in the way of the
// person's action.
//
// A server action calls alertAfter({ type: ..., ... }) AFTER its main write
// succeeded. alertAfter hands the work to Next.js's after(), which runs it
// once the response has gone back to the browser, so the person never waits
// for emails or push alerts. Any failure (database, email, push) is caught
// and logged as a short code only ("alert failed message 42501"): never the
// message, the person or any secret. The action itself always stands.
//
// Note: after() is best effort (if the server stops, the alert is lost).
// The Build spec's job queue, which retries, comes with stage 3's worker.
import "server-only";
import { after } from "next/server";
import { createAdminClient } from "../supabase/admin";
import { notify, type Payload } from "../notifications/notify";
import type { Kind } from "../notifications/routing";
import { content, type AlertContent } from "./content";
import { billingAlertPlan, type BillingAlertEvent } from "../billing/alerts";
import { intakeAlertPlan, type IntakeAlertEvent } from "../intake/alerts";
import { newWorkAlertPlan, type NewWorkAlertEvent } from "../new-work/alerts";
import { orderAlertPlan, type OrderAlertEvent } from "../orders/alerts";
import { referralAlertPlan, type ReferralAlertEvent } from "../referrals/alerts";
import { partnerAlertPlan, type PartnerAlertEvent } from "../payouts/alerts";
import {
  approvalDecidedRecipients, approvalSentRecipients, bookingHeldRecipients, inviteAcceptedRecipients,
  loginRevealedRecipients, messageRecipients, teamFileRecipients, type RecipientDb,
} from "./recipients";

// The events that alert someone. actorId: the person who did it (never alerted).
export type AlertEvent =
  | { type: "approvalSent"; orgId: string; itemId: string; newVersion: boolean; actorId: string | null }
  | { type: "approvalDecided"; orgId: string; decision: "approved" | "changes_requested"; actorId: string | null }
  | { type: "message"; orgId: string; threadId: string; fromTeam: boolean; actorId: string | null }
  | { type: "teamFile"; orgId: string; actorIsStaff: boolean; actorId: string | null }
  | { type: "loginRevealed"; orgId: string; actorId: string | null }
  | { type: "bookingHeld"; bookingId: string; orgId: string | null }
  | { type: "inviteAccepted"; invitationId: string; actorId: string | null }
  | BillingAlertEvent // care plan payment failed / past due, paid booking not confirmed (src/lib/billing/alerts.ts)
  | IntakeAlertEvent // a lead's brief is ready, a visitor left their details (src/lib/intake/alerts.ts)
  | NewWorkAlertEvent // a client sent a new-work request (src/lib/new-work/alerts.ts)
  | OrderAlertEvent // someone ordered, or asked for a price (src/lib/orders/alerts.ts)
  | ReferralAlertEvent // referral joined, reward earned, lead registered (src/lib/referrals/alerts.ts)
  | PartnerAlertEvent; // partners and cash payouts (src/lib/payouts/alerts.ts)

// What sendAlert needs from the outside world (the tests pass pretend ones).
export type AlertDeps = {
  db: RecipientDb;
  orgName: (orgId: string) => Promise<string | null>;
  notify: (userId: string, kind: Kind, payload: Payload) => Promise<unknown>;
};

// Who gets what, for one event: a list of (person, alert).
async function plan(event: AlertEvent, deps: AlertDeps): Promise<{ userId: string; alert: AlertContent }[]> {
  const each = (ids: string[], alert: AlertContent) => ids.map((userId) => ({ userId, alert }));
  switch (event.type) {
    case "approvalSent":
      return each(await approvalSentRecipients(deps.db, event), content.approvalSent(event));
    case "approvalDecided": {
      const ids = await approvalDecidedRecipients(deps.db, event);
      return ids.length ? each(ids, content.approvalDecided({ ...event, orgName: await deps.orgName(event.orgId) })) : [];
    }
    case "message": {
      const ids = await messageRecipients(deps.db, event);
      if (!ids.length) return [];
      // The company name is only shown to the team.
      const orgName = event.fromTeam ? null : await deps.orgName(event.orgId);
      return each(ids, content.message({ ...event, orgName }));
    }
    case "teamFile":
      return each(await teamFileRecipients(deps.db, event), content.teamFile(event));
    case "loginRevealed":
      return each(await loginRevealedRecipients(deps.db, event), content.loginRevealed(event));
    case "bookingHeld":
      return each(await bookingHeldRecipients(deps.db, event), content.bookingHeld(event));
    case "inviteAccepted": {
      const out = [];
      for (const r of await inviteAcceptedRecipients(deps.db, event)) {
        const orgName = r.orgId && r.isStaff ? await deps.orgName(r.orgId) : null;
        out.push({ userId: r.userId, alert: content.inviteAccepted({ orgId: r.orgId, orgName, isStaff: r.isStaff }) });
      }
      return out;
    }
    case "billingPaymentFailed":
    case "billingPlanOffered":
    case "billingPaymentReturned":
    case "billingPlanPastDue":
    case "billingConfirmFailed":
      return billingAlertPlan(event, deps.db);
    case "leadBrief":
    case "chatContact":
      return intakeAlertPlan(event, deps.db);
    case "newWorkSubmitted":
      return newWorkAlertPlan(event, deps.db, deps.orgName);
    case "orderPlaced":
    case "orderCancelled":
    case "sessionUnbooked":
    case "sessionToSign":
    case "signedCopyFailed":
      return orderAlertPlan(event, deps.db);
    case "referralJoined":
    case "referralRewardEarned":
    case "referralLeadRegistered":
      return referralAlertPlan(event, deps.db);
    case "partnerReferralJoined":
    case "partnerRewardEarned":
    case "payoutSent":
    case "partnerApplied":
    case "payoutsWaiting":
    case "payoutFailed":
      return partnerAlertPlan(event, deps.db);
  }
}

// A short, safe code for the log: a database or provider error code, or "error".
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? code : "error";
}

// Sends every alert for one event. Never throws. Returns how many people
// were alerted (for tests). One person's failure does not stop the others.
export async function sendAlert(event: AlertEvent, deps: AlertDeps): Promise<number> {
  let sent = 0;
  try {
    for (const { userId, alert } of await plan(event, deps)) {
      try {
        const { kind, title, body, link, orgId } = alert;
        await deps.notify(userId, kind, { title, body, link, orgId });
        sent++;
      } catch (error) {
        console.error("alert failed", event.type, errorCode(error));
      }
    }
  } catch (error) {
    console.error("alert failed", event.type, errorCode(error));
  }
  return sent;
}

// The real outside world: the server's secret-key client and notify().
function realDeps(): AlertDeps {
  const db = createAdminClient();
  return {
    db,
    async orgName(orgId) {
      const { data } = await db.from("organizations").select("name").eq("id", orgId).maybeSingle();
      return (data as { name?: string } | null)?.name ?? null;
    },
    notify: (userId, kind, payload) => notify(userId, kind, payload),
  };
}

// For server actions and route handlers: send the alerts for this event
// after the response. Never throws, never delays the action.
export function alertAfter(event: AlertEvent): void {
  try {
    after(async () => {
      let deps: AlertDeps;
      try {
        deps = realDeps();
      } catch (error) {
        // The server key is not set (local work without it): no alerts.
        console.error("alert failed", event.type, errorCode(error));
        return;
      }
      await sendAlert(event, deps);
    });
  } catch (error) {
    // after() works only while answering a request; outside one, skip.
    console.error("alert failed", event.type, errorCode(error));
  }
}
