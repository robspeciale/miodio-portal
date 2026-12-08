// Who hears about what, and how: the rules notify() follows, kept here as
// plain functions with no database or network, so they can be tested alone
// (tests/notify.test.ts).

// The kinds of event (rows of the "Alerts" table on the settings screen).
// Same list as the database's public.notification_kind.
export const KINDS = ["approvals", "messages", "billing", "projects", "results", "security"] as const;
export type Kind = (typeof KINDS)[number];

// The ways to hear about an event. "in_app" is the alert list in the portal.
export const CHANNELS = ["in_app", "email", "sms", "push"] as const;
export type Channel = (typeof CHANNELS)[number];

export type Prefs = { in_app: boolean; email: boolean; sms: boolean; push: boolean; digest: boolean };

// What someone gets before they change anything: alerts in the portal and by
// email, right away. Texts and push are opt-in.
export const DEFAULT_PREFS: Prefs = { in_app: true, email: true, sms: false, push: false, digest: false };

// Security alerts (new sign-in, factor changed, credential revealed) always go
// in the portal and by email, and cannot be switched off (Build spec, flow 9).
export const LOCKED_ON: Kind = "security";
// These always email right away, never in the daily digest (settings mockup).
export const ALWAYS_INSTANT: readonly Kind[] = ["approvals", "security"];

// A person's real choices for one kind: their saved row (if any) over the
// defaults, with the two fixed rules above applied on top.
export function effectivePrefs(kind: Kind, saved?: Partial<Prefs> | null): Prefs {
  const p = { ...DEFAULT_PREFS, ...(saved ?? {}) };
  if (kind === LOCKED_ON) {
    p.in_app = true;
    p.email = true;
  }
  if (ALWAYS_INSTANT.includes(kind)) p.digest = false;
  return p;
}

// The record of one planned send, written to notification_deliveries.
export type PlannedDelivery = {
  channel: "email" | "sms" | "push";
  status: "queued" | "waiting_digest" | "not_sent" | "skipped";
  detail: string | null;
};

// Why a text or push was not sent: Twilio waits for the carrier registration
// (A2P 10DLC); push needs the VAPID keys (src/lib/push/send.ts).
export const NOT_SET_UP = "not sent yet: channel not set up";
// Push is set up, but the person has not turned on phone alerts on any device.
export const NO_DEVICE = "skipped: no device with phone alerts on";

// Decides, for one person and one event, whether it shows in the portal and
// which sends to record. Nothing is sent here.
export function planDeliveries(
  kind: Kind,
  saved: Partial<Prefs> | null | undefined,
  // pushDevices: how many devices have phone alerts on, or undefined when
  // push is not set up on the server (no VAPID keys).
  recipient: { hasEmail: boolean; pushDevices?: number },
): { inApp: boolean; deliveries: PlannedDelivery[] } {
  const p = effectivePrefs(kind, saved);
  const deliveries: PlannedDelivery[] = [];
  if (p.email) {
    if (!recipient.hasEmail) deliveries.push({ channel: "email", status: "skipped", detail: "skipped: no email address" });
    else if (p.digest) deliveries.push({ channel: "email", status: "waiting_digest", detail: null });
    else deliveries.push({ channel: "email", status: "queued", detail: null });
  }
  if (p.sms) deliveries.push({ channel: "sms", status: "not_sent", detail: NOT_SET_UP });
  if (p.push) {
    if (recipient.pushDevices === undefined) deliveries.push({ channel: "push", status: "not_sent", detail: NOT_SET_UP });
    else if (recipient.pushDevices === 0) deliveries.push({ channel: "push", status: "skipped", detail: NO_DEVICE });
    else deliveries.push({ channel: "push", status: "queued", detail: null });
  }
  return { inApp: p.in_app, deliveries };
}

// Is it the person's chosen digest hour right now, in their own time zone?
// (The job worker asks this every hour; see sendDueDigests in notify.ts.)
export function isDigestHour(timeZone: string, digestHour: number, now: Date): boolean {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now),
  );
  return hour === digestHour;
}
