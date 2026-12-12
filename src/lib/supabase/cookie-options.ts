// Where the sign-in cookie lives. Set NEXT_PUBLIC_AUTH_COOKIE_DOMAIN to
// ".miodiollc.com" in production so one sign-in works on both the site
// (miodiollc.com) and the portal (app.miodiollc.com). Proved in proofs/shared-cookie.mjs.
// Left empty (local development, Vercel previews), the cookie stays on one host.
const domain = process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN || undefined;

export const authCookieOptions = {
  domain,
  path: "/",
  sameSite: "lax" as const, // sent on normal links between our sites, not on cross-site posts
  secure: process.env.NODE_ENV === "production", // only over HTTPS in production
};
