// notify(): the one way the portal tells a person something happened.
//
//   notify(userId, "approvals", { title: "Home page copy is ready for you", link: "/approvals/123", orgId })
//
// What it does, in order (Build spec, flow 9):
//   1. Reads the person's choices for this kind of event (or the defaults).
//   2. Writes the in-app alert (notifications).
//   3. Records one delivery per chosen channel (notification_deliveries):
//        email  -> sent now through Resend, or held for the daily digest;
//                  with no RESEND_API_KEY it is recorded "skipped: no key".
//        text   -> recorded "not sent yet: channel not set up" (Twilio waits
//                  for the carrier registration).
//        push   -> sent now to every device where the person turned on phone
//                  alerts (src/lib/push/send.ts); with no VAPID keys it is
//                  recorded "not sent yet: channel not set up", and with no
//                  device "skipped: no device with phone alerts on".
//   4. Records each email's and push's result (sent, failed, skipped).
//      Devices that are no longer subscribed (the push service answers 404
//      or 410) are removed, so they are not tried again.
//
// Server only: it uses the server secret key, because people cannot create
// alerts for each other ("Insert: Server"). The CALLER must already have
// checked that the event is real and that this person may hear about it.
// Titles and bodies arrive already written in the reader's words, and must
// hold no sensitive detail (they can end up in an email or a text).
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml, sendEmail, type SendResult } from "../email/resend";
import { sendPush, vapidDetails, type PushMessage, type PushTarget, type VapidDetails } from "../push/send";
import { effectivePrefs, isDigestHour, planDeliveries, type Kind, type PlannedDelivery, type Prefs } from "./routing";
import { supabaseStore } from "./store";

export type Payload = {
  title: string;
  body?: string;
  link?: string;   // a page in the portal, such as "/approvals/123"
  orgId?: string;  // the client company this is about, if any
};

// What notify() needs from the database. The real one is in ./store.ts; the
// tests pass a pretend one.
export type Recipient = { email: string | null; prefs: Partial<Record<Kind, Partial<Prefs>>> };
export type DeliveryPatch = {
  status: "sent" | "failed" | "skipped";
  detail?: string | null;
  provider?: "resend" | "web_push";
  provider_message_id?: string | null;
  attempts?: number;
  sent_at?: string | null;
};
export type DigestItem = { deliveryId: string; title: string; body: string | null; link: string | null };
export interface NotifyStore {
  loadRecipient(userId: string): Promise<Recipient | null>;
  insertNotification(row: {
    user_id: string; org_id: string | null; kind: Kind; title: string;
    body: string | null; link: string | null; in_app: boolean;
  }): Promise<string>;
  insertDeliveries(rows: (PlannedDelivery & { notification_id: string; user_id: string; org_id: string | null })[]):
    Promise<{ id: string; channel: string; status: string }[]>;
  updateDelivery(id: string, patch: DeliveryPatch): Promise<void>;
  listDigestItems(userId: string): Promise<DigestItem[]>;
  listDigestUsers(): Promise<{ userId: string; timeZone: string; digestHour: number }[]>;
  // The person's devices with phone alerts on (push_subscriptions).
  listPushSubscriptions(userId: string): Promise<PushTarget[]>;
  removePushSubscription(id: string): Promise<void>;
  markPushSubscriptionUsed(id: string): Promise<void>;
}

// The portal's own address, for links in emails (jobs run without a browser
// request, so it cannot be read from one).
const portalUrl = () => (process.env.PORTAL_URL || "https://app.miodiollc.com").replace(/\/$/, "");
const t = createTranslator({ locale: "en", messages, namespace: "notifications.email" });

// Turns a send result into the row update that records it.
export function resultPatch(result: SendResult, now = new Date()): DeliveryPatch {
  if (result.status === "sent") {
    return { status: "sent", provider: "resend", provider_message_id: result.id, attempts: 1, sent_at: now.toISOString(), detail: null };
  }
  if (result.status === "skipped") return { status: "skipped", detail: `skipped: ${result.reason}` };
  return { status: "failed", provider: "resend", attempts: 1, detail: result.reason };
}

// One alert as an email: the title, the short text and a button to the page.
function alertEmail(to: string, p: Payload, notificationId: string) {
  const url = `${portalUrl()}${p.link ?? "/home"}`;
  const settings = `${portalUrl()}/account/notifications`;
  const html = [
    `<h2>${escapeHtml(p.title)}</h2>`,
    p.body ? `<p>${escapeHtml(p.body)}</p>` : "",
    `<p><a href="${escapeHtml(url)}">${escapeHtml(t("open"))}</a></p>`,
    `<p>${escapeHtml(t("footer"))} <a href="${escapeHtml(settings)}">${escapeHtml(t("settingsLink"))}</a></p>`,
  ].join("\n");
  const text = [p.title, p.body ?? "", `${t("open")}: ${url}`, "", `${t("footer")} ${settings}`].join("\n");
  return { to, subject: p.title, html, text, idempotencyKey: `notification/${notificationId}` };
}

