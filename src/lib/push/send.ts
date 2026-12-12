// Sending a push alert to one device (Web Push with VAPID).
//
// How Web Push works, in short: when someone turns on phone alerts, their
// browser gives us an address at its push service (Google, Mozilla or Apple)
// and two keys for that device. To alert them we:
//   1. encrypt the message with the device's keys, so the push service
//      cannot read it ("aes128gcm");
//   2. sign the request with our own VAPID key, which proves to the push
//      service that it comes from us;
//   3. POST it to the address. The push service wakes the device, and our
//      service worker (public/sw.js) shows the alert.
// Steps 1 and 2 are done by the well-known "web-push" library
// (generateRequestDetails); step 3 is a plain fetch, here, so the answer of
// the push service is handled in one place and tests can fake it.
//
// Keys (server environment variables; make a pair with scripts/vapid-keygen.ts):
//   VAPID_PUBLIC_KEY   the public half (NEXT_PUBLIC_VAPID_PUBLIC_KEY is the same
//                      value, for the browser);
//   VAPID_PRIVATE_KEY  the private half: secret, never shown to anyone;
//   VAPID_SUBJECT      how a push service can reach us: mailto:sales@miodiollc.com
// With any of them empty, push is "not set up" and nothing is sent.
import "server-only";
import { generateRequestDetails, type VapidDetails } from "web-push";
import { isPushServiceUrl } from "./subscription";

export type { VapidDetails };

// One saved device (a row of push_subscriptions).
export type PushTarget = { id: string; endpoint: string; p256dh: string; auth: string };

// What the device shows. Titles and bodies hold no sensitive detail (see
// notify.ts); the link is a page inside the portal.
export type PushMessage = { title: string; body?: string; link: string; tag?: string };

// The result for one device:
//   sent    the push service accepted it;
//   gone    the device is no longer subscribed (404 or 410): remove the row;
//   failed  anything else (the reason says what, without the address).
export type PushResult = { status: "sent" } | { status: "gone" } | { status: "failed"; reason: string };

// The VAPID keys, or null when push is not set up.
export function vapidDetails(): VapidDetails | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

// How long a push service keeps trying a phone that is off: one day. An
// alert older than that is still in the portal's alert list.
const TTL_SECONDS = 24 * 60 * 60;

export async function sendPush(
  target: PushTarget,
  message: PushMessage,
  vapid: VapidDetails,
  fetchImpl: typeof fetch = fetch,
): Promise<PushResult> {
  // Never call an address that is not a known push service (also checked when saved).
  if (!isPushServiceUrl(target.endpoint)) return { status: "failed", reason: "not a push service address" };

  let request;
  try {
    request = generateRequestDetails(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      JSON.stringify(message),
      { vapidDetails: vapid, TTL: TTL_SECONDS },
    );
  } catch {
    // Bad VAPID keys or a broken device key. The library's message can quote
    // a key, so it is not passed on.
    return { status: "failed", reason: "could not encrypt or sign the alert (check the VAPID keys)" };
  }

  // Header values as text. Content-Length is left to fetch, which counts the bytes itself.
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() !== "content-length") headers[name] = String(value);
  }

  let response: Response;
  try {
    response = await fetchImpl(request.endpoint, {
      method: "POST",
      headers,
      body: request.body ? new Uint8Array(request.body) : null,
      redirect: "error", // a push service never redirects; refuse to be sent elsewhere
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { status: "failed", reason: "push service unreachable" };
  }
  if (response.ok) return { status: "sent" };
  if (response.status === 404 || response.status === 410) return { status: "gone" };
  return { status: "failed", reason: `push service answered ${response.status}` };
}
