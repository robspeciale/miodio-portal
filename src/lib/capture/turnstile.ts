// Cloudflare Turnstile: the bot check on every public form.
//
// The marketing site shows the Turnstile widget; it gives the browser a
// one-time token, which the form sends to us as "turnstileToken". We ask
// Cloudflare whether that token is genuine before doing anything else.
//
// How the check works (Cloudflare's documentation, read December 8, 2026):
//   https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
//   POST https://challenges.cloudflare.com/turnstile/v0/siteverify with
//   secret, response (the token), and optionally remoteip and
//   idempotency_key. The answer is JSON with "success" true or false.
//   Tokens are at most 2048 characters, last 5 minutes and work once.
// Test keys (same source, "Test your Turnstile implementation"):
//   https://developers.cloudflare.com/turnstile/troubleshooting/testing/
//   The secret 1x0000000000000000000000000000000AA always passes, and the
//   test site keys produce the token XXXX.DUMMY.TOKEN.XXXX.

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// Cloudflare's published "always passes" test secret. Never used in production.
export const TEST_SECRET_ALWAYS_PASSES = "1x0000000000000000000000000000000AA";

// The secret to check tokens with:
//   * TURNSTILE_SECRET_KEY when it is set;
//   * otherwise, outside production, Cloudflare's test secret, so local
//     development works without an account;
//   * otherwise (production without a key): null, and every form is refused.
export function turnstileSecret(env: { TURNSTILE_SECRET_KEY?: string; NODE_ENV?: string } = process.env): string | null {
  if (env.TURNSTILE_SECRET_KEY) return env.TURNSTILE_SECRET_KEY;
  return env.NODE_ENV === "production" ? null : TEST_SECRET_ALWAYS_PASSES;
}

// True only when Cloudflare says the token is genuine. Any problem (no
// secret, a bad token shape, a network error, a slow answer) counts as "no".
export async function verifyTurnstile(
  token: string,
  remoteIp: string | null,
  secret: string | null = turnstileSecret(),
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  if (!secret || !token || token.length > 2048) return false;
  const body = new URLSearchParams({ secret, response: token, idempotency_key: crypto.randomUUID() });
  if (remoteIp) body.set("remoteip", remoteIp);
  try {
    const res = await fetchFn(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000), // never keep the visitor waiting long
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: unknown };
    return data.success === true;
  } catch {
    return false;
  }
}
