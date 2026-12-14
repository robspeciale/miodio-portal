// Confirming or declining a held Cal.com booking, through Cal.com's API v2.
//
// Why: a Strategy Session is placed in Cal.com as a booking that needs
// confirmation, so Cal.com keeps the time blocked while it is "held"
// (flow 1, step 6). Paying confirms it; an unpaid hold is declined
// (flow 2, steps 4 and 7). The portal had no Cal.com API client before
// this file (src/lib/capture/calcom.ts only READS Cal.com's webhooks).
//
// Endpoints (Build spec, flow 2):
//   POST https://api.cal.com/v2/bookings/{bookingUid}/confirm
//   POST https://api.cal.com/v2/bookings/{bookingUid}/decline   body {"reason"}
// Authentication: "Authorization: Bearer <CALCOM_API_KEY>" (an API key made
// in Cal.com > Settings > Developer > API keys).
// Cal.com's v2 API also asks for a "cal-api-version" header naming the
// version of the bookings endpoints. CALCOM_BOOKINGS_API_VERSION below is
// the version these endpoints were documented under; CHECK IT against
// https://cal.com/docs/api-reference/v2/bookings when the key is set up,
// and change this one constant if Cal.com moved on.
//
// Without CALCOM_API_KEY nothing is sent and the answer is
// { ok: false, code: "not_configured" }: the caller then alerts the host to
// confirm by hand, as in stage 1.
import "server-only";

export const CALCOM_API = "https://api.cal.com/v2";
export const CALCOM_BOOKINGS_API_VERSION = "2024-08-13";

export type CalcomResult = { ok: true } | { ok: false; code: string };

export type CalcomClient = {
  confirm(bookingUid: string): Promise<CalcomResult>;
  decline(bookingUid: string, reason: string): Promise<CalcomResult>;
};

export function calcomClient(fetchFn: typeof fetch = fetch, key = process.env.CALCOM_API_KEY): CalcomClient {
  async function post(path: string, body?: object): Promise<CalcomResult> {
    if (!key) return { ok: false, code: "not_configured" };
    try {
      const res = await fetchFn(`${CALCOM_API}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "cal-api-version": CALCOM_BOOKINGS_API_VERSION,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        // Never wait long: the webhook must answer Stripe quickly.
        signal: AbortSignal.timeout(8000),
      });
      return res.ok ? { ok: true } : { ok: false, code: `http_${res.status}` };
    } catch {
      return { ok: false, code: "network" };
    }
  }
  // Booking uids are Cal.com's own (letters, digits, - and _); anything else
  // is refused before it can change the address.
  const safe = (uid: string) => /^[A-Za-z0-9_-]{1,200}$/.test(uid);
  return {
    confirm: (uid) => (safe(uid) ? post(`/bookings/${uid}/confirm`) : Promise.resolve({ ok: false, code: "bad_uid" })),
    decline: (uid, reason) =>
      safe(uid) ? post(`/bookings/${uid}/decline`, { reason: reason.slice(0, 200) }) : Promise.resolve({ ok: false, code: "bad_uid" }),
  };
}

// Confirms with up to `tries` attempts, waiting a little longer each time
// (the visitor has already paid, so a short hiccup must not lose it).
export async function confirmWithRetry(client: CalcomClient, uid: string, tries = 3, waitMs = 400): Promise<CalcomResult> {
  let last: CalcomResult = { ok: false, code: "not_tried" };
  for (let i = 0; i < tries; i++) {
    last = await client.confirm(uid);
    if (last.ok || last.code === "not_configured" || last.code === "bad_uid") return last;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, waitMs * (i + 1)));
  }
  return last;
}
