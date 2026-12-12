// Checks a browser's push address ("subscription") before it is saved or
// used. Plain functions with no database or network, so they can be tested
// alone (tests/push-send.test.ts).

// What the browser hands over when someone turns on phone alerts
// (PushSubscription.toJSON()): where to send, and the device's two keys.
export type BrowserSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

// The push services of the browsers people actually use. Our server sends
// alerts to the address the browser gives us, so only these services are
// accepted: otherwise anyone could make the server call any address they like.
//   Chrome, Edge (new), Samsung, Opera, Brave: fcm.googleapis.com
//   Firefox:                                   updates.push.services.mozilla.com
//   Safari (Mac, iPhone and iPad):             web.push.apple.com
//   Edge (older Windows builds):               *.notify.windows.com
export function isPushServiceUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return (
    host === "fcm.googleapis.com" ||
    host === "updates.push.services.mozilla.com" ||
    host === "web.push.apple.com" ||
    host.endsWith(".push.apple.com") ||
    host.endsWith(".notify.windows.com")
  );
}

// Keys are short URL-safe base64 text (the device's public key is 65 bytes,
// its secret 16). The lengths match the database's limits.
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

// Returns a clean copy of the subscription, or null if anything is off.
export function parseSubscription(input: unknown): BrowserSubscription | null {
  if (!input || typeof input !== "object") return null;
  const { endpoint, keys } = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || endpoint.length > 2048 || !isPushServiceUrl(endpoint)) return null;
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  if (typeof p256dh !== "string" || p256dh.length < 1 || p256dh.length > 200 || !B64URL.test(p256dh)) return null;
  if (typeof auth !== "string" || auth.length < 1 || auth.length > 100 || !B64URL.test(auth)) return null;
  return { endpoint, keys: { p256dh, auth } };
}
