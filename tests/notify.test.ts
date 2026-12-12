// The notification rules: who hears about what, and how (routing.ts), and
// notify() itself with a pretend database and a pretend Resend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createECDH, randomBytes } from "node:crypto";
import { generateVAPIDKeys } from "web-push";
import { effectivePrefs, isDigestHour, NO_DEVICE, NOT_SET_UP, planDeliveries } from "../src/lib/notifications/routing";

vi.mock("server-only", () => ({}));
const { notify, sendDailyDigest, sendDueDigests, resultPatch } = await import("../src/lib/notifications/notify");
type Store = import("../src/lib/notifications/notify").NotifyStore;

describe("planDeliveries (routing)", () => {
  it("with no saved choices: in the portal and by email right away; no text, no push", () => {
    expect(planDeliveries("messages", null, { hasEmail: true })).toEqual({
      inApp: true,
      deliveries: [{ channel: "email", status: "queued", detail: null }],
    });
  });

  it("texts and push are recorded as not sent yet, because those channels are not set up", () => {
    const plan = planDeliveries("billing", { sms: true, push: true }, { hasEmail: true });
    expect(plan.deliveries).toEqual([
      { channel: "email", status: "queued", detail: null },
      { channel: "sms", status: "not_sent", detail: NOT_SET_UP },
      { channel: "push", status: "not_sent", detail: NOT_SET_UP },
    ]);
    expect(NOT_SET_UP).toBe("not sent yet: channel not set up");
  });

  it("push: queued when devices have phone alerts on, skipped when none, not set up without keys", () => {
    const push = (pushDevices?: number) =>
      planDeliveries("approvals", { email: false, push: true }, { hasEmail: true, pushDevices }).deliveries;
    expect(push(undefined)).toEqual([{ channel: "push", status: "not_sent", detail: NOT_SET_UP }]);
    expect(push(0)).toEqual([{ channel: "push", status: "skipped", detail: NO_DEVICE }]);
    expect(push(2)).toEqual([{ channel: "push", status: "queued", detail: null }]);
  });

  it("push switched off: no push is planned, whatever devices exist", () => {
    expect(planDeliveries("messages", { push: false }, { hasEmail: false, pushDevices: 3 }).deliveries
      .some((d) => d.channel === "push")).toBe(false);
  });

  it("daily digest: the email waits for the digest", () => {
    expect(planDeliveries("projects", { digest: true }, { hasEmail: true }).deliveries)
      .toEqual([{ channel: "email", status: "waiting_digest", detail: null }]);
  });

  it("approvals and security always email right away, even with the digest on", () => {
    expect(planDeliveries("approvals", { digest: true }, { hasEmail: true }).deliveries[0].status).toBe("queued");
    expect(planDeliveries("security", { digest: true }, { hasEmail: true }).deliveries[0].status).toBe("queued");
  });

  it("security alerts cannot be switched off", () => {
    const plan = planDeliveries("security", { in_app: false, email: false }, { hasEmail: true });
    expect(plan.inApp).toBe(true);
    expect(plan.deliveries).toEqual([{ channel: "email", status: "queued", detail: null }]);
    expect(effectivePrefs("security", { email: false }).email).toBe(true);
  });

  it("everything switched off: nothing shown, nothing sent", () => {
    expect(planDeliveries("results", { in_app: false, email: false }, { hasEmail: true })).toEqual({ inApp: false, deliveries: [] });
  });

  it("no email address on the account: the email is recorded as skipped", () => {
    expect(planDeliveries("messages", null, { hasEmail: false }).deliveries)
      .toEqual([{ channel: "email", status: "skipped", detail: "skipped: no email address" }]);
  });

  it("isDigestHour reads the hour in the person's own time zone", () => {
    const noonUtc = new Date("2026-12-08T12:00:00Z");
    expect(isDigestHour("UTC", 12, noonUtc)).toBe(true);
    expect(isDigestHour("America/New_York", 7, noonUtc)).toBe(true);   // EST is UTC-5 in December
    expect(isDigestHour("America/New_York", 8, noonUtc)).toBe(false);
    expect(isDigestHour("Asia/Kolkata", 17, new Date("2026-12-08T12:00:00Z"))).toBe(true); // UTC+5:30
  });
});

