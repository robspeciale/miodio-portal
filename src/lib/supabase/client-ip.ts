// Passing the client's real IP address to the database, in a form the
// database can trust.
//
// Why: when a server action calls Supabase, Supabase sees OUR server's
// address (Vercel's), not the client's. And the database cannot tell a call
// from our server from a call a browser makes itself (both use the same
// publishable key and the user's own sign-in token), so a plain "client IP"
// header could be typed by anyone. So our server SIGNS the address with a
// secret only it and the database know (PORTAL_CLIENT_IP_KEY here, the same
// value in Supabase Vault as "portal_client_ip_key"). The database checks the
// signature in private.client_address() (migration 20261208000700) and records
// the address as "portal_signed". Unsigned or wrong values are ignored.
//
// How a server action uses it, for calls that record evidence (for example
// public.decide_approval):
//   const ip = clientIpFrom(await headers());
//   const key = process.env.PORTAL_CLIENT_IP_KEY;
//   let call = supabase.rpc("decide_approval", { ... });
//   if (ip && key) call = call.setHeader(CLIENT_IP_HEADER, signClientIp(ip, userId, key));
//   await call;
// The signed value goes only from our server to Supabase, never to the browser.
import { createHmac } from "node:crypto";

// The header the database reads.
export const CLIENT_IP_HEADER = "x-portal-client-ip";

// The client's address as Vercel saw it. Vercel overwrites x-forwarded-for
// and x-real-ip with the real address and drops any address the browser sent
// (https://vercel.com/docs/headers/request-headers), so on Vercel these are
// trustworthy. Anywhere else (local development) they are only "reported".
export function clientIpFrom(requestHeaders: Headers): string | null {
  const ip =
    requestHeaders.get("x-real-ip") ?? requestHeaders.get("x-forwarded-for")?.split(",")[0];
  const clean = ip?.trim();
  // Only digits, letters a-f, dots and colons: an IPv4 or IPv6 address.
  return clean && /^[0-9a-fA-F.:]{2,45}$/.test(clean) ? clean : null;
}

// The signed header value: "v1|<unix seconds>|<ip>|<signature>". The
// signature is HMAC-SHA256 of "v1|<unix seconds>|<ip>|<user id>" (empty user
// id when nobody is signed in). It binds the address to this user and is
// accepted for 5 minutes. userId must be the same user whose sign-in token
// the request carries, or the database ignores the header.
export function signClientIp(ip: string, userId: string | null, key: string, nowMs = Date.now()): string {
  const seconds = Math.floor(nowMs / 1000);
  const signature = createHmac("sha256", key)
    .update(`v1|${seconds}|${ip}|${userId ?? ""}`)
    .digest("hex");
  return `v1|${seconds}|${ip}|${signature}`;
}