// Sends one alert to each of the person's devices, removes the devices that
// are gone, and returns the row update that records how it went.
export async function pushToDevices(
  devices: PushTarget[], message: PushMessage, vapid: VapidDetails, store: NotifyStore, now = new Date(),
): Promise<DeliveryPatch> {
  const results = await Promise.all(devices.map((d) => sendPush(d, message, vapid)));
  let sent = 0;
  let gone = 0;
  let reason = "";
  for (const [i, result] of results.entries()) {
    if (result.status === "sent") {
      sent++;
      await store.markPushSubscriptionUsed(devices[i].id);
    } else if (result.status === "gone") {
      gone++;
      await store.removePushSubscription(devices[i].id);
    } else {
      reason ||= result.reason;
    }
  }
  const removed = gone ? `; ${gone} no longer subscribed, removed` : "";
  if (sent > 0) {
    return {
      status: "sent", provider: "web_push", attempts: 1, sent_at: now.toISOString(),
      detail: sent === devices.length ? null : `sent to ${sent} of ${devices.length} devices${removed}`,
    };
  }
  if (gone === devices.length) return { status: "skipped", detail: "skipped: device no longer subscribed, removed" };
  return { status: "failed", provider: "web_push", attempts: 1, detail: `${reason}${removed}` };
}

export async function notify(userId: string, kind: Kind, payload: Payload, store: NotifyStore = supabaseStore()): Promise<string | null> {
  const recipient = await store.loadRecipient(userId);
  if (!recipient) return null; // no such person (account removed)

  // Push: only look up the person's devices when they want push for this
  // kind and the server has its VAPID keys.
  const vapid = effectivePrefs(kind, recipient.prefs[kind]).push ? vapidDetails() : null;
  const devices = vapid ? await store.listPushSubscriptions(userId) : [];
  const plan = planDeliveries(kind, recipient.prefs[kind], {
    hasEmail: !!recipient.email,
    pushDevices: vapid ? devices.length : undefined,
  });
  // Every channel switched off: nothing to show or send.
  if (!plan.inApp && plan.deliveries.length === 0) return null;

  const orgId = payload.orgId ?? null;
  const notificationId = await store.insertNotification({
    user_id: userId, org_id: orgId, kind, title: payload.title,
    body: payload.body ?? null, link: payload.link ?? null, in_app: plan.inApp,
  });
  if (plan.deliveries.length === 0) return notificationId;

  const rows = await store.insertDeliveries(
    plan.deliveries.map((d) => ({ ...d, notification_id: notificationId, user_id: userId, org_id: orgId })),
  );
  // Send the emails and push alerts that go out right away, and record each result.
  for (const row of rows) {
    if (row.status !== "queued") continue;
    if (row.channel === "email" && recipient.email) {
      const result = await sendEmail(alertEmail(recipient.email, payload, notificationId));
      await store.updateDelivery(row.id, resultPatch(result));
    } else if (row.channel === "push" && vapid) {
      // The tag lets a later alert about the same event replace this one on the phone.
      const message = { title: payload.title, body: payload.body, link: payload.link ?? "/home", tag: notificationId };
      await store.updateDelivery(row.id, await pushToDevices(devices, message, vapid, store));
    }
  }
  return notificationId;
}

// The daily digest for one person: every email held for it, in one message.
export async function sendDailyDigest(userId: string, store: NotifyStore = supabaseStore()): Promise<number> {
  const items = await store.listDigestItems(userId);
  if (items.length === 0) return 0;
  const recipient = await store.loadRecipient(userId);
  let patch: DeliveryPatch = { status: "skipped", detail: "skipped: no email address" };
  if (recipient?.email) {
    const result = await sendEmail({
      to: recipient.email,
      subject: t("digestSubject", { count: items.length }),
      html: [
        `<h2>${escapeHtml(t("digestTitle"))}</h2>`,
        "<ul>",
        ...items.map((i) => `<li><a href="${escapeHtml(portalUrl() + (i.link ?? "/home"))}">${escapeHtml(i.title)}</a>` +
          (i.body ? `<br>${escapeHtml(i.body)}` : "") + "</li>"),
        "</ul>",
        `<p>${escapeHtml(t("footer"))} <a href="${escapeHtml(portalUrl())}/account/notifications">${escapeHtml(t("settingsLink"))}</a></p>`,
      ].join("\n"),
      text: [t("digestTitle"), ...items.map((i) => `- ${i.title}: ${portalUrl()}${i.link ?? "/home"}`)].join("\n"),
      // One digest email per batch, even if the job runs twice.
      idempotencyKey: `digest/${items[0].deliveryId}`,
    });
    patch = resultPatch(result);
  }
  for (const item of items) await store.updateDelivery(item.deliveryId, patch);
  return items.length;
}

// For the job worker, once an hour: sends the digest of everyone whose
// chosen hour it is now, in their own time zone. Returns how many people.
export async function sendDueDigests(now = new Date(), store: NotifyStore = supabaseStore()): Promise<number> {
  const due = (await store.listDigestUsers()).filter((u) => isDigestHour(u.timeZone, u.digestHour, now));
  for (const u of due) await sendDailyDigest(u.userId, store);
  return due.length;
}