// A pretend database that keeps rows in memory.
type Device = { id: string; endpoint: string; p256dh: string; auth: string; last_used_at?: string };
function memoryStore(recipient: Awaited<ReturnType<Store["loadRecipient"]>>, devices: Device[] = []) {
  const notifications: Record<string, unknown>[] = [];
  const deliveries: (Record<string, unknown> & { id: string })[] = [];
  const pushLookups: string[] = [];
  const store: Store = {
    loadRecipient: async () => recipient,
    insertNotification: async (row) => { notifications.push(row); return `n${notifications.length}`; },
    insertDeliveries: async (rows) => rows.map((r) => {
      const row = { ...r, id: `d${deliveries.length + 1}` };
      deliveries.push(row);
      return { id: row.id, channel: r.channel, status: r.status };
    }),
    updateDelivery: async (id, patch) => { Object.assign(deliveries.find((d) => d.id === id)!, patch); },
    listDigestItems: async () => deliveries.filter((d) => d.status === "waiting_digest")
      .map((d) => ({ deliveryId: d.id, title: "Project update", body: null, link: "/projects" })),
    listDigestUsers: async () => [{ userId: "u1", timeZone: "UTC", digestHour: 8 }],
    listPushSubscriptions: async (userId) => { pushLookups.push(userId); return devices.map((d) => ({ ...d })); },
    removePushSubscription: async (id) => { devices.splice(devices.findIndex((d) => d.id === id), 1); },
    markPushSubscriptionUsed: async (id) => { devices.find((d) => d.id === id)!.last_used_at = "now"; },
  };
  return { store, notifications, deliveries, devices, pushLookups };
}

// A pretend phone with real device keys (so the alert can really be encrypted).
function phone(id: string, endpoint: string): Device {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { id, endpoint, p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

describe("notify()", () => {
  const savedKey = process.env.RESEND_API_KEY;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ id: "resend-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.RESEND_API_KEY = savedKey;
  });

  it("writes the alert, sends the email through Resend and records its id", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const { store, notifications, deliveries } = memoryStore({ email: "ann@example.test", prefs: { messages: { sms: true } } });
    const id = await notify("u1", "messages", { title: "New message from the team", link: "/messages/1", orgId: "org-a" }, store);
    expect(id).toBe("n1");
    expect(notifications).toEqual([{ user_id: "u1", org_id: "org-a", kind: "messages", title: "New message from the team",
      body: null, link: "/messages/1", in_app: true }]);
    expect(deliveries.map((d) => [d.channel, d.status, d.detail])).toEqual([
      ["email", "sent", null],
      ["sms", "not_sent", NOT_SET_UP],
    ]);
    expect(deliveries[0]).toMatchObject({ provider: "resend", provider_message_id: "resend-1", org_id: "org-a" });
    // The email: to the person, the title as subject, a link back to the page.
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.to).toEqual(["ann@example.test"]);
    expect(body.subject).toBe("New message from the team");
    expect(body.text).toContain("https://app.miodiollc.com/messages/1");
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)["Idempotency-Key"]).toBe("notification/n1");
  });

  it("with no Resend key, nothing is sent and the delivery says \"skipped: no key\"", async () => {
    delete process.env.RESEND_API_KEY;
    const { store, deliveries } = memoryStore({ email: "ann@example.test", prefs: {} });
    await notify("u1", "approvals", { title: "Logo is waiting for you" }, store);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deliveries[0]).toMatchObject({ channel: "email", status: "skipped", detail: "skipped: no key" });
  });

  it("a client's own words are escaped in the email", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const { store } = memoryStore({ email: "ann@example.test", prefs: {} });
    await notify("u1", "messages", { title: "<b>Hi</b>", body: "<script>x</script>" }, store);
    const html = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).html as string;
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("everything off: nothing is written", async () => {
    const { store, notifications } = memoryStore({ email: "a@example.test", prefs: { results: { in_app: false, email: false } } });
    expect(await notify("u1", "results", { title: "Monthly report" }, store)).toBeNull();
    expect(notifications).toEqual([]);
  });

  it("in-app off but email on: the record is kept out of the alert list", async () => {
    delete process.env.RESEND_API_KEY;
    const { store, notifications } = memoryStore({ email: "a@example.test", prefs: { billing: { in_app: false } } });
    await notify("u1", "billing", { title: "Invoice ready" }, store);
    expect(notifications[0]).toMatchObject({ in_app: false });
  });

  it("an unknown person gets nothing", async () => {
    const { store } = memoryStore(null);
    expect(await notify("gone", "messages", { title: "x" }, store)).toBeNull();
  });

  it("daily digest: emails wait, then go out together as one email at the chosen hour", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const { store, deliveries } = memoryStore({ email: "ann@example.test", prefs: { projects: { digest: true } } });
    await notify("u1", "projects", { title: "Milestone done" }, store);
    await notify("u1", "projects", { title: "Another one" }, store);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deliveries.map((d) => d.status)).toEqual(["waiting_digest", "waiting_digest"]);

    expect(await sendDueDigests(new Date("2026-12-08T07:00:00Z"), store)).toBe(0); // not 8 AM yet
    expect(await sendDueDigests(new Date("2026-12-08T08:00:00Z"), store)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).subject).toBe("Your MioDio daily summary: 2 updates");
    expect(deliveries.map((d) => d.status)).toEqual(["sent", "sent"]);
    expect(await sendDailyDigest("u1", store)).toBe(0); // nothing left
  });

  it("resultPatch records failures with the reason", () => {
    expect(resultPatch({ status: "failed", reason: "500 server" })).toEqual({ status: "failed", provider: "resend", attempts: 1, detail: "500 server" });
  });
});

