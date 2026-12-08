// Push alerts (src/lib/push): checking a browser's push address, and sending
// one alert with a pretend push service (fetch is faked; nothing leaves the
// machine). The alert is really encrypted and signed, and the test opens it
// again with the device's own key, as the phone would.
import { createECDH, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { isPushServiceUrl, parseSubscription } from "../src/lib/push/subscription";

vi.mock("server-only", () => ({}));
const { sendPush, vapidDetails } = await import("../src/lib/push/send");

// The encryption library web-push itself uses, to decrypt like a browser would.
const ece = createRequire(import.meta.url)("http_ece") as {
  decrypt(body: Buffer, params: { version: string; privateKey: unknown; authSecret: string }): Buffer;
};

// A pretend device: its own key pair and secret, as a browser makes them.
function device() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16).toString("base64url");
  return {
    ecdh,
    auth,
    target: { id: "s1", endpoint: "https://fcm.googleapis.com/fcm/send/abc123", p256dh: ecdh.getPublicKey().toString("base64url"), auth },
  };
}
const keys = generateVAPIDKeys();
const vapid = { ...keys, subject: "mailto:sales@miodiollc.com" };
const message = { title: "Approval waiting: Home page copy", body: "Version 2 is ready.", link: "/approvals/1", tag: "n1" };

describe("isPushServiceUrl / parseSubscription", () => {
  it("accepts the push services of Chrome, Firefox, Safari and Edge", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QGx",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) expect(isPushServiceUrl(url), url).toBe(true);
  });

  it("refuses any other address, so the server cannot be made to call it", () => {
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/abc",          // not https
      "https://fcm.googleapis.com:8443/fcm/send/abc",    // odd port
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com.evil.example/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://localhost/x",
      "https://169.254.169.254/latest/meta-data",
      "not a url",
    ]) expect(isPushServiceUrl(url), url).toBe(false);
  });

  it("keeps a good subscription and refuses broken ones", () => {
    const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "BOr_4-x", auth: "a1b2" }, expirationTime: null };
    expect(parseSubscription(good)).toEqual({ endpoint: good.endpoint, keys: good.keys });
    expect(parseSubscription(null)).toBeNull();
    expect(parseSubscription({ endpoint: good.endpoint })).toBeNull();
    expect(parseSubscription({ ...good, endpoint: "https://evil.example/x" })).toBeNull();
    expect(parseSubscription({ ...good, keys: { p256dh: "<script>", auth: "a" } })).toBeNull();
    expect(parseSubscription({ ...good, keys: { p256dh: "a".repeat(201), auth: "a" } })).toBeNull();
    expect(parseSubscription({ ...good, endpoint: `https://fcm.googleapis.com/${"a".repeat(2048)}` })).toBeNull();
  });
});

describe("vapidDetails", () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it("is null (push not set up) unless all three keys are set", () => {
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    delete process.env.VAPID_SUBJECT;
    expect(vapidDetails()).toBeNull();
    process.env.VAPID_SUBJECT = "mailto:sales@miodiollc.com";
    expect(vapidDetails()).toEqual(vapid);
  });
});

describe("sendPush", () => {
  it("encrypts the alert for the device, signs it with our key and posts it to the push service", async () => {
    const d = device();
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 201 }));
    expect(await sendPush(d.target, message, vapid, fetchMock)).toEqual({ status: "sent" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(d.target.endpoint);
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers.TTL).toBe("86400");
    // VAPID: a signed token plus our public key, which the push service checks.
    expect(headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(headers.Authorization).toContain(`k=${keys.publicKey}`);

    // The push service only sees scrambled bytes...
    const body = Buffer.from(init?.body as Uint8Array);
    expect(body.toString()).not.toContain("Approval waiting");
    // ...and the device opens it with its own private key.
    const opened = ece.decrypt(body, { version: "aes128gcm", privateKey: d.ecdh, authSecret: d.auth });
    expect(JSON.parse(opened.toString())).toEqual(message);
  });

  it("404 or 410 means the device is gone", async () => {
    for (const status of [404, 410]) {
      const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status }));
      expect(await sendPush(device().target, message, vapid, fetchMock)).toEqual({ status: "gone" });
    }
  });

  it("any other refusal, or no answer, is a failure with a reason (never the address)", async () => {
    const refused = vi.fn<typeof fetch>(async () => new Response("nope", { status: 429 }));
    expect(await sendPush(device().target, message, vapid, refused)).toEqual({ status: "failed", reason: "push service answered 429" });
    const down = vi.fn<typeof fetch>(async () => { throw new TypeError("fetch failed"); });
    expect(await sendPush(device().target, message, vapid, down)).toEqual({ status: "failed", reason: "push service unreachable" });
  });

  it("bad VAPID keys: nothing is sent, and the keys are not quoted", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const result = await sendPush(device().target, message, { ...vapid, privateKey: "short" }, fetchMock);
    expect(result).toEqual({ status: "failed", reason: "could not encrypt or sign the alert (check the VAPID keys)" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never calls an address that is not a push service, even one already saved", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const target = { ...device().target, endpoint: "https://internal.example/admin" };
    expect(await sendPush(target, message, vapid, fetchMock)).toEqual({ status: "failed", reason: "not a push service address" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