describe("notify() and push alerts", () => {
  const saved = { ...process.env };
  const keys = generateVAPIDKeys();
  // The pretend push service: devices whose address ends in "/gone" are no
  // longer subscribed, "/busy" refuses, every other one accepts.
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  beforeEach(() => {
    delete process.env.RESEND_API_KEY; // emails are skipped here; only push is looked at
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:sales@miodiollc.com";
    fetchMock = vi.fn<typeof fetch>(async (url) => {
      const u = String(url);
      return new Response(null, { status: u.endsWith("/gone") ? 410 : u.endsWith("/busy") ? 429 : 201 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...saved };
  });
  const pushRow = (deliveries: Record<string, unknown>[]) => deliveries.find((d) => d.channel === "push");

  it("sends to every device with phone alerts on and records it as sent", async () => {
    const { store, deliveries, devices } = memoryStore({ email: null, prefs: { approvals: { push: true } } },
      [phone("s1", "https://fcm.googleapis.com/fcm/send/a"), phone("s2", "https://web.push.apple.com/b")]);
    await notify("u1", "approvals", { title: "Logo is waiting for you", link: "/approvals/7" }, store);
    expect(fetchMock.mock.calls.map((c) => String(c[0])).sort())
      .toEqual(["https://fcm.googleapis.com/fcm/send/a", "https://web.push.apple.com/b"]);
    expect(pushRow(deliveries)).toMatchObject({ status: "sent", provider: "web_push", attempts: 1, detail: null });
    expect(devices.every((d) => d.last_used_at === "now")).toBe(true);
  });

  it("a device that is no longer subscribed (410) is removed; the others still get it", async () => {
    const { store, deliveries, devices } = memoryStore({ email: null, prefs: { messages: { push: true } } },
      [phone("s1", "https://fcm.googleapis.com/fcm/send/a"), phone("s2", "https://fcm.googleapis.com/fcm/send/gone")]);
    await notify("u1", "messages", { title: "New message from the team" }, store);
    expect(devices.map((d) => d.id)).toEqual(["s1"]);
    expect(pushRow(deliveries)).toMatchObject({ status: "sent", detail: "sent to 1 of 2 devices; 1 no longer subscribed, removed" });
  });

  it("every device gone: recorded as skipped, and the devices are removed", async () => {
    const { store, deliveries, devices } = memoryStore({ email: null, prefs: { messages: { push: true } } },
      [phone("s1", "https://fcm.googleapis.com/fcm/send/gone")]);
    await notify("u1", "messages", { title: "New message from the team" }, store);
    expect(devices).toEqual([]);
    expect(pushRow(deliveries)).toMatchObject({ status: "skipped", detail: "skipped: device no longer subscribed, removed" });
  });

  it("the push service refuses: recorded as failed with the reason; the device is kept", async () => {
    const { store, deliveries, devices } = memoryStore({ email: null, prefs: { messages: { push: true } } },
      [phone("s1", "https://fcm.googleapis.com/fcm/send/busy")]);
    await notify("u1", "messages", { title: "New message from the team" }, store);
    expect(devices).toHaveLength(1);
    expect(pushRow(deliveries)).toMatchObject({ status: "failed", provider: "web_push", detail: "push service answered 429" });
  });

  it("push chosen but no device turned on: skipped, nothing sent", async () => {
    const { store, deliveries } = memoryStore({ email: null, prefs: { messages: { push: true } } });
    await notify("u1", "messages", { title: "New message from the team" }, store);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pushRow(deliveries)).toMatchObject({ status: "skipped", detail: NO_DEVICE });
  });

  it("no VAPID keys: push is recorded as not set up, and devices are not even looked up", async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    const { store, deliveries, pushLookups } = memoryStore({ email: null, prefs: { messages: { push: true } } },
      [phone("s1", "https://fcm.googleapis.com/fcm/send/a")]);
    await notify("u1", "messages", { title: "New message from the team" }, store);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pushLookups).toEqual([]);
    expect(pushRow(deliveries)).toMatchObject({ status: "not_sent", detail: NOT_SET_UP });
  });

  it("push switched off for this kind: no device lookup, no push", async () => {
    const { store, deliveries, pushLookups } = memoryStore({ email: null, prefs: { billing: { push: false } } },
      [phone("s1", "https://fcm.googleapis.com/fcm/send/a")]);
    await notify("u1", "billing", { title: "Invoice ready" }, store);
    expect(pushLookups).toEqual([]);
    expect(pushRow(deliveries)).toBeUndefined();
  });
});
